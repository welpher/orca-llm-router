// Root-cause diagnostics for the gateway.
//
// The plugin host once answered /health while every real upstream request hung
// with no socket and no error. The evidence that would have named the failing
// layer died with the restart that fixed it, so the gateway now records enough
// to tell the layers apart while the failure is still happening:
//
//   - did fetch get called, and did it ever settle?
//   - can the process resolve DNS, open a raw socket, fetch the same origin and
//     fetch another origin at that moment?
//   - which handles are still active?
//
// Nothing here moves request data: only method, host, status, duration and an
// error code are logged. Paths, queries, headers and bodies never are.

import { lookup as dnsLookup } from 'node:dns/promises'
import { connect as netConnect } from 'node:net'
import { requestLabel } from './request-context.mjs'

const DEFAULT_SLOW_MS = 5_000
const DEFAULT_STALL_MS = 30_000
const DEFAULT_REPORT_MS = 60_000
const DEFAULT_PROBE_COOLDOWN_MS = 300_000
const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const EXCERPT_LIMIT = 200
const TOKEN_PATTERN = /\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]+)/gi

// Rate-limit / quota headers worth keeping. A provider that says 429 usually
// also says which limit it was and when it resets; that is the difference
// between a transient throttle and an exhausted balance.
export const RATE_LIMIT_HEADERS = [
  'x-ratelimit-remaining-requests',
  'x-ratelimit-remaining-tokens',
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens',
  'anthropic-ratelimit-requests-remaining',
  'anthropic-ratelimit-tokens-remaining',
  'anthropic-ratelimit-requests-reset',
  'anthropic-ratelimit-tokens-reset'
]

const realTimers = { setTimeout, clearTimeout, setInterval, clearInterval }

// 'https://api.example.com:8443/v1/chat?token=…' -> 'api.example.com:8443'.
// The path and query are dropped on purpose: they can carry credentials.
export function fetchTargetLabel(url) {
  try {
    const target = new URL(typeof url === 'string' ? url : String(url))
    return target.host || target.hostname || 'unknown-host'
  } catch {
    return 'invalid-url'
  }
}

// The upstream error body (already sanitized by the sidecar) explains why a
// provider said 502. Flatten it, drop obvious credentials, cap the length.
function summarizeBody(raw, limit = EXCERPT_LIMIT) {
  if (raw == null) return ''
  let text = raw
  if (typeof raw !== 'string') {
    try { text = JSON.stringify(raw) } catch { return '' }
  }
  if (typeof text !== 'string') return ''
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  const redacted = flat.replace(TOKEN_PATTERN, '[redacted]')
  const capped = redacted.length > limit ? `${redacted.slice(0, limit)}\u2026` : redacted
  return capped.replace(/"/g, `'`)
}

function contextSuffix() {
  const label = requestLabel()
  return label ? ` ${label}` : ''
}

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)
// Collapse whitespace: these values are spliced into a single log line, and a
// crafted error body must not be able to forge a second line.
const asText = (value) => (typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : '')

