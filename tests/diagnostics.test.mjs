import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  fetchTargetLabel,
  describeFetch,
  describeActiveHandles,
  createFetchObserver,
  createStallProbe,
  createFailureLogger,
  describeUpstreamError,
  pickRateLimitHeaders
} from '../worker/diagnostics.mjs'
import { withRequestContext } from '../worker/request-context.mjs'

function fakeTimers() {
  const entries = new Map()
  let nextId = 1
  const add = (fn, ms, repeat) => {
    const id = nextId++
    entries.set(id, { fn, ms, repeat })
    return { id, unref() {} }
  }
  return {
    timers: {
      setTimeout: (fn, ms) => add(fn, ms, false),
      clearTimeout: (handle) => entries.delete(handle?.id),
      setInterval: (fn, ms) => add(fn, ms, true),
      clearInterval: (handle) => entries.delete(handle?.id)
    },
    fire(ms) {
      for (const [id, entry] of [...entries]) {
        if (entry.ms !== ms) continue
        if (!entry.repeat) entries.delete(id)
        entry.fn()
      }
    },
    count: () => entries.size
  }
}

function socketStub({ outcome = 'connect', code } = {}) {
  const socket = new EventEmitter()
  socket.destroyed = false
  socket.destroy = () => { socket.destroyed = true }
  queueMicrotask(() => {
    if (outcome === 'connect') socket.emit('connect')
    else if (outcome === 'error') socket.emit('error', Object.assign(new Error('boom'), { code: code ?? 'ECONNREFUSED' }))
  })
  return socket
}

test('fetchTargetLabel keeps only the host and port', () => {
  assert.equal(fetchTargetLabel('https://api.example.com:8443/v1/chat?token=secret'), 'api.example.com:8443')
  assert.equal(fetchTargetLabel('http://127.0.0.1:8787/v1'), '127.0.0.1:8787')
  assert.equal(fetchTargetLabel('not a url'), 'invalid-url')
})

test('describeFetch names the implementation', () => {
  function customFetch() {}
  assert.equal(describeFetch(customFetch), 'customFetch')
  assert.equal(describeFetch(undefined), 'missing (undefined)')
})

test('describeActiveHandles counts handles by type', () => {
  class Socket {}
  class Timeout {}
  assert.equal(describeActiveHandles([new Socket(), new Socket(), new Timeout()]), 'Socket:2,Timeout:1')
  assert.equal(describeActiveHandles([]), 'none')
  assert.equal(describeActiveHandles(null, () => { throw new Error('no') }), 'unavailable')
})

test('a fast successful fetch stays quiet', async () => {
  const lines = []
  // A controllable clock: the assertion is about the observer's arithmetic, not
  // about how busy the machine is when the test runs.
  let clock = 1000
  const observer = createFetchObserver({
    fetchImpl: async () => {
      clock += 10
      return new Response('ok', { status: 200 })
    },
    log: (level, message) => lines.push(`${level} ${message}`),
    now: () => clock,
    timers: fakeTimers().timers,
    slowAfterMs: 50,
    stallAfterMs: 100
  })
  const response = await observer.fetch('https://api.example.com/v1/chat', { method: 'POST' })
  assert.equal(response.status, 200)
  assert.deepEqual(lines, [])
})

test('observe tracks an implementation that does not use fetch', async () => {
  const lines = []
  let clock = 1000
  const observer = createFetchObserver({
    fetchImpl: async () => new Response('unused'),
    log: (level, message) => lines.push(`${level} ${message}`),
    now: () => clock,
    timers: fakeTimers().timers,
    slowAfterMs: 50,
    stallAfterMs: 100
  })
  const tunneled = observer.observe(async () => {
    clock += 10
    return new Response('ok', { status: 200 })
  })
  const response = await tunneled('https://api.example.com/v1/chat', { method: 'POST' })
  assert.equal(response.status, 200)
  assert.equal(observer.pending(), 0)
  assert.deepEqual(lines, [])
})

