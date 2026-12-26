import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../src/panel'
import type { RouterConfig } from '../src/protocol'

const config: RouterConfig = {
  version: 3,
  token: 'orca-router',
  providers: [
    {
      name: 'anthropic',
      displayName: 'Anthropic',
      baseUrl: 'https://api.anthropic.com',
      protocols: ['anthropic_messages'],
      models: [{ id: 'existing-model' }, { id: 'custom-extra' }],
      keys: []
    }
  ],
  routes: [
    {
      name: 'fast',
      targets: [{ provider: 'anthropic', model: 'existing-model' }],
      strategy: 'fastest',
      enabled: true
    }
  ],
  aliases: {},
  policies: [],
  defaultFallback: { mode: 'retry', models: [], retryCount: 2 },
  clientKeys: [],
  agentProfiles: []
}

const status = {
  running: true,
  host: '127.0.0.1',
  port: 18080,
  providers: [
    {
      name: 'anthropic',
      displayName: 'Anthropic',
      baseUrl: 'https://api.anthropic.com',
      protocols: ['anthropic_messages'],
      models: ['existing-model', 'custom-extra'],
      keyCount: 0,
      health: { state: 'healthy', latencyMs: 180, samples: 6, failures: 0, lastSuccessAt: Date.now() - 5_000 }
    }
  ],
  upstreams: [],
  policies: [],
  aliases: {},
  clientKeys: [],
  agentProfiles: [],
  agents: [],
  logs: []
}

const usage = {
  window: 'today',
  since: Date.now() - 3_600_000,
  requests: 0,
  successRate: 1,
  errors: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  cost: 0,
  avgLatencyMs: 0,
  byProvider: [],
  byModel: [],
  totals: {}
}

test('model picker filters fetched models and adds only the selected ones', async () => {
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.discoverModels': {
        ok: true,
        models: ['existing-model', 'new-alpha', 'new-beta'],
        provider: 'anthropic'
      },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  await app.press(app.findAll({ text: 'Fetch models' })[0])
  assert.ok(app.find({ label: 'Filter models' }), 'picker opens after fetching')

  assert.equal(app.valueOf({ label: 'existing-model' }), true, 'saved models start selected')
  assert.equal(app.valueOf({ label: 'new-alpha' }), false, 'new models start unselected')

  await app.toggle({ label: 'new-alpha' })
  assert.equal(app.valueOf({ label: 'new-alpha' }), true, 'individual checkbox toggles on')
  await app.toggle({ label: 'new-alpha' })
  assert.equal(app.valueOf({ label: 'new-alpha' }), false, 'individual checkbox toggles off')

  await app.press({ text: 'Select all' })
  assert.equal(app.valueOf({ label: 'new-alpha' }), true, 'select all checks new models')
  await app.press({ text: 'Deselect all' })
  assert.equal(app.valueOf({ label: 'new-alpha' }), false, 'deselect all clears new models')
  assert.equal(app.valueOf({ label: 'existing-model' }), false, 'deselect all clears saved models')
  await app.press({ text: 'Select all' })
  assert.equal(app.valueOf({ label: 'existing-model' }), true, 'select all checks saved models')

  await app.press({ text: 'Deselect all' })
  await app.type({ label: 'Filter models' }, 'new-alpha', { replace: true })
  assert.equal(app.findAll({ label: 'new-beta' }).length, 0, 'filter hides other models')
  await app.press({ text: 'Select shown' })
  assert.equal(app.valueOf({ label: 'new-alpha' }), true, 'select shown checks filtered models')
  await app.press({ text: 'Apply' })

  assert.ok(saved, 'config saved')
  const models = saved.providers[0].models ?? []
  assert.deepEqual(
    models.map((model) => model.id),
    ['custom-extra', 'new-alpha'],
    'only selected fetched models are saved and unseen extras are kept'
  )
  assert.equal(app.find({ label: 'Filter models' }), null, 'picker closes after saving')
  await app.unmount()
})

test('provider editor exposes every endpoint and protocol, including gemini', async () => {
  const gatewayStatus = {
    ...status,
    providers: [
      {
        name: 'gateway',
        displayName: 'Gateway',
        baseUrl: 'https://gateway.test/v1',
        protocols: ['openai', 'anthropic', 'gemini'],
        models: ['model-a'],
        keyCount: 0
      }
    ]
  }
  const gatewayConfig: RouterConfig = {
    ...config,
    providers: [
      {
        name: 'gateway',
        displayName: 'Gateway',
        baseUrl: 'https://gateway.test/v1',
        protocols: ['openai', 'anthropic', 'gemini'],
        models: [{ id: 'model-a' }],
        keys: [],
        endpoints: [
          { baseUrl: 'https://gateway.test/v1', protocols: ['openai'] },
          { baseUrl: 'https://gateway.test', protocols: ['anthropic'] },
          { baseUrl: 'https://gateway.test', protocols: ['gemini'] }
        ]
      }
    ]
  }
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': gatewayStatus as never,
      'router.config.get': () => ({ config: saved ?? gatewayConfig }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  await app.press({ label: 'Edit provider gateway' })
  await app.settled()
  assert.ok(app.find({ label: 'Base URL 1' }), 'the first endpoint is editable')
  assert.ok(app.find({ label: 'Base URL 2' }), 'a second endpoint is editable')
  assert.ok(app.find({ text: '✓ Gemini' }), 'the gemini protocol is exposed')
  await app.type({ label: 'Base URL 2' }, 'https://gateway.test/api', { replace: true })
  await app.press({ text: 'Save' })
  await app.settled()

  assert.ok(saved, 'the edit is persisted')
  const provider = saved.providers[0]
  assert.deepEqual(
    provider.endpoints?.map((endpoint) => endpoint.baseUrl),
    ['https://gateway.test/v1', 'https://gateway.test/api'],
    'endpoint URLs are saved in order'
  )
  assert.deepEqual(provider.protocols, ['openai', 'anthropic', 'gemini'], 'every protocol survives the edit')
  await app.unmount()
})

test('a route can pull every provider models into the target list', async () => {
  let saved: RouterConfig | null = null
  const statusFor = () => {
    const source = saved ?? config
    return {
      ...status,
      providers: source.providers.map((provider) => ({
        name: provider.name,
        displayName: provider.displayName,
        baseUrl: provider.baseUrl,
        protocols: provider.protocols,
        models: (provider.models ?? []).map((model) => model.id),
        keyCount: (provider.keys ?? []).length
      }))
    }
  }
  const host = mockHost({
    requests: {
      'router.status': statusFor as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.discoverAllModels': {
        ok: true,
        providers: [{ provider: 'anthropic', models: ['existing-model', 'brand-new'] }]
      },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  await app.press({ text: 'New route' })
  await app.type({ label: 'Model alias' }, 'fast', { replace: true })
  await app.press({ text: 'Choose targets' })
  await app.press({ text: 'Fetch all models from all providers' })
  assert.ok(app.find({ label: 'anthropic/brand-new' }), 'a fetched model joins the route target list')

  await app.toggle({ label: 'anthropic/brand-new' })
  await app.press({ text: 'Done' })
  await app.press({ text: 'Add' })

  assert.ok(saved, 'the route is saved')
  const cfg = saved as RouterConfig
  assert.deepEqual(
    cfg.providers[0].models?.map((model) => model.id),
    ['existing-model', 'custom-extra', 'brand-new'],
    'the picked target is saved to its provider'
  )
  assert.deepEqual(
    cfg.routes.find((entry) => entry.name === 'fast')?.targets,
    [{ provider: 'anthropic', model: 'brand-new' }],
    'the route targets the fetched model'
  )
  await app.unmount()
})

test('overview groups configuration and traffic stats with the missing error and model counts', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': {
        ...usage,
        requests: 5,
        successRate: 0.8,
        errors: 1,
        inputTokens: 1_200,
        outputTokens: 800,
        totalTokens: 2_000,
        cachedTokens: 0,
        uncachedTokens: 2_000,
        cost: 0.05,
        avgLatencyMs: 420
      },
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'overview' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(app.find({ text: 'Models' }), 'the model count is on the dashboard')
    assert.ok(app.find({ text: 'Errors' }), 'the error count is on the dashboard')
    assert.ok(app.find({ text: 'Token usage' }), 'the token breakdown is on the dashboard')
    assert.ok(app.find({ text: '1.2K' }), 'the input token count is visible')
    assert.ok(app.find({ text: 'Total tokens' }), 'the total token count is visible')
  } finally {
    await app.unmount()
  }
})

