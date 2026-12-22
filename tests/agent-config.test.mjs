// Agents with file-based provider config get the router provider + fresh model
// list written on every config change, and their original files restored on
// opt-out. These tests use isolated HOME/XDG/TMP dirs via dynamic import.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sandbox = mkdtempSync(join(tmpdir(), 'orca-agent-config-'))
const previous = {
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  TMPDIR: process.env.TMPDIR
}
process.env.HOME = sandbox
process.env.XDG_CONFIG_HOME = join(sandbox, 'xdg')
process.env.TMPDIR = join(sandbox, 'tmp')
mkdirSync(process.env.TMPDIR, { recursive: true })

const { AGENT_CONFIG_TARGETS, AGENT_CONFIG_BACKUP_DIR, PI_AGENT_DIR, KILO_CONFIG_FILE, restoreAgentConfigs, writeAgentConfigs, writePiLaunchConfig, writeKiloLaunchConfig } = await import('../worker/agent-config.mjs')
const { syntheticModelId } = await import('../worker/agent-catalog.mjs')

const ALL_AGENTS = ['codebuddy', 'gemini', 'qwen-code', 'aider', 'goose', 'continue', 'kimi', 'jcode', 'crush', 'droid', 'openclaw', 'omp', 'hermes', 'kilo', 'cline']

function installedDirs() {
  for (const path of [
    '.aider', '.codebuddy', '.gemini', '.qwen', '.continue', '.kimi', '.jcode',
    '.factory', '.openclaw', '.omp', '.hermes', '.cline', '.pi',
    '.local/share/kilo'
  ]) mkdirSync(join(sandbox, path), { recursive: true })
  for (const path of ['goose', 'crush', 'kilo']) mkdirSync(join(process.env.XDG_CONFIG_HOME, path), { recursive: true })
  writeFileSync(AGENT_CONFIG_TARGETS.aider.yaml, 'auto-commits: true\n')
}

test.after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(sandbox, { recursive: true, force: true })
})

test('writes provider + model list into agent config files and restores them', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  const geminiSettings = AGENT_CONFIG_TARGETS.gemini.settings
  const aider = AGENT_CONFIG_TARGETS.aider.yaml
  installedDirs()
  writeFileSync(geminiEnv, 'USER_SETTING=keep\n')
  writeFileSync(geminiSettings, JSON.stringify({ mcp: { servers: {} } }, null, 2))

  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one', 'demo/two'],
    agents: ALL_AGENTS
  })
  assert.ok(written.includes('gemini') && written.includes('aider') && written.includes('continue'))

  const envText = readFileSync(geminiEnv, 'utf8')
  assert.match(envText, /USER_SETTING=keep/)
  assert.match(envText, /GOOGLE_GEMINI_BASE_URL="http:\/\/127\.0\.0\.1:18080"/)
  assert.match(envText, /GEMINI_MODEL="demo\/one"/)
  const settings = JSON.parse(readFileSync(geminiSettings, 'utf8'))
  assert.deepEqual(settings.mcp, { servers: {} })
  assert.equal(settings.env.GOOGLE_GEMINI_BASE_URL, 'http://127.0.0.1:18080')

  const aiderText = readFileSync(aider, 'utf8')
  assert.match(aiderText, /auto-commits: true/)
  assert.match(aiderText, /openai-api-base: http:\/\/127\.0\.0\.1:18080/)
  assert.match(aiderText, /model: openai\/demo\/one/)

  const continueText = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(continueText, /name: demo\/two/)
  assert.match(continueText, /apiBase: http:\/\/127\.0\.0\.1:18080\/v1/)

  const kimi = readFileSync(AGENT_CONFIG_TARGETS.kimi.toml, 'utf8')
  assert.match(kimi, /\[providers\.orca-router\]/)
  assert.match(kimi, /base_url = "http:\/\/127\.0\.0\.1:18080\/v1"/)
  assert.match(kimi, /\[models\."demo\/two"\]/)

  const kilo = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.kilo.json, 'utf8'))
  assert.equal(kilo['openai-compatible'].baseUrl, 'http://127.0.0.1:18080/v1')
  assert.equal(kilo['openai-compatible'].model, 'demo/one')
  const cline = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.cline.state, 'utf8'))
  assert.equal(cline.openAiBaseUrl, 'http://127.0.0.1:18080')

  const crush = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.crush.json, 'utf8'))
  assert.deepEqual(crush.providers['orca-router'].models.map((m) => m.id), ['demo/one', 'demo/two'])
  const droid = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.droid.json, 'utf8'))
  assert.equal(droid.customModels.length, 2)
  const openclaw = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.openclaw.json, 'utf8'))
  assert.equal(openclaw.models.providers['orca-router'].models.length, 2)
  assert.equal(openclaw.agents.defaults.model.primary, 'orca-router/demo/one')
  const omp = readFileSync(AGENT_CONFIG_TARGETS.ompModels.yaml, 'utf8')
  assert.match(omp, /type: openai-models-list/)
  const hermes = readFileSync(AGENT_CONFIG_TARGETS.hermes.yaml, 'utf8')
  assert.match(hermes, /name: orca-router/)
  assert.match(hermes, /"demo\/two": \{\}/)
  const jcode = readFileSync(AGENT_CONFIG_TARGETS.jcode.toml, 'utf8')
  assert.match(jcode, /\[providers\.orca-router\]/)

  // CodeBuddy's CustomModelsJSON feature reads a full models.json.
  const codebuddyModels = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.codebuddy.models, 'utf8'))
  assert.deepEqual(codebuddyModels.availableModels, ['demo/one', 'demo/two'])
  assert.equal(codebuddyModels.models[0].url, 'http://127.0.0.1:18080/v1')
  // Qwen Code's /model picker reads modelProviders.
  const qwen = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS['qwen-code'].settings, 'utf8'))
  assert.deepEqual(qwen.modelProviders.openai.map((model) => model.id), ['demo/one', 'demo/two'])
  assert.equal(qwen.security.auth.selectedType, 'openai')
  assert.equal(qwen.model.name, 'demo/one')
  // Kilo's OpenCode-style provider block carries the full model list.
  const kiloGenerated = JSON.parse(readFileSync(KILO_CONFIG_FILE, 'utf8'))
  assert.deepEqual(Object.keys(kiloGenerated.provider['orca-router'].models), ['demo/one', 'demo/two'])
  const kiloUser = JSON.parse(readFileSync(AGENT_CONFIG_TARGETS.kiloConfig.json, 'utf8'))
  assert.ok(kiloUser.provider['orca-router'])

  restoreAgentConfigs()
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER_SETTING=keep\n')
  assert.deepEqual(JSON.parse(readFileSync(geminiSettings, 'utf8')), { mcp: { servers: {} } })
  assert.equal(readFileSync(aider, 'utf8'), 'auto-commits: true\n')
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.continue.yaml), false)
})