// Every provider buries the machine-readable reason somewhere else:
//   OpenAI      { error: { type: 'insufficient_quota', code: 'insufficient_quota' } }
//   Anthropic   { type: 'error', error: { type: 'rate_limit_error', details: { error_code } } }
//   DashScope   { code: 'Throttling.AllocationQuota', message, request_id }
//   Gemini      { error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ reason }] } }
// Return the fields we can actually branch on, and nothing invented: an
// unrecognized body yields null so the caller keeps treating it as unknown.
export function describeUpstreamError(raw, { includeMessage = false } = {}) {
  if (raw == null) return null
  let body = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return null
    try { body = JSON.parse(text) } catch { return null }
  }
  const root = asObject(body)
  if (!root) return null
  const error = asObject(root.error)
  const details = asObject(error?.details)
  const detailList = Array.isArray(error?.details) ? error.details : []
  const reason = detailList.map((item) => asText(asObject(item)?.reason)).find(Boolean) ?? ''
  const code = asText(error?.code) || asText(root.code) || asText(details?.error_code)
  // `status` is Gemini's RESOURCE_EXHAUSTED/INVALID_ARGUMENT enum; on other
  // providers it is an HTTP number that adds nothing to the log line.
  const statusEnum = typeof error?.status === 'string' ? asText(error.status) : ''
  const type = asText(error?.type)
  // A message is not a machine-readable code, but it is the only thing some
  // gateways send (`{"error":{"message":"Invalid API key"}}`). Keep it so the
  // classifier can recognise a rejected credential; the log line still prints
  // only code/type/status/reason.
  const message = asText(error?.message) || asText(root.message)
  if (!code && !type && !statusEnum && !reason && !message) return null
  return {
    ...(code ? { code } : {}),
    ...(type ? { type } : {}),
    ...(statusEnum ? { status: statusEnum } : {}),
    ...(reason ? { reason } : {}),
    ...(message ? { message } : {})
  }
}

// Header allowlist only: never copy an authorization or cookie header into a
// log line. Values are short by nature; cap them anyway.
export function pickRateLimitHeaders(headers, { max = 8 } = {}) {
  const picked = {}
  if (!headers || typeof headers.get !== 'function') return picked
  let count = 0
  for (const name of RATE_LIMIT_HEADERS) {
    if (count >= max) break
    const value = headers.get(name)
    if (value == null || value === '') continue
    picked[name] = String(value).replace(/\s+/g, ' ').trim().slice(0, 64)
    count += 1
  }
  return picked
}

export function describeFetch(fn) {
  if (typeof fn !== 'function') return `missing (${typeof fn})`
  return fn.name || 'anonymous'
}

// Node's public API does not expose active handles, but the internal accessor
// is read-only and is exactly what tells "no socket was ever created" from
// "a socket exists but nothing is moving".
export function describeActiveHandles(handles, getHandles = () => globalThis.process?._getActiveHandles?.() ?? []) {
  try {
    const list = handles ?? getHandles() ?? []
    const counts = new Map()
    for (const handle of list) {
      const name = handle?.constructor?.name ?? 'unknown'
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    if (!counts.size) return 'none'
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `${name}:${count}`).join(',')
  } catch {
    return 'unavailable'
  }
}

function createWithTimeout(timeoutMs, timers) {
  return function withTimeout(label, work) {
    return new Promise((resolve) => {
      let done = false
      const finish = (text) => {
        if (done) return
        done = true
        timers.clearTimeout(handle)
        resolve(text)
      }
      const handle = timers.setTimeout(() => finish(`${label}:timeout`), timeoutMs)
      Promise.resolve().then(work).then(
        (value) => finish(`${label}:ok${value ? `(${value})` : ''}`),
        (error) => finish(`${label}:${error?.code ?? error?.name ?? 'error'}`)
      )
    })
  }
}