test('provider key rows show rolling usage and the tightest quota meter', async () => {
  const keyedConfig: RouterConfig = {
    ...config,
    providers: [{
      ...config.providers[0],
      keys: [{ id: 'primary', secretKey: 'KEY_1', limits: { rpd: 100 } }]
    }]
  }
  const keyedStatus = {
    ...status,
    providers: [{
      ...status.providers[0],
      keyCount: 1,
      keyUsage: [{
        id: 'primary',
        secretKey: 'KEY_1',
        enabled: true,
        state: 'ready',
        requests: { minute: 1, hour: 15, day: 15 },
        tokens: { minute: 100, hour: 1_200, day: 1_200 },
        images: { minute: 0, hour: 0, day: 0 },
        meters: [{
          field: 'rpd',
          kind: 'requests',
          windowMs: 86_400_000,
          used: 15,
          limit: 100,
          remaining: 85,
          utilization: 0.15
        }],
        utilization: 0.15
      }]
    }]
  }
  const host = mockHost({
    secrets: { KEY_1: 'sk-ant-existing' },
    requests: {
      'router.status': keyedStatus as never,
      'router.config.get': { config: keyedConfig },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': {
        providers: [{
          provider: 'anthropic',
          keys: [{
            id: 'primary',
            secretKey: 'KEY_1',
            enabled: true,
            status: 'ok',
            fetchedAt: Date.now(),
            errors: [],
            meters: [{
              id: 'rolling-5h',
              kind: 'quota',
              label: '5h limit',
              unit: '%',
              limit: 100,
              used: 42,
              remaining: 58
            }, {
              id: 'weekly',
              kind: 'quota',
              label: 'Weekly limit',
              unit: '%',
              limit: 100,
              used: 31,
              remaining: 69
            }]
          }]
        }]
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(app.find({ text: '42 %' }), 'the provider quota bar is visible')
    assert.ok(app.find({ text: '5h limit · 42% / 100%' }), 'the provider window is named')
    assert.ok(app.find({ text: 'Provider quota' }), 'the provider section is labelled')
    assert.equal(app.findAll({ text: '24h: 15 req · 1.2K tok' }).length, 1, 'the usage summary appears once beside the key')
    assert.equal(app.findAll({ text: '5h limit: 42%' }).length, 1, 'provider rate summaries stack beside the key')
    assert.equal(app.findAll({ text: 'Weekly limit: 31%' }).length, 1, 'every provider window gets its own stacked line')
    assert.ok(app.find({ text: '15 %' }), 'the local percentage is visible')
    assert.ok(app.find({ text: 'rpd 15 / 100 per day' }), 'the limiting window is named')
    assert.ok(app.find({ text: 'Local limits' }), 'the local section is labelled')
    assert.equal(app.find({ text: 'View' }), null, 'there is no view button')
    assert.equal(app.find({ text: 'Copy key' }), null, 'copy starts under options')
    await app.press({ text: 'Options' })
    await app.settled()
    assert.ok(app.find({ label: 'Key name' }), 'options expose the key name')
    assert.equal(app.find({ label: 'API key' }), null, 'the key value field stays hidden until requested')
    assert.equal(app.find({ label: 'New API key' }), null, 'the old replacement field is gone')
    assert.ok(app.find({ text: 'Edit key' }), 'options expose an edit key action')
    assert.ok(app.find({ text: 'Copy key' }), 'copy is inside key options')
    assert.equal(app.find({ text: 'View' }), null, 'key options still have no view button')
    await app.press({ text: 'Edit key' })
    await app.settled()
    const apiKeyField = app.find({ label: 'API key' })
    assert.ok(apiKeyField, 'edit key opens the value field')
    assert.equal(app.valueOf(apiKeyField), 'sk-ant-existing', 'edit key loads the existing secret')
    await app.type(apiKeyField, '-updated')
    assert.equal(app.valueOf(apiKeyField), 'sk-ant-existing-updated', 'the loaded secret can be edited')
    assert.equal(app.find({ text: 'Edit key' }), null, 'the edit action hides while the field is open')
  } finally {
    await app.unmount()
  }
})

test('a held key shows why it is out and can be cleared from the row', async () => {
  const keyedConfig: RouterConfig = {
    ...config,
    providers: [{
      ...config.providers[0],
      keys: [{ id: 'primary', secretKey: 'KEY_1' }]
    }]
  }
  const blockedStatus = {
    ...status,
    providers: [{
      ...status.providers[0],
      keyCount: 1,
      keyUsage: [{
        id: 'primary',
        secretKey: 'KEY_1',
        enabled: true,
        state: 'quota-exhausted',
        block: { reason: 'quota', code: 'insufficient_quota', until: Date.now() + 18 * 60_000 },
        requests: { minute: 0, hour: 0, day: 0 },
        tokens: { minute: 0, hour: 0, day: 0 },
        images: { minute: 0, hour: 0, day: 0 },
        meters: [],
        utilization: 0
      }]
    }]
  }
  const cleared: any[] = []
  const host = mockHost({
    secrets: { KEY_1: 'sk-ant-existing' },
    requests: {
      'router.status': blockedStatus as never,
      'router.config.get': { config: keyedConfig },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] },
      'router.keyBlock.clear': (input: any) => {
        cleared.push(input)
        return { ok: true, cleared: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    assert.ok(
      app.find({ label: 'quota exhausted' }),
      'the mark icon names the reason'
    )
    assert.ok(
      JSON.stringify(app.tree()).includes('retry in 18m'),
      'the mark tooltip says when it comes back'
    )
    assert.ok(
      !JSON.stringify(app.tree()).includes('insufficient_quota'),
      'the provider code stays out of the tooltip'
    )
    await app.press({ text: 'Options' })
    await app.settled()
    assert.ok(app.find({ text: 'Remove key' }), 'the key actions stay available next to the mark')
    assert.ok(app.find({ text: 'Clear mark' }), 'the explicit Clear mark action is under Options')
    await app.press({ text: 'Clear mark' })
    await app.settled()
    assert.equal(cleared.length, 1)
    assert.equal(cleared[0].provider, 'anthropic')
    assert.equal(cleared[0].secretKey, 'KEY_1')
  } finally {
    await app.unmount()
  }
})

test('each kind of held key gets its own framed icon', async () => {
  const threeKeys: RouterConfig = {
    ...config,
    providers: [{
      ...config.providers[0],
      keys: [
        { id: 'spent', secretKey: 'KEY_SPENT' },
        { id: 'windowed', secretKey: 'KEY_WINDOW' },
        { id: 'rejected', secretKey: 'KEY_AUTH' }
      ]
    }]
  }
  const key = (id: string, secretKey: string, state: any, block: any) => ({
    id,
    secretKey,
    enabled: true,
    state,
    block,
    requests: { minute: 0, hour: 0, day: 0 },
    tokens: { minute: 0, hour: 0, day: 0 },
    images: { minute: 0, hour: 0, day: 0 },
    meters: [],
    utilization: 0
  })
  const threeStatus = {
    ...status,
    providers: [{
      ...status.providers[0],
      keyCount: 3,
      keyUsage: [
        key('spent', 'KEY_SPENT', 'quota-exhausted', { reason: 'quota', code: 'insufficient_quota', until: Date.now() + 1_200_000 }),
        key('windowed', 'KEY_WINDOW', 'window-limited', { reason: 'window', code: 'RateQuota', until: Date.now() + 20_000 }),
        key('rejected', 'KEY_AUTH', 'auth-invalid', { reason: 'auth', code: 'invalid_api_key', until: null })
      ]
    }]
  }
  const host = mockHost({
    secrets: { KEY_SPENT: 'a', KEY_WINDOW: 'b', KEY_AUTH: 'c' },
    requests: {
      'router.status': threeStatus as never,
      'router.config.get': { config: threeKeys },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    const spent = app.find({ label: /quota exhausted/ })
    assert.equal(spent?.props.icon, 'error', 'a spent balance is the error glyph')
    const windowed = app.find({ label: /rate limited/ })
    assert.equal(windowed?.props.icon, 'warning', 'a rolling limit is the warning glyph')
    const rejected = app.find({ label: /key rejected/ })
    assert.equal(rejected?.props.icon, 'plug', 'a rejected credential is the plug glyph')
    for (const mark of [spent, windowed, rejected]) {
      assert.equal(mark?.props.variant, 'outline', 'every held key sits in a frame')
    }
    assert.equal(spent?.props.tone, 'danger', 'a spent balance frames red')
    assert.equal(windowed?.props.tone, undefined, 'a rolling limit keeps the neutral frame')
    assert.equal(rejected?.props.tone, 'danger', 'a rejected credential frames red')
    assert.match(String(rejected?.props?.tooltip ?? ''), /until the key is edited/, 'an auth mark has no countdown')
  } finally {
    await app.unmount()
  }
})

test('the provider Usage button probes, shows a detected quota, and can save it', async () => {
  const keyedConfig: RouterConfig = {
    ...config,
    providers: [{ ...config.providers[0], keys: [{ id: 'primary', secretKey: 'KEY_1' }] }]
  }
  let saved: { provider?: string; usageFetch?: any } | null = null
  const connector = {
    id: 'probe-openrouter',
    type: 'http-json',
    endpoint: 'https://api.anthropic.com/v1/credits',
    auth: 'provider-api-key',
    mapping: {
      meters: [{
        id: 'balance',
        kind: 'balance',
        label: 'Balance',
        limit: '$.data.total_credits',
        used: '$.data.total_usage',
        unit: 'USD'
      }]
    }
  }
  const reported = {
    provider: 'anthropic',
    keys: [{
      id: 'primary',
      secretKey: 'KEY_1',
      enabled: true,
      status: 'ok',
      fetchedAt: Date.now(),
      errors: [],
      meters: [{ id: 'balance', kind: 'balance', label: 'Balance', unit: 'USD', remaining: 12 }]
    }]
  }
  const host = mockHost({
    requests: {
      'router.status': { ...status, providers: [{ ...status.providers[0], keyCount: 1 }] } as never,
      'router.config.get': { config: keyedConfig },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': () => ({
        providers: [saved ? reported : { provider: 'anthropic', keys: [], reason: 'no-endpoint' }]
      }),
      'router.usageProbe': {
        provider: 'anthropic',
        ok: true,
        endpoint: connector.endpoint,
        secretKey: 'KEY_1',
        connector,
        meters: [{ id: 'balance', kind: 'balance', label: 'Balance', unit: 'USD', remaining: 12 }],
        errors: [],
        tried: [{ url: connector.endpoint, status: 200 }]
      },
      'router.provider.usage': (input: { provider?: string; usageFetch?: any }) => {
        saved = input
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.equal(app.find({ text: 'Balance' }), null, 'no provider quota before the click')
    await app.press({ text: 'Fetch usage' })
    await app.settled()
    assert.ok(app.find({ text: 'Balance' }), 'the probe result is shown inline')
    assert.ok(app.find({ text: 'Save usage source' }), 'the detected source can be saved')
    await app.press({ text: 'Save usage source' })
    await app.settled()
    assert.ok(saved, 'the detected connector is persisted')
    assert.equal(saved.usageFetch.connectors[0].endpoint, connector.endpoint)
    assert.ok(app.find({ text: 'Usage source saved' }), 'the save is confirmed')
  } finally {
    await app.unmount()
  }
})

test('the Usage button explains a failed probe and the editor saves a custom source', async () => {
  const keyedConfig: RouterConfig = {
    ...config,
    providers: [{ ...config.providers[0], keys: [{ id: 'primary', secretKey: 'KEY_1' }] }]
  }
  let saved: { provider?: string; usageFetch?: any } | null = null
  const host = mockHost({
    requests: {
      'router.status': { ...status, providers: [{ ...status.providers[0], keyCount: 1 }] } as never,
      'router.config.get': { config: keyedConfig },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [{ provider: 'anthropic', keys: [], reason: 'no-endpoint' }] },
      'router.usageProbe': {
        provider: 'anthropic',
        ok: false,
        reason: 'not-found',
        tried: [{ url: 'https://api.anthropic.com/v1/credits', status: 404 }]
      },
      'router.provider.usage': (input: { provider?: string; usageFetch?: any }) => {
        saved = input
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'Fetch usage' })
    await app.settled()
    assert.ok(app.find({ text: 'No usage source found after trying 1 endpoint.' }), 'the probe result is explained')
    await app.press({ text: 'Set up' })
    await app.settled()
    assert.ok(app.find({ text: 'Usage source' }), 'the usage source editor opens')
    await app.type({ label: 'Usage endpoint' }, 'https://api.example.test/v1/credits', { replace: true })
    await app.type(
      { label: 'Meters JSON' },
      '[{"id":"balance","label":"Balance","remaining":"$.data.balance","unit":"USD"}]',
      { replace: true }
    )
    await app.press({ text: 'Save usage source' })
    await app.settled()
    assert.ok(saved, 'the custom connector is persisted')
    assert.equal(saved.usageFetch.connectors[0].endpoint, 'https://api.example.test/v1/credits')
    assert.equal(saved.usageFetch.connectors[0].mapping.meters[0].remaining, '$.data.balance')
    assert.ok(
      app.find({ text: 'No usage source found after trying 1 endpoint.' }),
      'the fetch result is visible on the edit page where the source was saved'
    )
  } finally {
    await app.unmount()
  }
})

test('routing shows the routes list and creates a route', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(app.find({ text: 'How routing works' }), 'the routing page explains routes')
    assert.ok(app.find({ text: 'Routes' }), 'the routes list is on the routing page')
    assert.ok(app.find({ text: 'fast' }), 'saved routes are listed')
    assert.equal(app.find({ text: 'Global Policies' }), null, 'policies moved off the routing page')

    await app.press({ text: 'New route' })
    assert.ok(app.find({ label: 'Model alias' }), 'the top action opens the route editor')
  } finally {
    await app.unmount()
  }
})

test('route editor hides the ordered chain in fastest mode and reorders in ordered mode', async () => {
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'New route' })
    await app.type({ label: 'Model alias' }, 'smart', { replace: true })
    await app.press({ text: 'Choose targets' })

    // Fastest first: order is decided at request time, so no reorder list is shown.
    await app.toggle({ label: 'anthropic/existing-model' })
    await app.toggle({ label: 'anthropic/custom-extra' })
    assert.equal(app.find({ text: 'Resolved chain' }), null, 'the resolved chain preview is gone')
    assert.ok(app.find({ text: 'Resolved order' }), 'the order section is always visible')
    assert.equal(app.findAll({ text: '↓' }).length, 0, 'fastest mode has no reorder controls')

    // Ordered mode: the reorder list appears and the dropdown can switch back.
    await app.select({ label: 'Try sequence' }, 'ordered')
    assert.ok(app.find({ label: 'Try sequence' }), 'the sequence dropdown sits beside the order title')
    const tree = JSON.stringify(app.tree())
    assert.ok(!tree.includes('["1","."]'), 'the index renders as one text node so its period cannot wrap')

    const downs = app.findAll({ text: '↓' })
    assert.equal(downs.length, 2, 'each selected target has a move-down control')
    await app.press(downs[0])
    await app.press({ text: 'Done' })
    await app.press({ text: 'Add' })

    assert.deepEqual(
      saved?.routes.find((entry) => entry.name === 'smart')?.targets,
      [
        { provider: 'anthropic', model: 'custom-extra' },
        { provider: 'anthropic', model: 'existing-model' }
      ],
      'move-down reorders the saved targets'
    )
  } finally {
    await app.unmount()
  }
})

test('global policies live under settings', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(app.find({ label: 'Global Policies' }), 'policies live under settings')

    await app.press({ text: 'New policy' })
    assert.ok(app.find({ label: 'Policy name' }), 'the top action opens the policy editor')
  } finally {
    await app.unmount()
  }
})

