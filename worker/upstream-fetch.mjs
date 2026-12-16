// Upstream HTTP client used by the gateway.
//
// The router used to call the process-global `fetch` for every upstream request.
// That shares one dispatcher for the whole plugin host, so a wedged connection
// pool can stall every provider at once with no socket and no timeout (seen
// after an Orca upgrade: /health answered while every real request hung until
// the 10-minute request timeout). This client owns its pool, bounds the
// connection and header phases, and can rebuild the pool after repeated
// timeouts, so a dead network path fails fast instead of freezing the gateway.
//
// It keeps the fetch behaviours providers rely on: redirects are followed (up
// to five, with the same method/credential rules as fetch), the caller signal
// aborts the body as well as the request, and IPv6 literals work.

import { Agent as HttpAgent, request as httpRequest } from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'

export const DEFAULT_CONNECT_TIMEOUT_MS = 20_000
export const DEFAULT_HEADERS_TIMEOUT_MS = 60_000
export const DEFAULT_RESET_AFTER_TIMEOUTS = 3
export const MAX_REDIRECTS = 5

const NO_BODY_STATUSES = new Set([204, 205, 304])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const CREDENTIAL_HEADERS = /^(authorization|x-api-key|x-goog-api-key|proxy-authorization|cookie)$/i
const BODY_HEADERS = /^content-(length|type|encoding|language|location)$/i

function codedError(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

function toHeaderObject(input) {
  const headers = {}
  if (!input) return headers
  if (typeof input.entries === 'function' && typeof input.get === 'function') {
    for (const [name, value] of input.entries()) headers[name] = value
    return headers
  }
  for (const [name, value] of Object.entries(input)) {
    if (value == null) continue
    headers[name] = value
  }
  return headers
}

// This client reads bodies exactly as sent. Asking for a compressed body would
// hand the caller bytes it cannot decode, so the encoding negotiation is dropped
// and upstreams answer with identity.
function stripAcceptEncoding(headers) {
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === 'accept-encoding') delete headers[name]
  }
  return headers
}

function responseHeaders(raw) {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    if (value == null) continue
    if (Array.isArray(value)) for (const entry of value) headers.append(name, entry)
    else headers.set(name, String(value))
  }
  return headers
}

function bodyLength(body) {
  if (body == null) return null
  if (typeof body === 'string') return Buffer.byteLength(body)
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return body.byteLength
  return null
}

