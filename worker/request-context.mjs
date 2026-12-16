// Per-request context for diagnostics.
//
// The gateway handles several conversations at once, so a log line that only
// says "fetch:stalled GET api.example.com" cannot be tied to the model or route
// that asked for it. The sidecar opens one context per incoming request and
// fills in the model once routing resolves; the diagnostics read it back when
// they log. AsyncLocalStorage follows timers and promises, so a stall detected
// 30 seconds later still names the request that caused it.

import { AsyncLocalStorage } from 'node:async_hooks'

export const requestContext = new AsyncLocalStorage()

export function withRequestContext(store, fn) {
  return requestContext.run(store, fn)
}

export function currentRequestContext() {
  return requestContext.getStore() ?? null
}

// 'req=r-ab12 model=aliyun/deepseek-v4.1-flash-1017', or '' without a context.
export function requestLabel(context = currentRequestContext()) {
  if (!context) return ''
  const parts = []
  if (context.id) parts.push(`req=${context.id}`)
  if (context.model) parts.push(`model=${context.model}`)
  return parts.join(' ')
}