test('add-policy form saves every policy field the worker supports', async () => {
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'New policy' })

    // The form exposes the match-all switch, the operator list, the default
    // model field, the multi-rewrite control and the fallback picker.
    assert.ok(app.find({ label: 'Policy name' }), 'policy name field')
    assert.ok(app.find({ label: 'Match all requests' }), 'match-all switch')
    assert.ok(app.find({ label: 'Operator' }), 'operator select')
    assert.ok(app.find({ label: 'Default model (optional)' }), 'default model field')
    assert.ok(app.find({ text: 'Add rewrite' }), 'add rewrite button')
    assert.ok(app.find({ label: 'Filter fallback targets' }), 'fallback picker')
    assert.ok(
      !JSON.stringify(app.tree()).includes('"maxHeight":240'),
      'the policy page has no nested scroll box'
    )

    await app.type({ label: 'Policy name' }, 'Catch all', { replace: true })
    await app.toggle({ label: 'Match all requests' })
    assert.equal(app.find({ label: 'Operator' }), null, 'condition fields hide for match-all')
    await app.type({ label: 'Default model (optional)' }, 'anthropic/claude-sonnet-4-5', { replace: true })

    await app.press({ text: 'Add rewrite' })
    await app.type({ label: 'Path' }, 'request.body.tools', { replace: true })
    await app.select({ label: 'Operation' }, 'array-replace')
    assert.ok(app.find({ label: 'Match value' }), 'array-replace exposes a match value')
    await app.type({ label: 'Value' }, '{"type":"new"}', { replace: true })
    await app.type({ label: 'Match value' }, 'old-tool', { replace: true })

    await app.toggle({ label: 'fast (route)' })
    await app.press({ text: 'Add' })

    assert.ok(saved, 'config saved')
    const policy = saved.policies[0]
    assert.equal(policy.name, 'Catch all')
    assert.equal(policy.condition, null, 'match-all saves a null condition')
    assert.equal(policy.model, 'anthropic/claude-sonnet-4-5')
    assert.deepEqual(policy.rewrites, [
      { key: 'request.body.tools', operation: 'array-replace', value: { type: 'new' }, match: 'old-tool' }
    ], 'array rewrite keeps its operation, parsed value and match')
    assert.equal(policy.fallback?.mode, 'provider-chain')
    assert.deepEqual(policy.fallback?.models, ['fast'], 'the policy points at the route, not a copy of its targets')
  } finally {
    await app.unmount()
  }
})