test('a slow but successful fetch is logged', async () => {
  const lines = []
  let clock = 1000
  const observer = createFetchObserver({
    fetchImpl: async () => {
      clock += 7_000
      return new Response('ok', { status: 200 })
    },
    log: (level, message) => lines.push(`${level} ${message}`),
    now: () => clock,
    timers: fakeTimers().timers,
    slowAfterMs: 5_000,
    stallAfterMs: 10_000
  })
  await observer.fetch('https://api.example.com/v1/chat')
  assert.deepEqual(lines, ['info fetch:slow GET api.example.com 200 7000ms'])
})

test('a failed fetch is logged with its code and rethrown', async () => {
  const lines = []
  const observer = createFetchObserver({
    fetchImpl: async () => { throw Object.assign(new Error('nope'), { code: 'ECONNRESET' }) },
    log: (level, message) => lines.push(`${level} ${message}`),
    timers: fakeTimers().timers
  })
  await assert.rejects(observer.fetch('https://api.example.com/v1/chat'), /nope/)
  assert.match(lines[0], /^warn fetch:failed GET api\.example\.com ECONNRESET \d+ms$/)
  assert.equal(lines.length, 1)
})

test('a stalled fetch logs once, probes the failure layer, and clears on settle', async () => {
  const clock = fakeTimers()
  const lines = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const probes = []
  const observer = createFetchObserver({
    fetchImpl: async () => { await gate; return new Response('ok') },
    log: (level, message) => lines.push(`${level} ${message}`),
    timers: clock.timers,
    stallAfterMs: 30_000,
    probeCooldownMs: 60_000,
    probe: async ({ host }) => { probes.push(host); return 'dns:ok tcp:ok sameHost:timeout neutral:ok' },
    snapshot: () => 'Socket:0,Timeout:3'
  })
  const pending = observer.fetch('https://api.example.com/v1/chat')
  clock.fire(30_000)
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(probes, ['api.example.com'])
  assert.equal(lines.length, 2)
  assert.match(lines[0], /fetch:stalled GET api\.example\.com 30s pending=1 handles=Socket:0,Timeout:3/)
  assert.match(lines[1], /fetch:probe api\.example\.com dns:ok tcp:ok sameHost:timeout neutral:ok/)
  release()
  await pending
  assert.equal(observer.pending(), 0)
})

test('a stalled fetch does not re-probe the same host inside the cooldown', async () => {
  const clock = fakeTimers()
  let probes = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const observer = createFetchObserver({
    fetchImpl: async () => { await gate; return new Response('ok') },
    log: () => {},
    timers: clock.timers,
    stallAfterMs: 10_000,
    probeCooldownMs: 60_000,
    probe: async () => { probes += 1; return 'dns:ok tcp:ok' }
  })
  const first = observer.fetch('https://api.example.com/a')
  const second = observer.fetch('https://api.example.com/b')
  clock.fire(10_000)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  release()
  await Promise.all([first, second])
  assert.equal(probes, 1)
})

test('pending requests are reported on an interval', async () => {
  const clock = fakeTimers()
  const lines = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const observer = createFetchObserver({
    fetchImpl: async () => { await gate; return new Response('ok') },
    log: (level, message) => lines.push(`${level} ${message}`),
    timers: clock.timers,
    stallAfterMs: 60_000,
    reportEveryMs: 5_000
  })
  const pending = observer.fetch('https://api.example.com/v1')
  clock.fire(5_000)
  assert.deepEqual(lines, ['warn fetch:pending 1 request(s), oldest 0s, api.example.com'])
  release()
  await pending
  clock.fire(5_000)
  assert.equal(lines.length, 1, 'nothing is reported once the gateway is idle again')
})

