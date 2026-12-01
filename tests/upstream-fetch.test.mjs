import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createUpstreamFetch } from '../worker/upstream-fetch.mjs'
import { createSidecar, normalizeConfig } from '../worker/sidecar.mjs'

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))
  })
}

function close(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(resolve)
  })
}

function hangUntilClosed(server) {
  // Never writes a response, but keeps the socket open so the client has to
  // enforce its own timeout.
  server.on('request', (req) => { req.resume() })
}

test('posts the request body and returns the upstream response', async () => {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream': 'yes' })
      res.end(JSON.stringify({ method: req.method, body: JSON.parse(raw) }))
    })
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'world' })
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-upstream'), 'yes')
    assert.deepEqual(await response.json(), { method: 'POST', body: { hello: 'world' } })
  } finally {
    await close(server)
  }
})

test('streams the upstream body through the response', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: one\n\n')
    setTimeout(() => res.end('data: two\n\n'), 20)
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`${base}/v1/chat/completions`, { method: 'POST' })
    assert.equal(await response.text(), 'data: one\n\ndata: two\n\n')
  } finally {
    await close(server)
  }
})

test('asks upstream for an uncompressed body the client can read', async () => {
  let seenAcceptEncoding = 'missing'
  const server = createServer((req, res) => {
    seenAcceptEncoding = req.headers['accept-encoding'] ?? null
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('plain')
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`${base}/plain`, { headers: { 'accept-encoding': 'gzip' } })
    assert.equal(await response.text(), 'plain')
    assert.equal(seenAcceptEncoding, null)
  } finally {
    await close(server)
  }
})

test('gives up when the upstream never sends response headers', async () => {
  const server = createServer()
  hangUntilClosed(server)
  const base = await listen(server)
  const upstream = createUpstreamFetch({ headersTimeoutMs: 40 })
  try {
    await assert.rejects(
      upstream.fetch(`${base}/stall`),
      (error) => error.code === 'upstream_headers_timeout'
    )
  } finally {
    await close(server)
  }
})

test('can disable the headers timeout for buffered upstream responses', async () => {
  const server = createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    }, 60)
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch({ headersTimeoutMs: 10 })
  try {
    const response = await upstream.fetch(`${base}/slow`, { headersTimeoutMs: 0 })
    assert.deepEqual(await response.json(), { ok: true })
  } finally {
    await close(server)
  }
})

test('aborts the request when the caller signal fires', async () => {
  const server = createServer()
  hangUntilClosed(server)
  const base = await listen(server)
  const upstream = createUpstreamFetch({ headersTimeoutMs: 0 })
  try {
    await assert.rejects(
      upstream.fetch(`${base}/stall`, { signal: AbortSignal.timeout(30) }),
      (error) => error.code === 'aborted'
    )
  } finally {
    await close(server)
  }
})

test('rebuilds the connection pool after repeated timeouts', async () => {
  const server = createServer()
  hangUntilClosed(server)
  const base = await listen(server)
  let resets = 0
  const upstream = createUpstreamFetch({
    headersTimeoutMs: 30,
    resetAfterTimeouts: 2,
    onReset: () => { resets += 1 }
  })
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(
        upstream.fetch(`${base}/stall`),
        (error) => error.code === 'upstream_headers_timeout'
      )
    }
    assert.equal(resets, 1)
    assert.equal(upstream.stats().resets, 1)
  } finally {
    await close(server)
  }
})

test('a reused keep-alive socket is not mistaken for a slow connect', async () => {
  let calls = 0
  let connections = 0
  const server = createServer((req, res) => {
    calls += 1
    const delay = calls === 1 ? 0 : 80
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    }, delay)
  })
  server.on('connection', () => { connections += 1 })
  const base = await listen(server)
  const upstream = createUpstreamFetch({ connectTimeoutMs: 40, headersTimeoutMs: 500 })
  try {
    assert.equal(await (await upstream.fetch(`${base}/first`)).text(), 'ok')
    assert.equal(await (await upstream.fetch(`${base}/second`)).text(), 'ok')
    assert.equal(connections, 1, 'the second call reuses the pooled socket')
  } finally {
    await close(server)
  }
})