test('a policy fallback can point at a route or a raw provider/model target', async () => {
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'New policy' })
    await app.type({ label: 'Policy name' }, 'claude', { replace: true })
    await app.toggle({ label: 'fast (route)' })
    await app.toggle({ label: 'anthropic/existing-model' })
    await app.press({ text: 'Add' })

    assert.ok(saved, 'config saved')
    const policy = saved.policies.find((entry) => entry.name === 'claude')
    assert.deepEqual(
      policy?.fallback,
      { mode: 'provider-chain', models: ['fast', 'anthropic/existing-model'] },
      'a fallback chain mixes a named route and a raw provider/model target'
    )
  } finally {
    await app.unmount()
  }
})

test('the routing page reports migrated legacy chains and can dismiss the report', async () => {
  let saved: RouterConfig | null = null
  const migrated: RouterConfig = {
    ...config,
    migration: [{
      at: Date.now(),
      kind: 'global-chain',
      from: 'Global default fallback',
      to: 'default-failover',
      targets: [{ provider: 'anthropic', model: 'existing-model' }],
      note: 'No longer applies automatically; point a model name at this route to use it.'
    }]
  }
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? migrated }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(
      app.find({ text: 'Global default fallback → default-failover (anthropic/existing-model)' }),
      'the migration report is visible'
    )
    await app.press({ text: 'Dismiss' })
    assert.ok(saved, 'config saved')
    assert.deepEqual(saved.migration, [], 'the report is dismissed')
  } finally {
    await app.unmount()
  }
})

test('route editor keeps a custom target and flags a provider that is not configured', async () => {
  let saved: RouterConfig | null = null
  const legacy: RouterConfig = {
    ...config,
    routes: [
      { name: 'legacy', targets: [{ provider: 'openai', model: 'gpt-5' }], strategy: 'ordered', enabled: true }
    ]
  }
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? legacy }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ label: 'Edit route legacy' })
    await app.press({ text: 'Choose targets' })
    assert.ok(app.find({ label: 'openai/gpt-5' }), 'the custom target stays selected while editing')
    await app.press({ text: 'Done' })
    assert.ok(
      app.find({ text: 'Provider "openai" is not configured; this target is skipped.' }),
      'an unknown provider prefix is flagged instead of silently misrouting'
    )
    await app.press({ text: 'Save' })

    assert.ok(saved, 'config saved')
    const route = saved.routes?.find((entry) => entry.name === 'legacy')
    assert.deepEqual(route?.targets, [{ provider: 'openai', model: 'gpt-5' }])
  } finally {
    await app.unmount()
  }
})

test('route editor saves provider/model targets and speed preference', async () => {
  let saved: RouterConfig | null = null
  const emptyRoutes: RouterConfig = { ...config, routes: [] }
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? emptyRoutes }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'New route' })
    await app.type({ label: 'Model alias' }, 'fast', { replace: true })
    await app.press({ text: 'Choose targets' })
    await app.type({ label: 'Filter targets' }, 'model existing', { replace: true })
    assert.equal(app.findAll({ label: 'anthropic/custom-extra' }).length, 0, 'words match in any order and hide other targets')
    await app.press({ text: 'Select shown' })
    assert.equal(app.valueOf({ label: 'anthropic/existing-model' }), true, 'select shown ticks the filtered targets')
    await app.type({ label: 'Filter targets' }, 'custom', { replace: true })
    await app.toggle({ label: 'anthropic/custom-extra' })
    await app.press({ text: 'Done' })
    await app.type({ label: 'Retries per target' }, '4', { replace: true })
    await app.press({ text: 'Add' })

    assert.ok(saved, 'config saved')
    const route = saved.routes?.find((entry) => entry.name === 'fast')
    assert.ok(route, 'the route is saved under the agent-facing name')
    assert.equal(route.strategy, 'fastest', 'the speed/health preference is saved')
    assert.equal(route.retries, 4, 'the per-target retry count is saved')
    assert.deepEqual(route.targets, [
      { provider: 'anthropic', model: 'existing-model' },
      { provider: 'anthropic', model: 'custom-extra' }
    ])
  } finally {
    await app.unmount()
  }
})

test('settings groups global behavior and config', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(app.find({ label: 'Global Policies' }), 'global policies are under settings')
    assert.ok(app.find({ label: 'Compress prompts' }), 'request optimization is under settings')
    assert.ok(app.find({ label: 'Priority tiers' }), 'key scheduling is under settings')
    assert.ok(app.find({ text: 'Create client key' }), 'client access is under settings')
    assert.ok(app.find({ text: 'Export config' }), 'import/export is under settings')
    assert.equal(app.findAll({ text: 'Default failover' }).length, 0, 'no global failover pane')
    assert.equal(
      app.findAll({ label: 'Order rule and default chains by speed and health' }).length,
      0,
      'no global health toggle'
    )
  } finally {
    await app.unmount()
  }
})

test('provider card hides health chrome when there is no sample', async () => {
  const withoutHealth = {
    ...status,
    providers: [{ ...status.providers[0], health: undefined }]
  }
  const host = mockHost({
    requests: {
      'router.status': withoutHealth as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.equal(app.find({ text: 'no data' }), null, 'no empty health badge')
    assert.equal(app.find({ text: 'No speed sample' }), null, 'no empty speed line')
  } finally {
    await app.unmount()
  }
})

test('providers tab no longer owns scheduling policy', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.equal(app.find({ text: 'Scheduling' }), null, 'scheduling lives on the Routing tab now')
    assert.equal(app.find({ text: 'Priority tiers' }), null, 'pool policy is not under Providers')
    assert.ok(app.find({ text: 'healthy' }), 'the provider card shows its health badge')
    assert.ok(app.find({ text: 'Response avg 180 ms / 6 reqs' }), 'the provider card combines the average and request count')
  } finally {
    await app.unmount()
  }
})

test('a provider whose last outcome failed does not keep reading ok', async () => {
  const failedHealth = {
    state: 'degraded',
    latencyMs: 1635,
    samples: 642,
    failures: 1,
    lastSuccessAt: Date.now() - 53 * 60_000,
    lastFailureAt: Date.now() - 60_000
  }
  const host = mockHost({
    requests: {
      'router.status': { ...status, providers: [{ ...status.providers[0], health: failedHealth }] } as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    assert.ok(app.find({ text: 'Response avg 1635 ms / 642 reqs' }), 'the metrics line is rendered')
    assert.ok(app.find({ text: /^failed / }), 'the trailing status reports the recent failure')
    assert.equal(app.find({ text: /^ok \d/ }), null, 'it no longer pairs a failure with ok')
  } finally {
    await app.unmount()
  }
})

test('custom provider form uses the same grouped sections as the editor', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()

    assert.ok(app.find({ text: 'Provider name' }), 'name sits inline above the groups')
    assert.ok(app.find({ label: 'Base URL' }), 'the Endpoint group exposes the base URL')
    assert.ok(app.find({ text: 'Protocol' }), 'the Endpoint group exposes the protocol chips')
    assert.ok(app.find({ text: 'Usage source' }), 'the Usage source group is present')
    assert.ok(app.findAll({ text: 'Add endpoint' }).length, 'multiple endpoints can be added')

    await app.press({ text: 'Add endpoint' })
    await app.settled()
    assert.ok(app.find({ label: 'Base URL 2' }), 'a second endpoint can be edited')
  } finally {
    await app.unmount()
  }
})

test('leaving Add provider discards the custom form draft', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()
    await app.type({ label: 'Name' }, 'scratch', { replace: true })
    await app.toggle(app.find({ label: 'Enabled' }))
    assert.equal(app.valueOf(app.find({ label: 'Enabled' })), false, 'the draft switch can be turned off')
    await app.press({ text: '← Back' })
    await app.settled()
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()
    assert.equal(app.valueOf(app.find({ label: 'Enabled' })), true, 'the switch starts on again after Back')
    assert.equal(app.valueOf(app.find({ label: 'Name' })), '', 'the custom draft is discarded on Back')
  } finally {
    await app.unmount()
  }
})