test('a changed model list refreshes the published config in place', () => {
  const aider = AGENT_CONFIG_TARGETS.aider.yaml
  installedDirs()
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/old'], agents: ['aider'] })
  assert.match(readFileSync(aider, 'utf8'), /model: openai\/demo\/old/)
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/new'], agents: ['aider'] })
  const text = readFileSync(aider, 'utf8')
  assert.doesNotMatch(text, /demo\/old/)
  assert.match(text, /model: openai\/demo\/new/)
  restoreAgentConfigs()
})

test('the Claude global write merges router env into ~/.claude/settings.json and restores it', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  const original = {
    hooks: { SessionStart: [{ hooks: [] }] },
    model: syntheticModelId('demo/one'),
    env: { KEEP_ME: '1' }
  }
  writeFileSync(settingsPath, JSON.stringify(original, null, 2))
  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one', 'demo/two'],
    agents: ['claude'],
    claudeEnv: {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080',
      ANTHROPIC_AUTH_TOKEN: 'orca-router',
      ANTHROPIC_MODEL: 'demo/one'
    }
  })
  assert.deepEqual(written, ['claude'])
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.deepEqual(settings.hooks, original.hooks, 'unrelated Claude settings are kept')
  assert.equal(settings.env.KEEP_ME, '1', 'existing env entries are kept')
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18080')
  assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, 'orca-router')
  assert.equal(settings.env.ANTHROPIC_MODEL, 'demo/one')
  assert.equal(settings.apiKeyHelper, '')
  // The gateway's synthetic id is not a model the gateway lists: keep the
  // user's choice as the real selector instead.
  assert.equal(settings.model, 'demo/one')
  restoreAgentConfigs()
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), original)
})

test('a stale gateway model id is dropped from Claude settings', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({ model: syntheticModelId('demo/gone') }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one'],
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_MODEL: 'demo/one' }
  })
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal('model' in settings, false)
  assert.equal(settings.env.ANTHROPIC_MODEL, 'demo/one')
  restoreAgentConfigs()
})

test('switching Claude off keeps edits made to settings.json after the router wrote it', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', env: { KEEP_ME: '1' } }, null, 2))
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one'],
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_MODEL: 'demo/one' }
  })
  // Claude Code edits its own file while the router is on.
  const edited = JSON.parse(readFileSync(settingsPath, 'utf8'))
  edited.theme = 'light'
  edited.hooks = { SessionStart: [] }
  edited.env.USER_KEY = 'x'
  writeFileSync(settingsPath, JSON.stringify(edited, null, 2))
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 'orca-router', modelIds: ['demo/one'], agents: [] })
  const after = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal(after.theme, 'light', 'a later theme edit is kept')
  assert.deepEqual(after.hooks, { SessionStart: [] }, 'a later hooks edit is kept')
  assert.equal(after.env.USER_KEY, 'x', 'a later env edit is kept')
  assert.equal(after.env.KEEP_ME, '1')
  assert.equal('ANTHROPIC_BASE_URL' in after.env, false, 'our env keys are removed')
  assert.equal('ANTHROPIC_MODEL' in after.env, false)
  assert.equal('apiKeyHelper' in after, false)
})

