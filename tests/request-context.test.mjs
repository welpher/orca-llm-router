import test from 'node:test'
import assert from 'node:assert/strict'
import {
  withRequestContext,
  currentRequestContext,
  requestLabel
} from '../worker/request-context.mjs'

test('a request context is available inside its scope and gone outside', () => {
  assert.equal(currentRequestContext(), null)
  const seen = withRequestContext({ id: 'r-abc123', model: 'deepseek/deepseek-chat' }, () => currentRequestContext())
  assert.equal(seen.id, 'r-abc123')
  assert.equal(currentRequestContext(), null)
})

test('the context survives awaits and timers', async () => {
  const seen = await withRequestContext({ id: 'r-async', model: 'm' }, async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 5))
    return currentRequestContext()
  })
  assert.equal(seen.id, 'r-async')
  assert.equal(seen.model, 'm')
})

test('a mutable store can carry the model once the route is known', () => {
  const store = { id: 'r-mut', model: '', route: null }
  withRequestContext(store, () => {
    assert.equal(requestLabel(), 'req=r-mut')
    store.model = 'aliyun/deepseek-v4.1-flash-1017'
    store.route = 'coding'
    assert.equal(requestLabel(), 'req=r-mut model=aliyun/deepseek-v4.1-flash-1017')
  })
})

test('requestLabel stays empty without a context', () => {
  assert.equal(requestLabel(), '')
  assert.equal(requestLabel(null), '')
})