test('custom provider saves its grouped endpoints and usage connector', async () => {
  let saved: RouterConfig | null = null
  let usageSaved: { provider?: string; usageFetch?: { connectors: { endpoint: string; method?: string }[] } } | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      },
      'router.provider.usage': (input) => {
        usageSaved = input
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()
    await app.type({ label: 'Name' }, 'gateway', { replace: true })
    await app.type({ label: 'Base URL' }, 'https://one.test/v1', { replace: true })
    await app.press({ text: 'Add endpoint' })
    await app.settled()
    await app.type({ label: 'Base URL 2' }, 'https://two.test', { replace: true })
    await app.press({ text: 'OpenAI' })
    await app.type(
      { label: 'Usage endpoint' },
      'https://one.test/credits',
      { replace: true }
    )
    await app.select({ label: 'Method' }, 'POST')
    await app.type(
      { label: 'Meters JSON' },
      '[{"id":"balance","label":"Balance","remaining":"$.balance","unit":"USD"}]',
      { replace: true }
    )
    await app.press({ text: 'Add' })
    await app.settled()

    assert.ok(saved, 'the provider is persisted')
    const provider = saved.providers.find((item) => item.name === 'gateway')
    assert.ok(provider, 'the new provider exists')
    assert.deepEqual(
      provider.endpoints?.map((endpoint) => endpoint.baseUrl),
      ['https://one.test/v1', 'https://two.test'],
      'both grouped endpoints are saved'
    )
    assert.deepEqual(provider.protocols, ['openai'], 'the enabled protocol is saved')
    assert.equal(usageSaved?.provider, 'gateway', 'the usage connector is saved with the provider')
    assert.equal(usageSaved?.usageFetch?.connectors[0].method, 'POST', 'the chosen method is saved')
  } finally {
    await app.unmount()
  }
})

test('config save omits the worker-owned modelWindows cache', async () => {
  // A provider whose /v1/models returns a large catalog can add thousands of
  // entries to modelWindows. That cache is owned by the worker, so the panel
  // must not round-trip it on save or the message exceeds Orca's size limit.
  const modelWindows: Record<string, { contextWindow: number }> = {}
  for (let index = 0; index < 2000; index += 1) {
    modelWindows[`url:https://api.numes.ai\u0000model-${index}`] = { contextWindow: 128000 }
  }
  const configWithWindows: RouterConfig = { ...config, modelWindows }
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? configWithWindows }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()
    await app.type({ label: 'Name' }, 'numes', { replace: true })
    await app.type({ label: 'Base URL' }, 'https://api.numes.ai', { replace: true })
    await app.press({ text: 'Add' })
    await app.settled()

    assert.ok(saved, 'the provider is persisted')
    assert.ok(saved.providers.find((item) => item.name === 'numes'), 'the new provider exists')
    assert.equal(saved.modelWindows, undefined, 'the worker-owned cache is not sent back on save')
  } finally {
    await app.unmount()
  }
})

const webchatProviderView = {
  name: 'deepseek-web',
  displayName: 'DeepSeek Web',
  baseUrl: '',
  protocols: ['openai'],
  models: ['deepseek-chat', 'deepseek-reasoner'],
  keyCount: 1,
  transport: 'deepseek-web'
} as never

async function openWebChatDialog(app: Awaited<ReturnType<typeof mount>>) {
  await app.press({ text: 'Add provider' })
  await app.settled()
  await app.press({ text: 'Web chat' })
  await app.settled()
}

test('add provider dialog offers to add both free web providers', async () => {
  const calls: string[] = []
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.webchat.auth.status': ({ provider }: { provider: string }) => ({
        ok: true,
        configured: false,
        secretKey: `webchat:${provider}:auth`,
        session: null
      }),
      'router.webchat.setup': ({ transport }: { transport: string }) => {
        calls.push(`setup:${transport}`)
        return { ok: true, provider: transport, created: true, secretKey: `webchat:${transport}:auth` }
      },
      'router.webchat.auth.start': ({ provider }: { provider: string }) => {
        calls.push(`start:${provider}`)
        return { ok: true, mode: 'launch', port: 9222, profileDir: '', source: '', reused: false, secretKey: `webchat:${provider}:auth` }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    await openWebChatDialog(app)
    const tree = JSON.stringify(app.tree())
    assert.ok(tree.includes('deepseek-web.png'), 'the DeepSeek logo is rendered')
    assert.ok(tree.includes('qwen-web.png'), 'the Qwen logo is rendered')
    assert.equal(app.findAll({ text: 'Add as a provider' }).length, 2, 'both web services can be added')
    await app.press(app.findAll({ text: 'Add as a provider' })[0])
    await app.settled()
    assert.deepEqual(calls, ['start:deepseek-web'], 'adding a service only starts the browser login; the provider is created after verification')
  } finally {
    await app.unmount()
  }
})

test('add provider dialog exposes login, paste and session actions for a configured provider', async () => {
  const calls: string[] = []
  const host = mockHost({
    requests: {
      'router.status': { ...status, providers: [webchatProviderView] } as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.webchat.auth.status': () => ({
        ok: true,
        configured: true,
        secretKey: 'webchat:deepseek-web:auth',
        session: null
      }),
      'router.webchat.auth.start': ({ provider }: { provider: string }) => {
        calls.push(`start:${provider}`)
        return { ok: true, mode: 'launch', port: 9222, profileDir: '', source: '', reused: false, secretKey: `webchat:${provider}:auth` }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    await openWebChatDialog(app)
    assert.ok(app.find({ text: 'Connected' }), 'a signed-in provider shows a Connected badge')
    assert.ok(app.find({ text: 'Reconnect' }), 'a connected provider offers Reconnect, not the setup buttons')
    assert.ok(!app.find({ text: 'Paste auth JSON' }), 'setup buttons are hidden until reconnect is chosen')
    assert.ok(!app.find({ text: 'Test connection' }), 'duplicate provider actions are not shown in the dialog')
    await app.press({ text: 'Reconnect' })
    await app.settled()
    assert.ok(app.find({ text: 'Web login' }), 'the reconnect dialog offers Web login')
    assert.ok(app.find({ text: 'Paste auth JSON' }), 'the reconnect dialog offers paste auth')
    await app.press({ text: 'Web login' })
    await app.settled()
    assert.deepEqual(calls, ['start:deepseek-web'], 'Web login calls the auth start handler')
    assert.ok(app.find({ text: 'Capture credentials' }), 'the capture step appears after login starts')
  } finally {
    await app.unmount()
  }
})

test('leaving Web chat cancels the in-flight login even after switching modes', async () => {
  const calls: string[] = []
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.webchat.auth.status': ({ provider }: { provider: string }) => ({
        ok: true,
        configured: false,
        secretKey: `webchat:${provider}:auth`,
        session: null
      }),
      'router.webchat.auth.start': ({ provider }: { provider: string }) => {
        calls.push(`start:${provider}`)
        return { ok: true, mode: 'launch', port: 9222, profileDir: '', source: '', reused: false, secretKey: `webchat:${provider}:auth` }
      },
      'router.webchat.auth.cancel': ({ provider }: { provider: string }) => {
        calls.push(`cancel:${provider}`)
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    await openWebChatDialog(app)
    await app.press(app.findAll({ text: 'Add as a provider' })[0])
    await app.settled()
    assert.deepEqual(calls, ['start:deepseek-web'], 'the login starts the browser session')
    await app.press({ text: 'From preset' })
    await app.settled()
    assert.deepEqual(
      calls,
      ['start:deepseek-web', 'cancel:deepseek-web'],
      'switching away from Web chat cancels the running login'
    )
    await app.press({ text: '← Back' })
    await app.settled()
    assert.deepEqual(calls, ['start:deepseek-web', 'cancel:deepseek-web'], 'Back does not cancel an already-closed login')
  } finally {
    await app.unmount()
  }
})

test('a failed provider test is shown as an error, not a success message', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.testProvider': {
        results: [{ provider: 'anthropic', ok: false, status: 401, message: 'Invalid API key' }]
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    await app.press({ text: 'Test' })
    await app.settled()
    const callouts = app.findAll({ type: 'Callout' })
    assert.ok(callouts.some((callout) => callout.props.title === 'Something went wrong'), 'a failed test uses the error callout')
    assert.ok(callouts.some((callout) => callout.text.includes('anthropic failed')), 'the failure reason is shown')
    assert.ok(!callouts.some((callout) => callout.props.title === 'Done'), 'a failed test does not read as a success')
  } finally {
    await app.unmount()
  }
})