test('a later Claude sync drops env keys it no longer sets', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  writeFileSync(settingsPath, JSON.stringify({}, null, 2))
  const sync = (claudeEnv) => writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one', 'demo/two'],
    agents: ['claude'],
    claudeEnv
  })
  sync({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_MODEL: 'demo/one' })
  sync({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080', ANTHROPIC_MODEL: 'demo/two' })
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).env.ANTHROPIC_MODEL, 'demo/two')
  sync({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080' })
  const after = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.equal('ANTHROPIC_MODEL' in after.env, false, 'a dropped env key is reverted')
  assert.equal(after.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18080')
  restoreAgentConfigs()
})

test('a Claude settings file created by the router is removed again when empty', () => {
  mkdirSync(join(sandbox, '.claude'), { recursive: true })
  const settingsPath = AGENT_CONFIG_TARGETS.claude.settings
  rmSync(settingsPath, { force: true })
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 'orca-router',
    modelIds: ['demo/one'],
    agents: ['claude'],
    claudeEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:18080' }
  })
  assert.equal(existsSync(settingsPath), true)
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 'orca-router', modelIds: ['demo/one'], agents: [] })
  assert.equal(existsSync(settingsPath), false, 'nothing of ours is left behind')
})

test('only an enabled, installed agent gets a config file', () => {
  mkdirSync(join(sandbox, '.continue'), { recursive: true })
  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.deepEqual(written, ['continue'])
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.kimi.toml), false)
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.cline.secrets), false)
  restoreAgentConfigs()
})

test('an enabled agent whose config folder is absent is left alone', () => {
  rmSync(join(sandbox, '.gemini'), { recursive: true, force: true })
  const written = writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['gemini']
  })
  assert.deepEqual(written, [])
  assert.equal(existsSync(AGENT_CONFIG_TARGETS.gemini.env), false)
})

test('switching one agent off restores only that agent', () => {
  installedDirs()
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  writeFileSync(geminiEnv, 'USER_SETTING=keep\n')
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['gemini', 'continue']
  })
  assert.match(readFileSync(geminiEnv, 'utf8'), /GEMINI_API_KEY/)
  const continueText = readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8')
  assert.match(continueText, /orca-router|demo\/one/)

  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER_SETTING=keep\n')
  assert.match(readFileSync(AGENT_CONFIG_TARGETS.continue.yaml, 'utf8'), /demo\/one/)
  restoreAgentConfigs()
})

test('a file deleted while routed is not lost when the agent is switched off', () => {
  installedDirs()
  const aider = AGENT_CONFIG_TARGETS.aider.yaml
  writeFileSync(aider, 'ORIGINAL=1\n')
  const call = (agents) => writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents })
  call(['aider'])
  rmSync(aider)
  call(['aider'])
  call([])
  assert.equal(readFileSync(aider, 'utf8'), 'ORIGINAL=1\n')
  // A second ordinary sync must not delete the restored original.
  call([])
  assert.equal(existsSync(aider), true)
  assert.equal(readFileSync(aider, 'utf8'), 'ORIGINAL=1\n')
  restoreAgentConfigs()
})

test('disabling a created config removes it after a model-list change', () => {
  mkdirSync(join(sandbox, '.continue'), { recursive: true })
  const file = AGENT_CONFIG_TARGETS.continue.yaml
  rmSync(file, { force: true })
  const call = (modelIds, agents) => writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds, agents })
  call(['demo/one'], ['continue'])
  assert.equal(existsSync(file), true)
  call(['demo/two'], ['continue'])
  call(['demo/two'], [])
  assert.equal(existsSync(file), false)
})

test('a created config rewritten by its agent is preserved on disable', () => {
  mkdirSync(join(sandbox, '.cline'), { recursive: true })
  const state = AGENT_CONFIG_TARGETS.cline.state
  rmSync(state, { force: true })
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: ['cline'] })
  writeFileSync(state, JSON.stringify({ userSetting: 'keep', actModeApiProvider: 'openai' }))
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(existsSync(state), true)
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), { userSetting: 'keep', actModeApiProvider: 'openai' })
})

test('restore never recreates the config folder of an uninstalled agent', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, Buffer.from(geminiEnv, 'utf8').toString('hex')), 'ORIGINAL=1\n')
  rmSync(join(sandbox, '.gemini'), { recursive: true, force: true })
  restoreAgentConfigs()
  assert.equal(existsSync(geminiEnv), false)
})