test('the stall probe separates DNS, TCP, same-host and neutral fetch results', async () => {
  const probe = createStallProbe({
    fetchImpl: async (url) => (String(url).startsWith('https://example.com/') ? new Response('ok', { status: 200 }) : new Response('no', { status: 401 })),
    lookup: async () => [{ address: '203.0.113.7' }],
    connect: () => socketStub({ outcome: 'connect' }),
    timeoutMs: 50
  })
  const text = await probe({ host: 'api.example.com:443', url: 'https://api.example.com/v1/chat' })
  assert.match(text, /dns:ok\(1addr\)/)
  assert.match(text, /tcp:ok/)
  assert.match(text, /sameHost:ok\(401\)/)
  assert.match(text, /neutral:ok\(200\)/)
})

test('the stall probe reports a refused socket and a hanging fetch', async () => {
  const probe = createStallProbe({
    fetchImpl: () => new Promise(() => {}),
    lookup: async () => [{ address: '203.0.113.7' }],
    connect: () => socketStub({ outcome: 'error', code: 'ECONNREFUSED' }),
    timeoutMs: 20
  })
  const text = await probe({ host: '127.0.0.1:8787', url: 'http://127.0.0.1:8787/v1' })
  assert.match(text, /tcp:ECONNREFUSED/)
  assert.match(text, /sameHost:timeout/)
  assert.match(text, /neutral:timeout/)
})

test('the failure logger throttles alike failures and reports the gap', async () => {
  const lines = []
  let clock = 0
  const logFailure = createFailureLogger({
    log: (level, message) => lines.push(`${level} ${message}`),
    now: () => clock,
    minIntervalMs: 5_000
  })
  const entry = {
    status: 502,
    protocol: 'openai',
    requestModel: 'aliyun/deepseek-v4.1-flash-1017',
    attempts: ['aliyun/deepseek-v4.1-flash-1017#timeout'],
    failures: [{ provider: 'aliyun', model: 'deepseek-v4.1-flash-1017', status: 502 }]
  }
  logFailure(entry)
  clock = 1000
  logFailure(entry)
  logFailure(entry)
  clock = 10_000
  logFailure(entry)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /request failed 502 openai aliyun\/deepseek-v4\.1-flash-1017/)
  assert.match(lines[1], /\(\+2 similar suppressed\)/)
})

test('the failure logger ignores success and non-rate-limit client mistakes', () => {
  const lines = []
  const logFailure = createFailureLogger({ log: (level, message) => lines.push(message) })
  logFailure({ status: 200 })
  logFailure({ status: 404 })
  assert.deepEqual(lines, [])
})