test('the status poll leaves a failure message in place', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.testProvider': {
        results: [{ provider: 'anthropic', ok: false, status: 401, message: 'Invalid API key' }]
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    await app.press({ text: 'Test' })
    await app.settled()
    assert.ok(app.find({ text: /anthropic failed/ }), 'the failure is shown before the poll')
    await new Promise((resolve) => setTimeout(resolve, 5_500))
    await app.settled()
    assert.ok(app.find({ text: /anthropic failed/ }), 'the periodic refresh does not clear the error')
  } finally {
    await app.unmount()
  }
})

test('a provider row keeps its models behind the count chip', async () => {
  const models = Array.from({ length: 14 }, (_, index) => `m${index + 1}`)
  const host = mockHost({
    requests: {
      'router.status': {
        ...status,
        providers: [{ ...status.providers[0], models }]
      } as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    assert.ok(app.find({ text: '14 models' }), 'the count chip replaces the flat model list')
    assert.equal(app.find({ text: 'Show all' }), null, 'models are not flattened into the row')
    await app.press({ text: '14 models' })
    await app.settled()
    assert.ok(app.find({ label: 'm14' }), 'pressing the chip lists every saved model, not only the tooltip preview')
  } finally {
    await app.unmount()
  }
})

test('the provider switch lives in the edit form and saves the provider flag', async () => {
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    assert.equal(app.findAll({ role: 'switch' }).length, 0, 'the provider list carries no switch')
    await app.press({ label: 'Edit provider anthropic' })
    await app.settled()
    const enabledSwitch = app.find({ label: 'Enabled' })
    assert.ok(enabledSwitch, 'the edit form carries the provider switch')
    assert.equal(app.valueOf(enabledSwitch), true, 'the switch starts on when the provider has no flag')
    await app.toggle(enabledSwitch)
    await app.press({ text: 'Save' })
    await app.settled()
    assert.equal(saved?.providers?.[0]?.enabled, false, 'saving writes the provider flag')
    assert.ok(app.find({ text: 'off' }), 'the list marks a switched-off provider')
    assert.equal(app.findAll({ text: 'Keys' }).length, 0, 'a switched-off provider collapses to its title row')
    assert.equal(app.findAll({ text: 'Fetch models' }).length, 0, 'a collapsed row hides its actions')
    await app.press({ label: 'Edit provider anthropic' })
    await app.settled()
    const reopen = app.find({ label: 'Enabled' })
    assert.ok(reopen, 'the edit form opens for a switched-off provider')
    assert.equal(app.valueOf(reopen), false, 'the switch remembers the saved off state')
    await app.toggle(reopen)
    await app.press({ text: 'Save' })
    await app.settled()
    assert.equal(saved?.providers?.[0]?.enabled, true, 'turning the switch back on saves the flag')
    assert.equal(app.findAll({ text: 'Keys' }).length, 1, 'turning the provider back on restores its row')
  } finally {
    await app.unmount()
  }
})

test('a config save rereads the worker config instead of a stale panel snapshot', async () => {
  let saved: RouterConfig | null = null
  let workerChanged = false
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({
        config: workerChanged ? { ...config, defaultModel: 'worker-changed/model' } : config
      }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    // Changed elsewhere after the panel loaded and before the 60s config poll.
    workerChanged = true
    await app.press({ label: 'Edit provider anthropic' })
    await app.settled()
    await app.toggle(app.find({ label: 'Enabled' }))
    await app.press({ text: 'Save' })
    await app.settled()
    assert.equal(
      saved?.defaultModel,
      'worker-changed/model',
      'the save starts from the worker config, not the panel snapshot'
    )
    assert.equal(saved?.providers?.[0]?.enabled, false, 'the edit is still applied')
  } finally {
    await app.unmount()
  }
})

test('a model line saves window and price columns into the model entry', async () => {
  let saved: RouterConfig | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.config.save': (input) => {
        saved = input.config
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  try {
    await app.settled()
    await app.press({ label: 'Edit provider anthropic' })
    await app.settled()
    await app.type(
      { label: 'Model IDs' },
      'existing-model | 128000 | 16384 | 1 | 2 | 0.5 | 0.5\nglm-5.4',
      { replace: true }
    )
    await app.press({ text: 'Save' })
    await app.settled()
    assert.deepEqual(saved?.providers?.[0]?.models, [
      {
        id: 'existing-model',
        contextWindow: 128000,
        maxOutput: 16384,
        cost: { input: 1, output: 2, cache_read: 0.5, cache_write: 0.5 }
      },
      { id: 'glm-5.4' }
    ])

    // The editor renders the stored prices back into the line, and clearing
    // the columns clears the cost.
    await app.press({ label: 'Edit provider anthropic' })
    await app.settled()
    assert.equal(
      app.valueOf({ label: 'Model IDs' }),
      'existing-model | 128000 | 16384 | 1 | 2 | 0.5 | 0.5\nglm-5.4'
    )
    await app.type({ label: 'Model IDs' }, 'existing-model\nglm-5.4', { replace: true })
    await app.press({ text: 'Save' })
    await app.settled()
    assert.deepEqual(saved?.providers?.[0]?.models, [{ id: 'existing-model' }, { id: 'glm-5.4' }])
  } finally {
    await app.unmount()
  }
})

test('route cards use compact strategy badges', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({
        config: {
          ...config,
          routes: [
            ...config.routes,
            {
              name: 'ordered',
              targets: [{ provider: 'anthropic', model: 'existing-model' }],
              strategy: 'ordered',
              enabled: true
            }
          ]
        }
      }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  try {
    await app.settled()
    assert.ok(app.find({ text: 'fastest' }), 'a fastest route shows a fastest badge')
    assert.ok(app.find({ text: 'in order' }), 'an ordered route shows an in order badge')
  } finally {
    await app.unmount()
  }
})

test('VPN servers live in Settings and can be attached to a route', async () => {
  const vpnConfig: RouterConfig = {
    ...config,
    vpnServers: [
      { id: 'vpn-office', name: 'Office HTTP', type: 'http', host: 'proxy.example', port: 3128 },
      { id: 'vpn-main', name: 'Home SOCKS', type: 'socks5', host: '127.0.0.1', port: 1080 }
    ],
    routes: [{ ...config.routes[0], vpn: 'vpn-main' }]
  }
  let savedVpn: Record<string, unknown> | null = null
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: vpnConfig }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.vpn.save': (input) => {
        savedVpn = input
        return { ok: true, server: { id: 'vpn-2', ...input.server } }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    assert.ok(app.find({ label: 'VPN / proxy servers' }), 'VPN card is under settings')
    assert.ok(app.find({ text: 'Home SOCKS' }), 'configured server is listed')
    assert.ok(app.find({ text: 'Office HTTP' }), 'the second configured server is listed too')
    await app.press(app.findAll({ text: 'Add VPN server' })[0])
    await app.type({ label: 'Server name' }, 'Work HTTP')
    await app.select({ label: 'Protocol' }, 'http')
    await app.type({ label: 'Server host' }, 'proxy.example')
    await app.type({ label: 'Server port' }, '3128')
    await app.type({ label: 'Proxy username' }, 'alice')
    await app.type({ label: 'Proxy password' }, 'secret')
    await app.press({ text: 'Add' })
    assert.ok(savedVpn, 'the worker received the new server')
    assert.deepEqual(savedVpn?.server, { name: 'Work HTTP', type: 'http', host: 'proxy.example', port: 3128 })
    assert.equal(savedVpn?.username, 'alice')
    assert.equal(savedVpn?.password, 'secret')
  } finally {
    await app.unmount()
  }

  const routingHost = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: vpnConfig }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const routing = await mount(panel, { host: routingHost, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await routing.settled()
  try {
    assert.ok(routing.find({ text: 'VPN: Home SOCKS' }), 'the route shows its VPN badge')
    await routing.press({ label: 'Edit route fast' })
    await routing.settled()
    assert.equal(routing.valueOf({ label: 'VPN / proxy' }), 'vpn-main', 'route editor loads the attached server')
  } finally {
    await routing.unmount()
  }
})