test('backups are private to the user', () => {
  installedDirs()
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.equal(statSync(AGENT_CONFIG_BACKUP_DIR).mode & 0o777, 0o700)
  for (const name of readdirSync(AGENT_CONFIG_BACKUP_DIR)) {
    if (/^[0-9a-f]+$/i.test(name)) {
      assert.equal(statSync(join(AGENT_CONFIG_BACKUP_DIR, name)).mode & 0o777, 0o600)
    }
  }
  restoreAgentConfigs()
})

test('a stray file in the backup folder is ignored', () => {
  const previousCwd = process.cwd()
  const cwd = join(sandbox, 'cwd')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, '.DS_Store'), 'junk')
  try {
    process.chdir(cwd)
    assert.doesNotThrow(() => restoreAgentConfigs())
    assert.deepEqual(readdirSync(cwd), [])
  } finally {
    process.chdir(previousCwd)
  }
})

test('inactive agents do not rewrite untouched files or replace symlinks', () => {
  const kimi = AGENT_CONFIG_TARGETS.kimi.toml
  mkdirSync(join(sandbox, '.kimi'), { recursive: true })
  writeFileSync(kimi, 'USER=one\n', { mode: 0o600 })
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(readFileSync(kimi, 'utf8'), 'USER=one\n')
  assert.equal(statSync(kimi).mode & 0o777, 0o600)

  const target = join(sandbox, 'real-hermes.env')
  writeFileSync(target, 'USER=one\n# BEGIN LLM Router for Orca agent provider\nOLD=1\n# END LLM Router for Orca agent provider\n', { mode: 0o600 })
  mkdirSync(join(sandbox, '.hermes'), { recursive: true })
  const link = AGENT_CONFIG_TARGETS.hermes.env
  symlinkSync(target, link)
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(lstatSync(link).isSymbolicLink(), true)
  assert.doesNotMatch(readFileSync(target, 'utf8'), /LLM Router for Orca/)
  assert.equal(statSync(target).mode & 0o777, 0o600)
})

test('legacy temp backups are migrated and restore the original file', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  mkdirSync(join(sandbox, '.gemini'), { recursive: true })
  writeFileSync(geminiEnv, 'USER=keep\n# BEGIN Orca LLM Router agent provider\nGEMINI_API_KEY="old"\n# END Orca LLM Router agent provider\n')
  const legacyDir = join(process.env.TMPDIR, 'orca-llm-router', 'agent-config-backups')
  mkdirSync(legacyDir, { recursive: true })
  writeFileSync(join(legacyDir, Buffer.from(geminiEnv, 'utf8').toString('hex')), 'USER=keep\n')
  restoreAgentConfigs()
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER=keep\n')
  assert.equal(existsSync(legacyDir), false, 'legacy backups are imported once')
  writeFileSync(geminiEnv, 'USER=edited\n')
  writeAgentConfigs(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'], agents: [] })
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'USER=edited\n')
})

test('a legacy manifest entry with a backup restores the original', () => {
  const geminiEnv = AGENT_CONFIG_TARGETS.gemini.env
  mkdirSync(join(sandbox, '.gemini'), { recursive: true })
  mkdirSync(AGENT_CONFIG_BACKUP_DIR, { recursive: true })
  writeFileSync(geminiEnv, 'MANAGED=1\n')
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, Buffer.from(geminiEnv, 'utf8').toString('hex')), 'ORIGINAL=1\n')
  writeFileSync(join(AGENT_CONFIG_BACKUP_DIR, 'created.json'), JSON.stringify([geminiEnv]))
  restoreAgentConfigs()
  assert.equal(readFileSync(geminiEnv, 'utf8'), 'ORIGINAL=1\n')
})

test('backups live outside the OS temp folder', () => {
  installedDirs()
  writeAgentConfigs(null, {
    base: 'http://127.0.0.1:18080',
    token: 't',
    modelIds: ['demo/one'],
    agents: ['continue']
  })
  assert.equal(AGENT_CONFIG_BACKUP_DIR.startsWith(process.env.TMPDIR), false)
  assert.equal(existsSync(AGENT_CONFIG_BACKUP_DIR), true)
  restoreAgentConfigs()
})

test('launch helpers generate Pi and Kilo files without a global opt-in', () => {
  rmSync(join(sandbox, '.pi'), { recursive: true, force: true })
  writePiLaunchConfig(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'] })
  writeKiloLaunchConfig(null, { base: 'http://127.0.0.1:18080', token: 't', modelIds: ['demo/one'] })
  assert.ok(existsSync(join(PI_AGENT_DIR, 'models.json')))
  assert.ok(existsSync(KILO_CONFIG_FILE))
  assert.equal(existsSync(join(sandbox, '.pi')), false)
  restoreAgentConfigs()
})