// The control experiment: when one fetch is stuck, check every layer under it
// with short, independent timeouts. The combination names the failure:
//
//   dns:timeout                                   -> resolver
//   tcp:timeout / tcp:ECONNREFUSED                -> network path
//   tcp:ok + sameHost:timeout + neutral:ok        -> that origin's pool/queue
//   tcp:ok + sameHost:timeout + neutral:timeout   -> the global fetch stack
//   sameHost:ok                                   -> upstream was just slow
export function createStallProbe({
  fetchImpl,
  lookup = dnsLookup,
  connect = netConnect,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  timers = realTimers
} = {}) {
  const withTimeout = createWithTimeout(timeoutMs, timers)

  const tcpProbe = (hostname, port) => new Promise((resolve) => {
    let done = false
    const socket = connect({ host: hostname, port })
    const finish = (text) => {
      if (done) return
      done = true
      timers.clearTimeout(handle)
      try { socket?.destroy?.() } catch { /* already gone */ }
      resolve(text)
    }
    const handle = timers.setTimeout(() => finish('tcp:timeout'), timeoutMs)
    socket?.once?.('connect', () => finish('tcp:ok'))
    socket?.once?.('error', (error) => finish(`tcp:${error?.code ?? 'error'}`))
  })

  return async function probe({ host, url } = {}) {
    if (typeof fetchImpl !== 'function') return 'probe:unavailable'
    let target = null
    try { target = new URL(String(url)) } catch { return 'invalid-url' }
    const hostname = (target.hostname || String(host ?? '').replace(/:\d+$/, '')).replace(/^\[|\]$/g, '')
    if (!hostname) return 'invalid-url'
    const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80)
    const [dns, tcp, sameHost, neutral] = await Promise.all([
      withTimeout('dns', async () => {
        const addresses = await lookup(hostname)
        return `${Array.isArray(addresses) ? addresses.length : 1}addr`
      }),
      tcpProbe(hostname, port),
      withTimeout('sameHost', async () => {
        const response = await fetchImpl(String(url), {
          method: 'GET',
          signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined
        })
        try { await response?.body?.cancel?.() } catch { /* body already unused */ }
        return String(response?.status ?? 'unknown')
      }),
      withTimeout('neutral', async () => {
        const response = await fetchImpl('https://example.com/', {
          method: 'GET',
          signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined
        })
        try { await response?.body?.cancel?.() } catch { /* body already unused */ }
        return String(response?.status ?? 'unknown')
      })
    ])
    return `${dns} ${tcp} ${sameHost} ${neutral}`
  }
}