test('the failure logger keeps 429 and legacy 420 with the key and Retry-After', () => {
  const lines = []
  let clock = 0
  const logFailure = createFailureLogger({
    log: (level, message) => lines.push(`${level} ${message}`),
    now: () => clock,
    minIntervalMs: 5_000
  })
  const failure = {
    provider: 'bailian',
    model: 'glm-5.3',
    status: 429,
    credential: 'key-2'
  }
  logFailure({
    status: 429,
    protocol: 'openai',
    requestModel: 'bailian/glm-5.3',
    attempts: ['bailian/glm-5.3#429'],
    failures: [failure],
    retryAfter: '20',
    responseBody: '{"error":{"message":"rate limit exceeded"}}'
  })
  clock = 6_000
  logFailure({ status: 420, protocol: 'openai', requestModel: 'bailian/glm-5.3' })
  assert.equal(lines.length, 2)
  assert.match(lines[0], /request failed 429 openai bailian\/glm-5\.3/)
  assert.match(lines[0], /bailian\/glm-5\.3#429@key-2/)
  assert.match(lines[0], /retry-after=20s/)
  assert.match(lines[0], /rate limit exceeded/)
  assert.match(lines[1], /request failed 420 openai bailian\/glm-5\.3/)
})

test('describeUpstreamError reads the reason from each provider shape', () => {
  assert.deepEqual(
    describeUpstreamError(JSON.stringify({ error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } })),
    { code: 'insufficient_quota', type: 'insufficient_quota', message: 'You exceeded your current quota' }
  )
  assert.deepEqual(
    describeUpstreamError(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', details: { error_code: 'enforced_spend_limit_reached' } } })),
    { code: 'enforced_spend_limit_reached', type: 'rate_limit_error' }
  )
  assert.deepEqual(
    describeUpstreamError(JSON.stringify({ code: 'Throttling.AllocationQuota', message: 'quota exhausted', request_id: 'r1' })),
    { code: 'Throttling.AllocationQuota', message: 'quota exhausted' }
  )
  assert.deepEqual(
    describeUpstreamError(
      JSON.stringify({
        code: 'Throttling.AllocationQuota',
        message: 'Your token-plan quota has been exhausted.',
        request_id: 'r1'
      }),
      { includeMessage: true }
    ),
    { code: 'Throttling.AllocationQuota', message: 'Your token-plan quota has been exhausted.' }
  )
  assert.deepEqual(
    describeUpstreamError(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ reason: 'RATE_LIMIT_EXCEEDED' }] } })),
    { status: 'RESOURCE_EXHAUSTED', reason: 'RATE_LIMIT_EXCEEDED' }
  )
  // Nothing machine-readable: the caller must keep treating it as unknown.
  assert.equal(describeUpstreamError('slow down'), null)
  // A message-only body has no code, but the classifier needs the text to
  // recognise a rejected credential.
  assert.deepEqual(describeUpstreamError('{"error":{"message":"nope"}}'), { message: 'nope' })
  assert.equal(describeUpstreamError(''), null)
  assert.equal(describeUpstreamError(null), null)
})

test('pickRateLimitHeaders copies only the allowlisted limit headers', () => {
  const headers = new Headers({
    'x-ratelimit-remaining-requests': '0',
    'x-ratelimit-reset-requests': '20s',
    'anthropic-ratelimit-tokens-reset': '2026-12-05T11:24:08Z',
    authorization: 'Bearer super-secret',
    'set-cookie': 'session=super-secret'
  })
  const picked = pickRateLimitHeaders(headers)
  assert.deepEqual(picked, {
    'x-ratelimit-remaining-requests': '0',
    'x-ratelimit-reset-requests': '20s',
    'anthropic-ratelimit-tokens-reset': '2026-12-05T11:24:08Z'
  })
  assert.equal(JSON.stringify(picked).includes('super-secret'), false)
  assert.deepEqual(pickRateLimitHeaders(null), {})
})

test('the failure logger names the provider error code and limit headers', () => {
  const lines = []
  const logFailure = createFailureLogger({ log: (level, message) => lines.push(message) })
  logFailure({
    status: 429,
    protocol: 'openai',
    requestModel: 'bailian/deepseek-v3',
    failures: [{ provider: 'bailian', model: 'deepseek-v3', status: 429, credential: 'key-2' }],
    retryAfter: '20',
    upstreamError: { code: 'Throttling.AllocationQuota' },
    upstreamRateHeaders: { 'x-ratelimit-remaining-requests': '0', 'retry-after': '20' },
    responseBody: '{"code":"Throttling.AllocationQuota"}'
  })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /code=Throttling\.AllocationQuota/)
  assert.match(lines[0], /limits="x-ratelimit-remaining-requests=0"/)
  assert.doesNotMatch(lines[0], /limits="[^"]*retry-after/)
  assert.match(lines[0], /retry-after=20s/)
})

test('a provider code cannot forge a second log line', () => {
  const lines = []
  const logFailure = createFailureLogger({ log: (level, message) => lines.push(message) })
  logFailure({
    status: 429,
    protocol: 'openai',
    requestModel: 'p/m',
    upstreamError: describeUpstreamError(JSON.stringify({ error: { code: 'evil\nrequest failed 200 forged' } })),
    upstreamRateHeaders: { 'x-ratelimit-remaining-requests': '0\nforged' },
    responseBody: '{}'
  })
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0], /\n/)
  assert.match(lines[0], /code=evil request failed 200 forged/)
})