test('a successful response clears the timeout streak', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/stall') {
      req.resume()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch({ headersTimeoutMs: 30, resetAfterTimeouts: 2 })
  try {
    await assert.rejects(
      upstream.fetch(`${base}/stall`),
      (error) => error.code === 'upstream_headers_timeout'
    )
    assert.equal((await upstream.fetch(`${base}/ok`)).status, 200)
    await assert.rejects(
      upstream.fetch(`${base}/stall`),
      (error) => error.code === 'upstream_headers_timeout'
    )
    assert.equal(upstream.stats().resets, 0, 'a success between timeouts breaks the streak')
  } finally {
    await close(server)
  }
})
test('the gateway streams an upstream SSE body through to its client', async () => {
  const upstream = createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: 'hello' } }]
    })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  const base = await listen(upstream)
  const config = normalizeConfig({
    version: 3,
    providers: [{ name: 'local', baseUrl: base, protocols: ['openai'], models: [{ id: 'm' }], keys: [] }],
    routes: [],
    retries: 0
  })
  const client = createUpstreamFetch()
  const sidecar = createSidecar({
    getConfig: () => config,
    getSecret: () => null,
    fetchImpl: client.fetch
  })
  const addr = await sidecar.start('127.0.0.1', 0)
  try {
    const response = await fetch(`http://127.0.0.1:${addr.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'local/m', stream: true, messages: [{ role: 'user', content: 'hi' }] })
    })
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.match(text, /hello/)
    assert.match(text, /\[DONE\]/)
  } finally {
    await sidecar.stop()
    await close(upstream)
  }
})

test('follows a redirect the way the global fetch did', async () => {
  let methodAtTarget = ''
  const server = createServer((req, res) => {
    if (req.url === '/old') {
      res.writeHead(302, { location: '/new' })
      res.end()
      return
    }
    methodAtTarget = req.method
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('followed')
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`${base}/old`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'followed')
    assert.equal(methodAtTarget, 'GET', 'a 302 turns the POST into a GET')
  } finally {
    await close(server)
  }
})

test('drops credentials when a redirect changes origin', async () => {
  let seenAuthorization = 'missing'
  const target = createServer((req, res) => {
    seenAuthorization = req.headers.authorization ?? null
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  const targetBase = await listen(target)
  const front = createServer((req, res) => {
    res.writeHead(307, { location: `${targetBase}/elsewhere` })
    res.end()
  })
  const frontBase = await listen(front)
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`${frontBase}/start`, {
      headers: { authorization: 'Bearer secret' }
    })
    assert.equal(response.status, 200)
    await response.text()
    assert.equal(seenAuthorization, null, 'the API key never leaks to another origin')
  } finally {
    await close(front)
    await close(target)
  }
})

test('aborts a stalled body when the caller signal fires', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.write('start')
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch({ headersTimeoutMs: 0 })
  try {
    const response = await upstream.fetch(`${base}/stall`, { signal: AbortSignal.timeout(50) })
    const outcome = await Promise.race([
      response.text().then(() => 'body').catch(() => 'rejected'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000))
    ])
    assert.equal(outcome, 'rejected')
  } finally {
    await close(server)
  }
})

test('reaches an IPv6 upstream through its bracketed URL', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('v6')
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '::1', resolve)
    })
  } catch {
    t.skip('no IPv6 loopback on this machine')
    return
  }
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`http://[::1]:${server.address().port}/x`)
    assert.equal(await response.text(), 'v6')
  } finally {
    await close(server)
  }
})

test('a 307 redirect keeps the method and body', async () => {
  let seen = null
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(307, { location: '/target' })
      res.end()
      return
    }
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      seen = { method: req.method, body: raw }
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
  })
  const base = await listen(server)
  const upstream = createUpstreamFetch()
  try {
    const response = await upstream.fetch(`${base}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"keep":true}'
    })
    assert.equal(await response.text(), 'ok')
    assert.deepEqual(seen, { method: 'POST', body: '{"keep":true}' })
  } finally {
    await close(server)
  }
})