export function createFetchObserver({
  fetchImpl,
  log = () => {},
  now = Date.now,
  slowAfterMs = DEFAULT_SLOW_MS,
  stallAfterMs = DEFAULT_STALL_MS,
  reportEveryMs = DEFAULT_REPORT_MS,
  probeCooldownMs = DEFAULT_PROBE_COOLDOWN_MS,
  probe = null,
  snapshot = () => describeActiveHandles(),
  timers = realTimers
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('createFetchObserver needs a fetch function')

  const pending = new Map()
  const lastProbeAt = new Map()
  let nextId = 1

  const report = () => {
    if (!pending.size) return
    const items = [...pending.values()]
    const oldest = Math.min(...items.map((item) => now() - item.startedAt))
    const hosts = [...new Set(items.map((item) => item.host))].join(', ')
    log('warn', `fetch:pending ${pending.size} request(s), oldest ${Math.round(oldest / 1000)}s, ${hosts}`)
  }
  const reporter = timers.setInterval(report, reportEveryMs)
  reporter?.unref?.()

  const runProbe = (host, url) => {
    if (typeof probe !== 'function') return
    const at = now()
    const last = lastProbeAt.get(host)
    if (last != null && at - last < probeCooldownMs) return
    lastProbeAt.set(host, at)
    let result
    try {
      result = probe({ host, url })
    } catch (error) {
      log('warn', `fetch:probe ${host} failed ${error?.code ?? error?.name ?? 'error'}`)
      return
    }
    Promise.resolve(result)
      .then((text) => { if (text) log('warn', `fetch:probe ${host} ${text}${contextSuffix()}`) })
      .catch((error) => log('warn', `fetch:probe ${host} failed ${error?.code ?? error?.name ?? 'error'}`))
  }

  // Wrap an arbitrary network call (native fetch, a proxy tunnel, a test
  // double) in the same pending/stall/slow/failed accounting. Routes that
  // tunnel through node:net instead of fetch still have to name a stalled
  // request when it happens.
  const observe = (call) => async (url, init = {}) => {
    const id = nextId++
    const host = fetchTargetLabel(url)
    const method = String(init?.method ?? 'GET').toUpperCase()
    const startedAt = now()
    pending.set(id, { host, method, startedAt })
    const stall = timers.setTimeout(() => {
      log('warn', `fetch:stalled ${method} ${host} ${Math.round(stallAfterMs / 1000)}s pending=${pending.size} handles=${snapshot()}${contextSuffix()}`)
      runProbe(host, url)
    }, stallAfterMs)
    stall?.unref?.()
    try {
      const response = await call(url, init)
      const elapsed = now() - startedAt
      if (elapsed >= slowAfterMs) log('info', `fetch:slow ${method} ${host} ${response?.status} ${elapsed}ms${contextSuffix()}`)
      return response
    } catch (error) {
      const elapsed = now() - startedAt
      const code = error?.code ?? error?.cause?.code ?? error?.name ?? 'error'
      log('warn', `fetch:failed ${method} ${host} ${code} ${elapsed}ms${contextSuffix()}`)
      throw error
    } finally {
      pending.delete(id)
      timers.clearTimeout(stall)
    }
  }
  const fetch = observe(fetchImpl)

  return {
    fetch,
    observe,
    pending: () => pending.size,
    dispose: () => { timers.clearInterval(reporter) }
  }
}

// Gateway failures are visible in the panel, but that log lives in memory and
// disappears with the worker. Mirror 5xx requests into the durable plugin log,
// throttled, so an incident survives a restart. Entry fields are already
// sanitized by the sidecar (no headers or bodies).
export function createFailureLogger({
  log = () => {},
  now = Date.now,
  minIntervalMs = 5_000,
  statusFrom = 500,
  // 429 and the legacy 420 are request-level outcomes the agent sees; keep
  // them in the durable plugin log so a rate-limit incident does not die with
  // the panel's in-memory log.
  includeStatuses = [429, 420]
} = {}) {
  let lastAt = -Infinity
  let suppressed = 0
  return function logFailure(entry) {
    const status = Number(entry?.status ?? 0)
    if (!(status >= statusFrom || includeStatuses.includes(status))) return
    const at = now()
    if (at - lastAt < minIntervalMs) {
      suppressed += 1
      return
    }
    const attempts = Array.isArray(entry.attempts) && entry.attempts.length ? ` attempts=${entry.attempts.join(' ')}` : ''
    const failures = Array.isArray(entry.failures) && entry.failures.length
      ? ` failures=${entry.failures.map((failure) => {
          const credential = failure?.credential ? `@${failure.credential}` : ''
          return `${failure?.provider ?? '?'}/${failure?.model ?? '?'}#${failure?.status ?? failure?.error ?? '?'}${credential}`
        }).join(' ')}`
      : ''
    const retryAfter = Number(entry?.retryAfter) > 0 ? ` retry-after=${Number(entry.retryAfter)}s` : ''
    // The status alone cannot say whether a 429 was a transient throttle, a
    // spend cap, or an empty balance. Print the provider's own words.
    const described = entry?.upstreamError ?? {}
    const errorCode = ['code', 'type', 'status', 'reason']
      .filter((field) => asText(described[field]))
      .map((field) => `${field}=${asText(described[field])}`)
      .join(' ')
    const limits = Object.entries(entry?.upstreamRateHeaders ?? {})
      .filter(([name]) => name !== 'retry-after')
      // Sanitize here too: this line must stay one line whatever the source.
      .map(([name, value]) => `${name}=${String(value).replace(/\s+/g, ' ').slice(0, 64)}`)
      .join(' ')
    const gap = suppressed ? ` (+${suppressed} similar suppressed)` : ''
    const excerpt = summarizeBody(entry?.responseBody)
    log('warn', `request failed ${status} ${entry?.protocol ?? ''} ${entry?.requestModel ?? ''}${attempts}${failures}${retryAfter}${errorCode ? ` ${errorCode}` : ''}${limits ? ` limits="${limits}"` : ''}${gap}${contextSuffix()}${excerpt ? ` error="${excerpt}"` : ''}`)
    lastAt = at
    suppressed = 0
  }
}