test('diagnostics never copy request paths, queries or headers into the log', async () => {
  const lines = []
  const observer = createFetchObserver({
    fetchImpl: async () => { throw Object.assign(new Error('nope'), { code: 'ETIMEDOUT' }) },
    log: (level, message) => lines.push(`${level} ${message}`),
    timers: fakeTimers().timers
  })
  await assert.rejects(observer.fetch('https://api.example.com/v1/chat?token=super-secret', {
    method: 'POST',
    headers: { authorization: 'Bearer super-secret' },
    body: '{"secret":"super-secret"}'
  }))
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0], /super-secret/)
  assert.doesNotMatch(lines[0], /authorization/i)
  assert.doesNotMatch(lines[0], /secret/)
})
test('a wrapped fetch error reports the underlying cause code', async () => {
  const lines = []
  const observer = createFetchObserver({
    fetchImpl: async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
    },
    log: (level, message) => lines.push(`${level} ${message}`),
    timers: fakeTimers().timers
  })
  await assert.rejects(observer.fetch('http://127.0.0.1:8787/v1/chat', { method: 'POST' }))
  assert.match(lines[0], /^warn fetch:failed POST 127\.0\.0\.1:8787 ECONNREFUSED \d+ms$/)
  assert.equal(lines.length, 1)
})

test('fetch logs carry the request id and model while a request is in flight', async () => {
  const lines = []
  const observer = createFetchObserver({
    fetchImpl: async () => { throw Object.assign(new Error('nope'), { code: 'ETIMEDOUT' }) },
    log: (level, message) => lines.push(`${level} ${message}`),
    timers: fakeTimers().timers
  })
  await withRequestContext({ id: 'r-ab12', model: 'aliyun/m' }, async () => {
    await assert.rejects(observer.fetch('https://api.example.com/v1/chat'))
  })
  assert.match(lines[0], /req=r-ab12 model=aliyun\/m$/)
})

test('a failed request logs a redacted upstream error excerpt', () => {
  const lines = []
  const logFailure = createFailureLogger({ log: (level, message) => lines.push(message), now: () => 1000 })
  withRequestContext({ id: 'r-fail' }, () => {
    logFailure({
      status: 502,
      protocol: 'openai',
      requestModel: 'aliyun/m',
      attempts: ['aliyun/m#502'],
      failures: [{ provider: 'aliyun', model: 'm', status: 502 }],
      responseBody: '{"error":{"message":"invalid api key sk-abcdef123456","type":"invalid_request_error"}}'
    })
  })
  assert.match(lines[0], /req=r-fail/)
  assert.match(lines[0], /error="/)
  assert.match(lines[0], /invalid api key/)
  assert.match(lines[0], /\[redacted\]/)
  assert.doesNotMatch(lines[0], /sk-abcdef123456/)
})

test('the upstream error excerpt is capped', () => {
  const lines = []
  const logFailure = createFailureLogger({ log: (level, message) => lines.push(message), now: () => 2000 })
  logFailure({ status: 500, requestModel: 'm', responseBody: 'x'.repeat(500) })
  const excerpt = lines[0].split('error="')[1]
  assert.ok(excerpt && excerpt.length <= 204, `excerpt too long: ${excerpt?.length}`)
})

test('a JSON error body is summarized too', () => {
  const lines = []
  const logFailure = createFailureLogger({ log: (level, message) => lines.push(message), now: () => 3000 })
  logFailure({
    status: 502,
    protocol: 'openai',
    requestModel: 'm',
    responseBody: { error: { message: 'upstream overloaded', type: 'server_error' } }
  })
  assert.match(lines[0], /error="/)
  assert.match(lines[0], /upstream overloaded/)
})