test('usage tab renders executive KPIs, optimization ROI, attribution tabs, and switches time windows', async () => {
  let requestedWindow = 'today'
  const richUsage = {
    ...usage,
    requests: 128,
    successRate: 0.98,
    errors: 2,
    inputTokens: 180_000,
    outputTokens: 60_000,
    totalTokens: 240_000,
    cachedTokens: 12_000,
    uncachedTokens: 228_000,
    cost: 1.85,
    unpricedRequests: 1,
    avgLatencyMs: 850,
    cacheHits: 12,
    cacheSavedTokens: 12_000,
    cacheSavedCost: 0.14,
    compressionSavedChars: 45_000,
    relayEvents: 2,
    byModel: [
      { model: 'claude-sonnet-4-5', count: 80 },
      { model: 'gpt-5', count: 48 }
    ],
    modelUsage: [
      { model: 'claude-sonnet-4-5', requests: 80, input: 120_000, output: 40_000, cacheRead: 8_000, cacheWrite: 1_000, cost: 1.25, priced: true },
      { model: 'gpt-5', requests: 48, input: 60_000, output: 20_000, cacheRead: 3_000, cacheWrite: 0, cost: 0.60, priced: true }
    ],
    byAgent: [
      { agent: 'claude-code', requests: 90, tokens: 160_000, cost: 1.40, failovers: 1 },
      { agent: 'codex', requests: 38, tokens: 80_000, cost: 0.45, failovers: 0 }
    ],
    byRoute: [
      { route: 'coding', requests: 80, tokens: 160_000, cost: 1.25, failovers: 1 },
      { route: 'fast', requests: 48, tokens: 80_000, cost: 0.60, failovers: 0 }
    ],
    byProviderSpend: [
      { provider: 'anthropic', requests: 80, tokens: 160_000, cost: 1.25, failovers: 1 },
      { provider: 'openai', requests: 48, tokens: 80_000, cost: 0.60, failovers: 0 }
    ],
    byKey: [
      { credential: 'key-1', requests: 128, tokens: 240_000, cost: 1.85, failovers: 1 }
    ],
    daily: [
      { day: '2026-11-20', requests: 60, input: 90_000, output: 30_000, cacheRead: 5_000, cacheWrite: 500, cost: 0.90, cacheHits: 6, failovers: 0 },
      { day: '2026-11-21', requests: 68, input: 90_000, output: 30_000, cacheRead: 7_000, cacheWrite: 500, cost: 0.95, cacheHits: 6, failovers: 1 }
    ]
  }

  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': (input: any) => {
        requestedWindow = input?.window ?? 'today'
        return richUsage
      },
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': {
        providers: [
          {
            provider: 'openai',
            keys: [
              {
                id: 'k-1',
                secretKey: 'OPENAI_KEY',
                enabled: true,
                status: 'ok',
                fetchedAt: Date.now(),
                errors: [],
                meters: [
                  { id: 'balance', label: 'Balance', unit: 'USD', remaining: 25.50 }
                ]
              }
            ]
          }
        ]
      }
    }
  })

  const app = await mount(panel, { host, persisted: { plugin: { tab: 'usage' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    // Toolbar buttons
    assert.ok(app.find({ text: 'Today' }), 'Today button is in toolbar')
    assert.ok(app.find({ text: '1h' }), '1h window button is in toolbar')
    assert.equal(app.find({ text: '24h' }), null, '24h is replaced by the 1h window')
    assert.ok(app.find({ text: '7d' }), '7d button is in toolbar')
    assert.ok(app.find({ label: 'Refresh usage' }), 'Refresh button is present')
    assert.ok(app.find({ label: 'Export usage CSV' }), 'Export CSV button is present')

    // Executive summary KPIs
    assert.ok(app.find({ text: 'Estimated spend' }), 'Spend KPI is rendered')
    assert.ok(app.find({ text: 'Token volume' }), 'Token volume KPI is rendered')
    assert.ok(app.find({ text: 'Cost saved' }), 'Cost saved KPI is rendered')

    // Optimization ROI card
    assert.ok(app.find({ label: 'Optimization ROI' }), 'Optimization card is visible')
    assert.ok(app.find({ text: 'Cache hits' }), 'Cache hits metric is visible')
    assert.ok(app.find({ text: 'Tokens saved' }), 'Tokens saved metric is visible')

    // Multi-dimensional attribution
    assert.ok(app.find({ label: 'Spend attribution' }), 'Attribution card is visible')
    assert.ok(app.find({ text: 'claude-sonnet-4-5' }), 'Model row is rendered')

    // Switch dimension to Agents
    await app.press({ text: 'Agent' })
    await app.settled()
    assert.ok(app.find({ text: 'claude-code' }), 'Agent row is rendered')

    // Switch dimension to Routes
    await app.press({ text: 'Route' })
    await app.settled()
    assert.ok(app.find({ text: 'coding' }), 'Route row is rendered')
    assert.ok(app.find({ text: '80 reqs · 160.0K tok' }), 'route row includes its token count')
    assert.equal(app.findAll({ text: '$1.25' }).length, 1, 'route cost is shown once, not repeated on its bar')
    assert.ok(app.find({ text: '1 failover' }), 'failover badge is singular for a single failover')

    // Switch dimension to Providers
    await app.press({ text: 'Provider' })
    await app.settled()
    assert.ok(app.find({ text: 'anthropic' }), 'Provider row is rendered')

    // Provider quotas & balances card
    assert.ok(app.find({ label: 'Provider quotas & balances' }), 'Quotas card is rendered')
    assert.ok(app.find({ text: '25.5 USD' }), 'Balance meter is rendered')

    // Time window switching
    await app.press({ text: '7d' })
    await app.settled()
    assert.equal(requestedWindow, '7d', 'switching window requests 7d from the worker')
  } finally {
    await app.unmount()
  }
})

test('editing and saving an OceanToken usage source keeps its POST method', async () => {
  const oceanConfig: RouterConfig = {
    ...config,
    providers: [
      {
        name: 'oceantoken',
        displayName: 'OceanToken',
        baseUrl: 'https://api.oceantoken.ai/v1',
        protocols: ['openai'],
        models: [],
        keys: [{ id: 'key-1', secretKey: 'OCEAN_KEY' }],
        usageFetch: {
          enabled: true,
          connectors: [{
            id: 'oceantoken',
            type: 'http-json',
            endpoint: 'https://api.oceantoken.ai/oceantoken/billing/summary',
            method: 'POST',
            auth: 'provider-api-key',
            mapping: { meters: [{ id: 'balance', kind: 'balance', label: 'Balance', remaining: '$.available', unit: '$.currency' }] }
          }]
        }
      }
    ]
  }
  const oceanStatus = {
    ...status,
    providers: [{ ...status.providers[0], name: 'oceantoken', displayName: 'OceanToken', keyCount: 1 }]
  }
  let saved: { provider?: string; usageFetch?: any } | null = null
  const host = mockHost({
    requests: {
      'router.status': oceanStatus as never,
      'router.config.get': () => ({ config: oceanConfig }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] },
      'router.provider.usage': (input: { provider?: string; usageFetch?: any }) => {
        saved = input
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()

  try {
    await app.press({ label: 'Edit provider oceantoken' })
    await app.settled()
    assert.equal(app.valueOf({ label: 'Method' }), 'POST', 'the saved POST method is shown in the form')
    await app.press({ text: 'Save usage source' })
    await app.settled()
    assert.ok(saved, 'the usage source is saved')
    assert.equal(saved.usageFetch.connectors[0].method, 'POST', 'POST survives an edit and save')
    assert.equal(saved.usageFetch.connectors[0].mapping.meters[0].unit, '$.currency')
  } finally {
    await app.unmount()
  }
})

test('a provider page hides the tab navigation and Back returns to the list', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'Add provider' })
    await app.settled()
    assert.equal(app.find({ text: 'Home' }), null, 'tab navigation is hidden on a full page')
    assert.ok(app.find({ text: '← Back' }), 'the page has a Back control')
    assert.ok(app.find({ text: 'Add' }), 'the primary action sits in the top bar')

    await app.press({ text: '← Back' })
    await app.settled()
    assert.ok(app.find({ text: 'Home' }), 'Back restores the tab navigation')
    assert.ok(app.find({ text: 'What providers are' }), 'Back returns to the providers list')
  } finally {
    await app.unmount()
  }
})

test('the route form keeps alias, retries and targets across the target sub-page', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'routing' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'New route' })
    await app.type({ label: 'Model alias' }, 'smart', { replace: true })
    await app.type({ label: 'Retries per target' }, '4', { replace: true })
    await app.press({ text: 'Choose targets' })
    await app.toggle({ label: 'anthropic/existing-model' })
    await app.press({ text: 'Done' })

    assert.equal(app.valueOf({ label: 'Model alias' }), 'smart', 'the alias survives the sub-page')
    assert.equal(app.valueOf({ label: 'Retries per target' }), '4', 'retries survive the sub-page')
    assert.ok(app.find({ text: 'anthropic/existing-model' }), 'the form summarizes the selected target')

    await app.press({ text: 'Choose targets' })
    assert.equal(app.valueOf({ label: 'anthropic/existing-model' }), true, 'the target stays checked')
  } finally {
    await app.unmount()
  }
})