// Browsers and fetch turn a 301/302 POST into a GET and leave other methods
// alone; 303 becomes a GET except for HEAD. 307/308 keep the method and body.
function redirectTarget({ status, method, body, headers, from, to }) {
  const nextHeaders = { ...headers }
  let nextMethod = method
  let nextBody = body
  if ((status === 303 && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
    nextMethod = 'GET'
    nextBody = undefined
  }
  if (nextBody === undefined) {
    for (const name of Object.keys(nextHeaders)) {
      if (BODY_HEADERS.test(name)) delete nextHeaders[name]
    }
  }
  if (from.origin !== to.origin) {
    for (const name of Object.keys(nextHeaders)) {
      if (CREDENTIAL_HEADERS.test(name)) delete nextHeaders[name]
    }
  }
  return { method: nextMethod, body: nextBody, headers: nextHeaders }
}

export function createUpstreamFetch({
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  headersTimeoutMs = DEFAULT_HEADERS_TIMEOUT_MS,
  resetAfterTimeouts = DEFAULT_RESET_AFTER_TIMEOUTS,
  maxSockets = 64,
  onReset = null
} = {}) {
  const newPool = () => ({
    'http:': new HttpAgent({ keepAlive: true, maxSockets }),
    'https:': new HttpsAgent({ keepAlive: true, maxSockets })
  })
  let pool = newPool()
  let consecutiveTimeouts = 0
  let resets = 0

  const resetPool = () => {
    for (const agent of Object.values(pool)) agent.destroy()
    pool = newPool()
    consecutiveTimeouts = 0
    resets += 1
    onReset?.({ resets })
  }

  const noteTimeout = () => {
    consecutiveTimeouts += 1
    if (consecutiveTimeouts >= resetAfterTimeouts) resetPool()
  }

  const fetchUpstream = (url, init = {}, redirectCount = 0) => new Promise((resolve, reject) => {
    const target = new URL(typeof url === 'string' ? url : String(url))
    const protocol = target.protocol === 'https:' ? 'https:' : 'http:'
    const send = protocol === 'https:' ? httpsRequest : httpRequest
    const method = String(init.method ?? 'GET').toUpperCase()
    const signal = init.signal ?? null
    if (signal?.aborted) {
      reject(codedError('request aborted before it started', 'aborted'))
      return
    }
    // Node keeps the brackets in URL.hostname for IPv6 literals; http.request
    // wants the bare address.
    const hostname = target.hostname.replace(/^\[|\]$/g, '')
    const headers = stripAcceptEncoding(toHeaderObject(init.headers))
    const body = init.body
    const length = bodyLength(body)
    if (length != null && !Object.keys(headers).some((name) => name.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(length)
    }
    const responseTimeoutMs = init.headersTimeoutMs ?? headersTimeoutMs

    let settled = false
    let connectTimer = null
    let headersTimer = null
    let onAbort = null

    const clearTimers = () => {
      if (connectTimer) clearTimeout(connectTimer)
      if (headersTimer) clearTimeout(headersTimer)
      connectTimer = null
      headersTimer = null
    }
    const clearAbort = () => {
      if (onAbort && signal) signal.removeEventListener('abort', onAbort)
      onAbort = null
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimers()
      clearAbort()
      request.destroy()
      reject(error)
    }

    const request = send({
      protocol,
      hostname,
      port: target.port || (protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method,
      headers,
      agent: pool[protocol]
    })

    connectTimer = setTimeout(() => {
      noteTimeout()
      fail(codedError(`upstream connect timed out after ${connectTimeoutMs}ms`, 'upstream_connect_timeout'))
    }, connectTimeoutMs)

    if (responseTimeoutMs > 0) {
      headersTimer = setTimeout(() => {
        noteTimeout()
        fail(codedError(`upstream sent no response headers within ${responseTimeoutMs}ms`, 'upstream_headers_timeout'))
      }, responseTimeoutMs)
    }

    onAbort = () => fail(codedError('request aborted', 'aborted'))
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    request.on('socket', (socket) => {
      const connected = () => {
        if (connectTimer) clearTimeout(connectTimer)
        connectTimer = null
      }
      // A pooled socket arrives already connected; a fresh HTTPS socket only
      // reports 'secureConnect' once the TLS handshake finishes.
      const ready = protocol === 'https:' ? socket.secureConnecting === false : !socket.connecting
      if (ready) connected()
      else socket.once(protocol === 'https:' ? 'secureConnect' : 'connect', connected)
    })

    request.on('error', (error) => {
      fail(codedError(error?.message ?? 'upstream request failed', error?.code ?? 'upstream_error'))
    })

    request.on('response', (upstream) => {
      if (settled) {
        upstream.destroy()
        return
      }
      settled = true
      clearTimers()
      consecutiveTimeouts = 0

      const location = upstream.headers.location
      if (location && REDIRECT_STATUSES.has(upstream.statusCode) && redirectCount < MAX_REDIRECTS) {
        upstream.resume()
        clearAbort()
        const next = new URL(location, target)
        const redirected = redirectTarget({ status: upstream.statusCode, method, body, headers, from: target, to: next })
        resolve(fetchUpstream(next, {
          ...init,
          method: redirected.method,
          headers: redirected.headers,
          body: redirected.body
        }, redirectCount + 1))
        return
      }

      // The response headers arrived, but the caller's signal must still be able
      // to stop a stalled body (the request timeout is a total bound).
      clearAbort()
      if (signal) {
        onAbort = () => upstream.destroy(codedError('request aborted', 'aborted'))
        signal.addEventListener('abort', onAbort, { once: true })
      }
      upstream.on('close', clearAbort)
      upstream.on('aborted', () => upstream.destroy())

      const empty = NO_BODY_STATUSES.has(upstream.statusCode) || method === 'HEAD'
      const stream = empty ? null : Readable.toWeb(upstream)
      resolve(new Response(stream, {
        status: upstream.statusCode,
        statusText: upstream.statusMessage,
        headers: responseHeaders(upstream.headers)
      }))
    })

    if (body == null) request.end()
    else if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) request.end(body)
    else if (typeof body.pipe === 'function') body.pipe(request)
    else request.end(String(body))
  })

  return {
    fetch: fetchUpstream,
    reset: resetPool,
    stats: () => ({ resets, consecutiveTimeouts })
  }
}