test('a failed save keeps the page open and shows the error', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.keyUsage': { providers: [] },
      'router.config.save': () => {
        throw new Error('boom')
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()
    await app.type({ label: 'Name' }, 'gateway', { replace: true })
    await app.type({ label: 'Base URL' }, 'https://one.test/v1', { replace: true })
    await app.press({ text: 'Add' })
    await app.settled()

    assert.ok(app.find({ text: 'Add' }), 'the page stays open after a failed save')
    assert.ok(app.find({ text: 'Save failed: boom' }), 'the page shows the error')
    assert.equal(app.find({ text: 'Home' }), null, 'the tab navigation stays hidden')
  } finally {
    await app.unmount()
  }
})

test('fetching models from the provider editor returns to the same editor', async () => {
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.discoverModels': {
        ok: true,
        models: ['existing-model', 'new-alpha'],
        provider: 'anthropic'
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ label: 'Edit provider anthropic' })
    await app.settled()
    assert.ok(app.find({ label: 'Base URL' }), 'the provider editor opens as a page')
    await app.press({ text: 'Fetch models' })
    await app.settled()
    assert.ok(app.find({ label: 'Filter models' }), 'the model picker opens as a page')
    await app.press({ text: '← Back' })
    await app.settled()
    assert.ok(app.find({ label: 'Base URL' }), 'Back returns to the provider editor')
  } finally {
    await app.unmount()
  }
})

test('a preset provider shows a read-only Base URL and cannot add endpoints', async () => {
  const presetConfig: RouterConfig = {
    ...config,
    providers: [
      {
        name: 'alibaba-cn',
        displayName: 'Alibaba Bailian',
        type: 'preset',
        preset: 'alibaba-cn',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        protocols: ['openai'],
        models: [{ id: 'qwen-plus' }],
        keys: []
      }
    ]
  }
  const presetStatus = {
    ...status,
    providers: [
      {
        ...status.providers[0],
        name: 'alibaba-cn',
        displayName: 'Alibaba Bailian',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        protocols: ['openai'],
        models: ['qwen-plus']
      }
    ]
  }
  const host = mockHost({
    requests: {
      'router.status': presetStatus as never,
      'router.config.get': { config: presetConfig },
      'router.usage': usage,
      'router.presets': {
        presets: [
          {
            id: 'alibaba-cn',
            name: 'Alibaba Bailian',
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            capabilities: ['openai_chat_completions'],
            defaultModels: []
          }
        ],
        templates: []
      },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ label: 'Edit provider alibaba-cn' })
    await app.settled()
    const baseUrl = app.find({ label: 'Base URL' })
    assert.ok(baseUrl, 'the preset editor shows the Base URL')
    assert.equal(baseUrl.disabled, true, 'the preset Base URL is read-only')
    assert.ok(
      app.find({ text: 'Base URL comes from models.dev for this preset and cannot be changed.' }),
      'the form says where the URL comes from'
    )
    assert.equal(app.findAll({ text: 'Add endpoint' }).length, 0, 'a preset cannot add endpoints')
  } finally {
    await app.unmount()
  }
})

test('Settings has a Refresh models.dev button that reports the provider count', async () => {
  let refreshes = 0
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': { presets: [], templates: [] },
      'router.modelsDev.refresh': () => {
        refreshes += 1
        return { ok: true, changed: true, providers: 30 }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    assert.ok(app.find({ text: 'Refresh models.dev' }), 'the button is under settings')
    await app.press({ text: 'Refresh models.dev' })
    await app.settled()
    assert.equal(refreshes, 1, 'the worker was asked to refresh')
    assert.ok(app.find({ text: /models\.dev catalog refreshed \(30 providers\)/ }), 'the count is shown')
  } finally {
    await app.unmount()
  }
})

test('a preset suggests up to eight models and counts the rest', async () => {
  const many = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10']
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config }),
      'router.usage': usage,
      'router.presets': {
        presets: [
          {
            id: 'many',
            name: 'Many Models',
            baseUrl: 'https://many.example/v1',
            capabilities: ['openai_chat_completions'],
            defaultModels: many
          }
        ],
        templates: []
      },
      'router.keyUsage': { providers: [] }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'Add provider' })
    await app.settled()
    await app.type({ label: 'Preset' }, 'many', { replace: true })
    await app.settled()
    await app.press({ label: 'Many Models' })
    await app.settled()
    assert.ok(app.find({ text: 'Suggested models: m1, m2, m3, m4, m5, m6, m7, m8 +2 more' }), 'eight ids and a count')
  } finally {
    await app.unmount()
  }
})

test('the preset search narrows the preset list before choosing', async () => {
  const presets = [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      capabilities: ['openai_chat_completions'],
      defaultModels: ['deepseek-chat']
    },
    {
      id: 'groq',
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      capabilities: ['openai_chat_completions'],
      defaultModels: []
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      capabilities: ['openai_chat_completions'],
      defaultModels: []
    }
  ]
  const added: { presetId?: string; name?: string }[] = []
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': { config },
      'router.usage': usage,
      'router.presets': { presets, templates: [] },
      'router.keyUsage': { providers: [] },
      'router.provider.addPreset': (input) => {
        added.push(input)
        return { provider: 'groq' }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'Add provider' })
    await app.settled()
    // The toggle opens the full list without typing anything.
    await app.press({ label: 'Show presets' })
    await app.settled()
    assert.ok(app.find({ label: 'DeepSeek' }), 'the toggle lists every preset')
    assert.ok(app.find({ label: 'OpenRouter' }), 'no typing needed')
    await app.type({ label: 'Preset' }, 'groq', { replace: true })
    await app.settled()
    assert.ok(app.find({ label: 'Groq' }), 'typing lists the matching preset')
    assert.equal(app.findAll({ label: 'DeepSeek' }).length, 0, 'non-matching presets are hidden')
    await app.press({ label: 'Groq' })
    await app.settled()
    assert.equal(app.valueOf({ label: 'Preset' }), 'Groq — groq', 'choosing fills the search field')
    await app.press({ text: 'Add' })
    await app.settled()
    assert.deepEqual(added, [{ presetId: 'groq', name: 'groq' }], 'the chosen preset is added')
  } finally {
    await app.unmount()
  }
})

test('a custom provider template prefills the Custom provider form and saves as custom', async () => {
  let saved: RouterConfig | null = null
  const usageSaved: { provider?: string; usageFetch?: { connectors: { method?: string }[] } }[] = []
  const host = mockHost({
    requests: {
      'router.status': status as never,
      'router.config.get': () => ({ config: saved ?? config }),
      'router.usage': usage,
      'router.presets': {
        presets: [],
        templates: [
          {
            id: 'oceantoken',
            name: 'OceanToken',
            baseUrl: 'https://api.oceantoken.ai/v1',
            protocols: ['openai', 'responses', 'anthropic'],
            defaultModels: [],
            usage: {
              endpoint: 'https://api.oceantoken.ai/oceantoken/billing/summary',
              method: 'POST',
              auth: 'provider-api-key',
              mapping: { meters: [{ id: 'balance', kind: 'balance', label: 'Balance', remaining: '$.available', unit: '$.currency' }] }
            }
          }
        ]
      },
      'router.keyUsage': { providers: [] },
      'router.config.save': (input: { config: RouterConfig }) => {
        saved = input.config
        return { ok: true }
      },
      'router.provider.usage': (input: { provider?: string; usageFetch?: { connectors: { method?: string }[] } }) => {
        usageSaved.push(input)
        return { ok: true }
      }
    }
  })
  const app = await mount(panel, { host, persisted: { plugin: { tab: 'providers' } } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await app.settled()
  try {
    await app.press({ text: 'Add provider' })
    await app.press({ text: 'Custom provider' })
    await app.settled()
    await app.select({ label: 'Template' }, 'oceantoken')
    await app.settled()
    assert.equal(app.valueOf({ label: 'Name' }), 'oceantoken')
    assert.equal(app.valueOf({ label: 'Base URL' }), 'https://api.oceantoken.ai/v1')
    assert.equal(app.valueOf({ label: 'Usage endpoint' }), 'https://api.oceantoken.ai/oceantoken/billing/summary')
    await app.press({ text: 'Add' })
    await app.settled()
    assert.ok(saved, 'the template provider is saved')
    const provider = saved.providers.find((item) => item.name === 'oceantoken')
    assert.ok(provider, 'the template creates a custom provider')
    assert.equal(provider.type, 'custom')
    assert.deepEqual(provider.protocols, ['openai', 'responses', 'anthropic'])
    assert.equal(usageSaved[0]?.usageFetch?.connectors[0].method, 'POST')
  } finally {
    await app.unmount()
  }
})
