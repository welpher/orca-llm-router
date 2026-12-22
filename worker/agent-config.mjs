// Native, dependency-free injection of the router provider into agents that
// build their model picker from their own config file. Mirrors what CCR and
// OmniRoute do with per-agent setup commands. Only URLs, model ids and the local
// gateway token are written — never a provider secret. Every write is atomic and
// backed up so disabling the agent restores the user's original file.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { decodeSyntheticModelId } from './agent-catalog.mjs'

const home = (...parts) => join(process.env.HOME || homedir(), ...parts)
const xdgConfig = (name, ...parts) => join(process.env.XDG_CONFIG_HOME || home('.config'), name, ...parts)
const stateHome = process.env.XDG_STATE_HOME || (process.platform === 'win32' ? home('AppData', 'Local') : home('.local', 'state'))

// The plugin name in the managed block; the legacy spelling is still recognised
// so an upgrade can remove blocks written by older versions.
const BEGIN = '# BEGIN LLM Router for Orca agent provider'
const END = '# END LLM Router for Orca agent provider'
const LEGACY_BEGIN = '# BEGIN Orca LLM Router agent provider'
const LEGACY_END = '# END Orca LLM Router agent provider'
const BACKUP_DIR = join(stateHome, 'orca-llm-router', 'agent-config-backups')
const LEGACY_BACKUP_DIR = join(tmpdir(), 'orca-llm-router', 'agent-config-backups')
export const AGENT_CONFIG_BACKUP_DIR = BACKUP_DIR

export const AGENT_CONFIG_TARGETS = {
  claude: { settings: home('.claude', 'settings.json') },
  codebuddy: {
    settings: home('.codebuddy', 'settings.json'),
    models: home('.codebuddy', 'models.json')
  },
  gemini: { env: home('.gemini', '.env'), settings: home('.gemini', 'settings.json') },
  'qwen-code': { env: home('.qwen', '.env'), settings: home('.qwen', 'settings.json') },
  aider: { yaml: home('.aider.conf.yml') },
  goose: { yaml: xdgConfig('goose', 'config.yaml') },
  continue: { yaml: home('.continue', 'config.yaml') },
  kimi: { toml: home('.kimi', 'config.toml') },
  jcode: { toml: home('.jcode', 'config.toml') },
  crush: { json: xdgConfig('crush', 'crush.json') },
  droid: { json: home('.factory', 'settings.json') },
  openclaw: { json: home('.openclaw', 'openclaw.json') },
  ompModels: { yaml: home('.omp', 'agent', 'models.yml') },
  ompConfig: { yaml: home('.omp', 'agent', 'config.yml') },
  hermes: { yaml: home('.hermes', 'config.yaml'), env: home('.hermes', '.env') },
  kilo: { json: home('.local', 'share', 'kilo', 'auth.json') },
  kiloConfig: { json: xdgConfig('kilo', 'kilo.jsonc') },
  cline: { state: home('.cline', 'data', 'globalState.json'), secrets: home('.cline', 'data', 'secrets.json') }
}

// Pi reads its provider/model catalog from a "coding agent dir". CCR uses the
// same trick: write models.json there and point PI_CODING_AGENT_DIR at it at
// launch, so every router model appears in `pi --list-models` and /model picker.
export const PI_AGENT_DIR = join(tmpdir(), 'orca-llm-router', 'pi-agent')
export const PI_SESSION_DIR = join(PI_AGENT_DIR, 'sessions')

// Kilo is an OpenCode fork and honours KILO_CONFIG like OpenCode honours
// OPENCODE_CONFIG, so the full provider list can live in a generated file
// instead of the user's ~/.config/kilo/kilo.jsonc.
export const KILO_CONFIG_FILE = join(tmpdir(), 'orca-llm-router', 'kilo.json')

// One entry per agent the panel can switch on. `installed` decides whether the
// agent already has its own config home; the router never creates a folder for
// an agent that is not installed. `paths` is what a disable restores.
const AGENT_GROUPS = {
  // ~/.claude/settings.json is also written by Claude Code itself (model
  // choice, hooks, permissions), so it is restored key by key by
  // restoreClaudeGlobalEnv() instead of from a whole-file backup.
  claude: { installed: () => existsSync(home('.claude')), paths: [] },
  codebuddy: { installed: () => existsSync(home('.codebuddy')), paths: [AGENT_CONFIG_TARGETS.codebuddy.settings, AGENT_CONFIG_TARGETS.codebuddy.models] },
  gemini: { installed: () => existsSync(home('.gemini')), paths: [AGENT_CONFIG_TARGETS.gemini.env, AGENT_CONFIG_TARGETS.gemini.settings] },
  'qwen-code': { installed: () => existsSync(home('.qwen')), paths: [AGENT_CONFIG_TARGETS['qwen-code'].env, AGENT_CONFIG_TARGETS['qwen-code'].settings] },
  aider: { installed: () => existsSync(AGENT_CONFIG_TARGETS.aider.yaml) || existsSync(home('.aider')), paths: [AGENT_CONFIG_TARGETS.aider.yaml] },
  goose: { installed: () => existsSync(xdgConfig('goose')), paths: [AGENT_CONFIG_TARGETS.goose.yaml] },
  continue: { installed: () => existsSync(home('.continue')), paths: [AGENT_CONFIG_TARGETS.continue.yaml] },
  kimi: { installed: () => existsSync(home('.kimi')), paths: [AGENT_CONFIG_TARGETS.kimi.toml] },
  jcode: { installed: () => existsSync(home('.jcode')), paths: [AGENT_CONFIG_TARGETS.jcode.toml] },
  crush: { installed: () => existsSync(xdgConfig('crush')), paths: [AGENT_CONFIG_TARGETS.crush.json] },
  droid: { installed: () => existsSync(home('.factory')), paths: [AGENT_CONFIG_TARGETS.droid.json] },
  openclaw: { installed: () => existsSync(home('.openclaw')), paths: [AGENT_CONFIG_TARGETS.openclaw.json] },
  omp: { installed: () => existsSync(home('.omp')), paths: [AGENT_CONFIG_TARGETS.ompModels.yaml, AGENT_CONFIG_TARGETS.ompConfig.yaml] },
  hermes: { installed: () => existsSync(home('.hermes')), paths: [AGENT_CONFIG_TARGETS.hermes.yaml, AGENT_CONFIG_TARGETS.hermes.env] },
  kilo: { installed: () => existsSync(home('.local', 'share', 'kilo')) || existsSync(xdgConfig('kilo')), paths: [AGENT_CONFIG_TARGETS.kilo.json, AGENT_CONFIG_TARGETS.kiloConfig.json] },
  cline: { installed: () => existsSync(home('.cline')), paths: [AGENT_CONFIG_TARGETS.cline.state, AGENT_CONFIG_TARGETS.cline.secrets] }
}
export const AGENT_CONFIG_AGENT_IDS = Object.keys(AGENT_GROUPS)

// Some agents leave a directory where we expect a config file (or a symlink to
// one). Never try to read/write through it — skip that agent instead of
// aborting the whole publish.
function isFile(path) {
  try { return existsSync(path) && statSync(path).isFile() } catch { return false }
}

function atomicWrite(path, text) {
  // Follow an existing symlink so a config file that is linked into place stays
  // a link, and keep the file's mode instead of widening it to the default.
  let target = path
  try {
    if (lstatSync(path).isSymbolicLink()) target = realpathSync(path)
  } catch { /* a new file or a broken link */ }
  let mode = 0o600
  try { mode = statSync(target).mode & 0o777 } catch { /* new file */ }
  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, text, { mode })
  try { chmodSync(temporary, mode) } catch { /* best effort */ }
  renameSync(temporary, target)
  updateCreatedHash(path, text)
}

const MANIFEST = join(BACKUP_DIR, 'created.json')

function backupPath(path) {
  return join(BACKUP_DIR, Buffer.from(path, 'utf8').toString('hex'))
}

const hashText = (text) => createHash('sha256').update(String(text)).digest('hex')

function hashFile(path) {
  try { return hashText(readFileSync(path, 'utf8')) } catch { return null }
}

function readManifest() {
  try {
    const raw = JSON.parse(readFileSync(MANIFEST, 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.map((item) => {
      if (typeof item === 'string') return { path: item, hash: null }
      if (item && typeof item.path === 'string') {
        return { path: item.path, hash: typeof item.hash === 'string' ? item.hash : null }
      }
      return null
    }).filter(Boolean)
  } catch {
    return []
  }
}

function createdEntry(entries, path) {
  return entries.find((entry) => entry.path === path) ?? null
}

function ensureBackupDir() {
  mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 })
  try { chmodSync(BACKUP_DIR, 0o700) } catch { /* best effort on platforms without chmod */ }
  for (const name of readdirSafe(BACKUP_DIR)) {
    if (!/^[0-9a-f]+$/i.test(name)) continue
    try { chmodSync(join(BACKUP_DIR, name), 0o600) } catch { /* best effort */ }
  }
}

function writeManifest(paths) {
  ensureBackupDir()
  writeFileSync(MANIFEST, JSON.stringify(paths), { mode: 0o600 })
  try { chmodSync(MANIFEST, 0o600) } catch { /* best effort */ }
}

function remember(path) {
  ensureBackupDir()
  const backup = backupPath(path)
  const created = readManifest()
  const hasBackup = existsSync(backup)
  // A file we created has no user content to restore. Backing it up would make
  // the next disable restore our own managed block instead of removing it.
  if (!hasBackup && existsSync(path) && !createdEntry(created, path)) {
    writeFileSync(backup, readFileSync(path), { mode: 0o600 })
  }
  // Only a file we created goes into the manifest. A file deleted after we
  // edited it still has a backup; recording it as created would later delete
  // the user's restored copy.
  if (!existsSync(path) && !hasBackup) markCreated(path)
}

function markCreated(path) {
  const created = readManifest()
  if (!createdEntry(created, path)) writeManifest([...created, { path, hash: null }])
}

function updateCreatedHash(path, text) {
  const created = readManifest()
  const entry = createdEntry(created, path)
  if (!entry) return
  entry.hash = hashText(text)
  writeManifest(created)
}

// Copy backups written by older versions out of the OS temp folder. The old
// path is left in place; it is harmless and may still be used by a nearby
// downgrade.
function migrateLegacyBackups() {
  if (!existsSync(LEGACY_BACKUP_DIR)) return
  ensureBackupDir()
  for (const name of readdirSafe(LEGACY_BACKUP_DIR)) {
    if (name !== 'created.json' && !/^[0-9a-f]+$/i.test(name)) continue
    const target = join(BACKUP_DIR, name)
    const source = join(LEGACY_BACKUP_DIR, name)
    try {
      if (!existsSync(target)) {
        copyFileSync(join(LEGACY_BACKUP_DIR, name), target)
        chmodSync(target, 0o600)
      }
      rmSync(source, { force: true })
    } catch {
      /* leave this one for a later attempt */
    }
  }
  // Import once. Leaving the tmp copies in place makes every later save reapply
  // pre-upgrade content over edits the user made after the upgrade.
  try { rmdirSync(LEGACY_BACKUP_DIR) } catch { /* non-empty or already gone */ }
}

function stripManagedFile(path) {
  if (!isFile(path)) return
  try {
    const original = readFileSync(path, 'utf8')
    const hasMarker = original.split('\n').some((line) => {
      const text = line.trim()
      return text === BEGIN || text === LEGACY_BEGIN
    })
    if (!hasMarker) return
    const next = stripManaged(original)
    if (next !== original) atomicWrite(path, next ? `${next}\n` : '')
  } catch { /* a config we cannot read is not ours to rewrite */ }
}

// Restore the files of one agent after it is switched off. Files we created are
// removed; files we edited are put back from the persistent backup. A path we
// never touched is left alone, except that a stale managed block is stripped.
function removeFileOnly(path) {
  try {
    const info = lstatSync(path)
    if (info.isFile() || info.isSymbolicLink()) rmSync(path, { force: true })
  } catch { /* already gone or a directory we do not own */ }
}

function restorePaths(paths) {
  if (!paths?.length) return
  const created = readManifest()
  let next = created
  for (const path of paths) {
    const backup = backupPath(path)
    const hadBackup = existsSync(backup)
    const entry = createdEntry(created, path)
    if (entry) {
      // Only delete a file that still has exactly the content we last wrote.
      // An agent that rewrote its own config keeps its data.
      if (entry.hash && entry.hash === hashFile(path)) removeFileOnly(path)
      else if (!entry.hash && hadBackup && isFile(path)) atomicWrite(path, readFileSync(backup, 'utf8'))
      else stripManagedFile(path)
      if (hadBackup) rmSync(backup, { force: true })
      next = next.filter((item) => item.path !== path)
    } else if (hadBackup) {
      if (isFile(path)) atomicWrite(path, readFileSync(backup, 'utf8'))
      rmSync(backup, { force: true })
    } else {
      stripManagedFile(path)
    }
  }
  if (next.length !== created.length) writeManifest(next)
}

function stripManaged(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let inside = false
  for (const line of lines) {
    if (line.trim() === BEGIN || line.trim() === LEGACY_BEGIN) { inside = true; continue }
    if (line.trim() === END || line.trim() === LEGACY_END) { inside = false; continue }
    if (!inside) out.push(line)
  }
  return out.join('\n').replace(/\n+$/, '')
}

function managed(lines) {
  return ['', BEGIN, ...lines, END, ''].join('\n')
}

function applyEnvFile(path, assignments) {
  if (existsSync(path) && !isFile(path)) return
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  const next = `${stripManaged(original)}${managed(assignments.map(([key, value]) => `${key}=${JSON.stringify(String(value))}`))}\n`
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function applyYaml(path, lines) {
  if (existsSync(path) && !isFile(path)) return
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  const next = `${stripManaged(original)}${managed(lines)}\n`
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function applyJsonEnv(path, assignments) {
  if (existsSync(path) && !isFile(path)) return
  let existing = {}
  if (isFile(path)) {
    try { existing = JSON.parse(readFileSync(path, 'utf8')) } catch { return }
  }
  const env = { ...(existing.env && typeof existing.env === 'object' ? existing.env : {}) }
  for (const [key, value] of assignments) env[key] = String(value)
  const next = `${JSON.stringify({ ...existing, env }, null, 2)}\n`
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function applyJson(path, change) {
  if (existsSync(path) && !isFile(path)) return
  let existing = {}
  if (isFile(path)) {
    try { existing = JSON.parse(readFileSync(path, 'utf8')) } catch { return }
  }
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  const next = `${JSON.stringify(change(existing), null, 2)}\n`
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function tomlString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// --- Claude Code global settings -------------------------------------------
// ~/.claude/settings.json is shared with Claude Code itself (model choice,
// hooks, permissions, theme), so it cannot use the whole-file backup the other
// agents use: switching the router off must undo only the values this writer
// changed and leave later edits alone. A small state record remembers the
// values we applied and the values they replaced.
const CLAUDE_STATE_FILE = join(BACKUP_DIR, 'claude-settings-state.json')

function readClaudeState(path) {
  try {
    const state = JSON.parse(readFileSync(CLAUDE_STATE_FILE, 'utf8'))
    return state && state.path === path ? state : null
  } catch {
    return null
  }
}

function writeClaudeState(state) {
  ensureBackupDir()
  try {
    writeFileSync(CLAUDE_STATE_FILE, JSON.stringify(state), { mode: 0o600 })
  } catch { /* best effort */ }
}

/** Merge the launch env into ~/.claude/settings.json. False when the file is not readable JSON. */
function writeClaudeGlobalEnv(path, claudeEnv, modelIds = []) {
  if (existsSync(path) && !isFile(path)) return false
  const original = isFile(path) ? readFileSync(path, 'utf8') : null
  let existing = {}
  if (original !== null) {
    try { existing = JSON.parse(original) } catch { return false }
  }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false
  const state = readClaudeState(path) ?? {
    path,
    created: original === null,
    prior: {
      env: {},
      hadEnv: Boolean(existing.env && typeof existing.env === 'object'),
      apiKeyHelper: 'apiKeyHelper' in existing ? existing.apiKeyHelper : null
    },
    applied: { env: {} }
  }
  const prior = state.prior
  const previous = state.applied ?? { env: {} }
  const env = existing.env && typeof existing.env === 'object' ? { ...existing.env } : {}
  // Undo keys an earlier sync wrote that this sync no longer sets.
  for (const [key, value] of Object.entries(previous.env ?? {})) {
    if (key in claudeEnv || env[key] !== value) continue
    const before = prior.env?.[key]
    if (before === null || before === undefined) delete env[key]
    else env[key] = before
  }
  for (const [key, value] of Object.entries(claudeEnv)) {
    if (!(key in (prior.env ?? {}))) {
      prior.env = prior.env ?? {}
      prior.env[key] = key in env ? env[key] : null
    }
    env[key] = String(value)
  }
  const next = { ...existing, env }
  // Another router's helper must not outrank the token this plugin injects.
  next.apiKeyHelper = ''
  // A gateway model picked in Claude Code is a synthetic anthropic/claude-
  // orca-h<hex> id only the router understands: keep the choice as the real
  // selector, or drop it once the router no longer lists that model.
  let appliedModel = previous.model
  const decoded = decodeSyntheticModelId(existing.model)
  if (decoded !== existing.model) {
    if (!('model' in prior)) prior.model = 'model' in existing ? existing.model : null
    if (modelIds.includes(decoded)) next.model = decoded
    else delete next.model
    appliedModel = next.model === undefined ? null : next.model
  }
  const applied = { env: { ...claudeEnv }, apiKeyHelper: next.apiKeyHelper }
  if (appliedModel !== undefined) applied.model = appliedModel
  const text = `${JSON.stringify(next, null, 2)}\n`
  if (text !== original) atomicWrite(path, text)
  writeClaudeState({ path, created: state.created, prior, applied })
  return true
}

/** Undo the keys this writer changed; anything edited since is left alone. */
function restoreClaudeGlobalEnv(path) {
  const state = readClaudeState(path)
  if (!state) return false
  rmSync(CLAUDE_STATE_FILE, { force: true })
  if (!isFile(path)) return false
  let existing
  try { existing = JSON.parse(readFileSync(path, 'utf8')) } catch { return false }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false
  const applied = state.applied ?? {}
  const prior = state.prior ?? {}
  let touched = false
  if (existing.env && typeof existing.env === 'object') {
    const env = { ...existing.env }
    for (const [key, value] of Object.entries(applied.env ?? {})) {
      if (env[key] !== value) continue
      const before = prior.env?.[key]
      if (before === null || before === undefined) delete env[key]
      else env[key] = before
      touched = true
    }
    if (touched) {
      if (Object.keys(env).length === 0 && !prior.hadEnv) delete existing.env
      else existing.env = env
    }
  }
  if ('apiKeyHelper' in applied && existing.apiKeyHelper === applied.apiKeyHelper) {
    if (prior.apiKeyHelper === null || prior.apiKeyHelper === undefined) delete existing.apiKeyHelper
    else existing.apiKeyHelper = prior.apiKeyHelper
    touched = true
  }
  if ('model' in applied) {
    const unchanged = applied.model === null ? !('model' in existing) : existing.model === applied.model
    if (unchanged) {
      if (prior.model === null || prior.model === undefined) delete existing.model
      else existing.model = prior.model
      touched = true
    }
  }
  if (touched) {
    if (state.created && Object.keys(existing).length === 0) removeFileOnly(path)
    else atomicWrite(path, `${JSON.stringify(existing, null, 2)}\n`)
  }
  return touched
}

/**
 * Publish the gateway to agents that read their provider from a config file.
 * `modelIds` are real router ids from /v1/models; the list is refreshed on every
 * config change so adding/removing models in the Providers tab propagates here.
 */
export function writeAgentConfigs(config, { base, token, modelIds = [], agents = [], claudeEnv = null } = {}) {
  migrateLegacyBackups()
  const root = String(base).replace(/\/+$/, '')
  const v1 = `${root}/v1`
  const first = modelIds[0] ?? ''
  const targets = AGENT_CONFIG_TARGETS
  const written = []
  const active = new Set(agents)
  const on = (id) => active.has(id) && (AGENT_GROUPS[id]?.installed?.() ?? false)
  // A switch-off restores that agent's files instead of leaving a managed block
  // behind. Agents that are not enabled or not installed are never written.
  for (const [id, group] of Object.entries(AGENT_GROUPS)) {
    if (!on(id)) restorePaths(group.paths)
  }
  // ~/.claude/settings.json is shared with Claude Code, so it is restored key
  // by key instead of from a whole-file backup.
  if (!on('claude')) restoreClaudeGlobalEnv(targets.claude.settings)
  // Pi and Kilo read their provider from a generated coding-agent dir at
  // launch. These live in the OS temp folder, never in the user's config, so
  // they are refreshed even when the agent's global toggle is off.
  writePiFiles({ v1, token, modelIds, first })
  writeKiloLaunchConfig(config, { base: root, token, modelIds })

  // Orca does not run the launch hook for restored sessions or for `claude`
  // spawned inside another agent's shell, and Claude Code reads its own
  // settings over the process env. Publishing the same env into
  // ~/.claude/settings.json keeps those sessions on the gateway.
  if (on('claude') && claudeEnv && Object.keys(claudeEnv).length) {
    if (writeClaudeGlobalEnv(targets.claude.settings, claudeEnv, modelIds)) written.push('claude')
  }

  if (on('codebuddy')) {
    // CodeBuddy is a Claude Code fork with its own env keys in settings.json.
    applyJsonEnv(targets.codebuddy.settings, [
      ['CODEBUDDY_BASE_URL', root],
      ['CODEBUDDY_API_KEY', token],
      ...(first ? [['CODEBUDDY_MODEL', first]] : [])
    ])
    // Its product config enables the CustomModelsJSON feature, so a models.json
    // adds every router model to the picker (url is the /v1 base, like CCR's
    // WorkBuddy writer).
    applyJson(targets.codebuddy.models, () => ({
      models: modelIds.map((id) => ({
        id,
        name: id,
        url: v1,
        apiKey: token,
        vendor: 'openai',
        supportsImages: true,
        maxInputTokens: 128000,
        tags: ['chat', 'custom']
      })),
      availableModels: modelIds
    }))
    written.push('codebuddy')
  }

  // Gemini CLI and Qwen Code read an OpenAI-compatible provider from their
  // .env plus a settings.json env block (OmniRoute's setup-gemini / setup-qwen).
  for (const agent of ['gemini', 'qwen-code']) {
    if (!on(agent)) continue
    const target = targets[agent]
    const assignments = agent === 'gemini'
      ? [
          ['GOOGLE_GEMINI_BASE_URL', root],
          ['GEMINI_DEFAULT_AUTH_TYPE', 'openai'],
          ['GEMINI_API_KEY', token],
          ...(first ? [['GEMINI_MODEL', first]] : [])
        ]
      : [
          ['OPENAI_BASE_URL', v1],
          ['OPENAI_API_KEY', token],
          ...(first ? [['OPENAI_MODEL', first]] : [])
        ]
    applyEnvFile(target.env, assignments)
    applyJsonEnv(target.settings, assignments)
    written.push(agent)
  }

  // Qwen Code's `modelProviders` setting is what its /model picker reads, so
  // publish the whole router catalog there. Keep any provider entries the user
  // already pointed somewhere else; only replace ones aimed at our gateway.
  if (on('qwen-code')) applyJson(targets['qwen-code'].settings, (existing) => {
    const providers = { ...(existing.modelProviders ?? {}) }
    const prior = Array.isArray(providers.openai) ? providers.openai : []
    const kept = prior.filter((model) => model?.baseUrl !== v1)
    const security = { ...(existing.security ?? {}) }
    return {
      ...existing,
      modelProviders: {
        ...providers,
        openai: [
          ...modelIds.map((id) => ({ id, name: id, baseUrl: v1, envKey: 'OPENAI_API_KEY' })),
          ...kept
        ]
      },
      security: { ...security, auth: { ...(security.auth ?? {}), selectedType: 'openai' } },
      ...(first ? {
        model: {
          ...(existing.model && typeof existing.model === 'object' ? existing.model : {}),
          name: first
        }
      } : {})
    }
  })

  // Aider (LiteLLM) and Goose take a ROOT url — they append /v1 themselves.
  if (on('aider')) {
    applyYaml(targets.aider.yaml, [
      `openai-api-base: ${root}`,
      `openai-api-key: ${token}`,
      ...(first ? [`model: openai/${first}`] : [])
    ])
    written.push('aider')
  }
  if (on('goose')) {
    applyYaml(targets.goose.yaml, [
      `OPENAI_HOST: ${root}`,
      `OPENAI_API_KEY: ${token}`,
      ...(first ? ['GOOSE_DEFAULT_MODEL: openai/' + first] : [])
    ])
    written.push('goose')
  }

  // Continue has a real model list, so its picker can show the whole catalog.
  const models = modelIds.map((id) => [
    `  - name: ${id}`,
    '    provider: openai',
    `    model: ${id}`,
    `    apiBase: ${v1}`,
    `    apiKey: ${token}`
  ].join('\n')).join('\n')
  if (on('continue')) {
    applyYaml(targets.continue.yaml, [
      'models:',
      ...(models ? [models] : ['  []'])
    ])
    written.push('continue')
  }

  // Kimi keeps a full model map in config.toml (schema verified from kimi_cli).
  const kimiLines = [
    '[providers.orca-router]',
    'type = "openai_responses"',
    `base_url = ${tomlString(v1)}`,
    `api_key = ${tomlString(token)}`,
    ...modelIds.flatMap((id) => [
      '',
      `[models.${tomlString(id)}]`,
      'provider = "orca-router"',
      `model = ${tomlString(id)}`,
      'max_context_size = 128000',
      `display_name = ${tomlString(id)}`
    ])
  ]
  if (on('kimi')) {
    applyYaml(targets.kimi.toml, kimiLines)
    written.push('kimi')
  }

  // Kilo CLI and Cline CLI keep an OpenAI-compatible provider in JSON configs.
  if (on('kilo')) {
    applyJson(targets.kilo.json, (existing) => ({
      ...existing,
      'openai-compatible': {
        ...(existing['openai-compatible'] ?? {}),
        apiKey: token,
        baseUrl: v1,
        ...(first ? { model: first } : {})
      }
    }))
    // Kilo's config schema has a real provider block with a model map (the same
    // shape OpenCode uses).
    const kiloProvider = {
      npm: '@ai-sdk/openai-compatible',
      package: '@ai-sdk/openai-compatible',
      name: 'LLM Router for Orca',
      options: { baseURL: v1, apiKey: token },
      models: Object.fromEntries(modelIds.map((id) => [id, { name: id }]))
    }
    applyJson(targets.kiloConfig.json, (existing) => ({
      ...existing,
      provider: { ...(existing.provider ?? {}), 'orca-router': kiloProvider }
    }))
    written.push('kilo')
  }
  if (on('cline')) {
    applyJson(targets.cline.state, (existing) => ({
      ...existing,
      actModeApiProvider: 'openai',
      planModeApiProvider: 'openai',
      openAiBaseUrl: root,
      ...(first ? { openAiModelId: first, planModeOpenAiModelId: first } : {})
    }))
    applyJson(targets.cline.secrets, (existing) => ({ ...existing, openAiApiKey: token }))
    written.push('cline')
  }

  // The rest are OmniRoute's config-writer agents, adapted to our provider id.
  // Crush enumerates every advertised model from /v1/models.
  if (on('crush')) {
    applyJson(targets.crush.json, (existing) => ({
      ...existing,
      providers: {
        ...(existing.providers ?? {}),
        'orca-router': {
          type: 'openai-compat',
          base_url: v1,
          api_key: '$LLM_ROUTER_API_KEY',
          models: modelIds.map((id) => ({ id, name: id }))
        }
      }
    }))
    written.push('crush')
  }
  // Droid CLI reads a customModels array and shows all of them in its picker.
  if (on('droid')) {
    applyJson(targets.droid.json, (existing) => ({
      ...existing,
      customModels: modelIds.map((id, index) => ({
        model: id,
        id: `custom:orca-router-${index}`,
        index,
        baseUrl: v1,
        apiKey: token,
        displayName: id,
        provider: 'openai'
      }))
    }))
    written.push('droid')
  }
  // OpenClaw's provider map carries the model list; pin the first as default.
  if (on('openclaw')) {
    applyJson(targets.openclaw.json, (existing) => {
      const next = {
        ...existing,
        models: {
          ...(existing.models ?? {}),
          providers: {
            ...(existing.models?.providers ?? {}),
            'orca-router': {
              baseUrl: v1,
              apiKey: token,
              api: 'openai-completions',
              models: modelIds.map((id) => ({ id, name: id.split('/').pop() || id }))
            }
          }
        }
      }
      if (first) {
        next.agents = {
          ...(existing.agents ?? {}),
          defaults: { ...(existing.agents?.defaults ?? {}), model: { primary: `orca-router/${first}` } }
        }
      }
      return next
    })
    written.push('openclaw')
  }
  // OMP discovers models itself with `openai-models-list`, so its picker always
  // reflects the gateway's current /v1/models.
  if (on('omp')) {
    applyYaml(targets.ompModels.yaml, [
      'providers:',
      '  orca-router:',
      `    baseUrl: ${v1}`,
      `    apiKey: ${token}`,
      '    api: openai-completions',
      '    authHeader: true',
      '    discovery:',
      '      type: openai-models-list',
      '      injectV1: false'
    ])
    if (first) {
      applyYaml(targets.ompConfig.yaml, [
        'modelRoles:',
        `  default: orca-router/${first}`
      ])
    }
    written.push('omp')
  }
  // Hermes reads custom_providers with a model map plus per-role pins.
  if (on('hermes')) {
    applyYaml(targets.hermes.yaml, [
      'custom_providers:',
      '  - name: orca-router',
      `    base_url: ${v1}`,
      '    key_env: LLM_ROUTER_API_KEY',
      '    models:',
      ...(modelIds.length ? modelIds.map((id) => `      ${JSON.stringify(id)}: {}`) : ['      {}']),
      ...(first ? [
        'model:',
        '  default: ' + first,
        '  provider: orca-router'
      ] : [])
    ])
    applyEnvFile(targets.hermes.env, [['LLM_ROUTER_API_KEY', token]])
    written.push('hermes')
  }
  // jcode keeps a single pinned provider profile in TOML.
  if (on('jcode')) {
    applyYaml(targets.jcode.toml, [
      '[providers.orca-router]',
      'type = "openai-compatible"',
      `base_url = ${tomlString(v1)}`,
      `api_key = ${tomlString(token)}`,
      ...(first ? [`default_model = ${tomlString(first)}`] : []),
      'requires_api_key = false'
    ])
    written.push('jcode')
  }

  return written
}

function writePiFiles({ v1, token, modelIds = [], first = '' }) {
  const piModels = { providers: { 'orca-router': {
    api: 'openai-responses',
    apiKey: token,
    authHeader: true,
    baseUrl: v1,
    models: modelIds.map((id) => ({ id, name: id }))
  } } }
  markCreated(join(PI_AGENT_DIR, 'models.json'))
  markCreated(join(PI_AGENT_DIR, 'settings.json'))
  markCreated(join(PI_AGENT_DIR, 'auth.json'))
  atomicWrite(join(PI_AGENT_DIR, 'models.json'), `${JSON.stringify(piModels, null, 2)}\n`)
  const originalSettings = home('.pi', 'agent', 'settings.json')
  let piSettings = {}
  if (existsSync(originalSettings)) {
    try { piSettings = JSON.parse(readFileSync(originalSettings, 'utf8')) } catch { /* ignore */ }
  }
  // Keep the user's look-and-feel prefs but not their package list: Pi would
  // otherwise re-download every package into our throwaway agent dir.
  const { packages: _packages, ...piPrefs } = piSettings
  atomicWrite(join(PI_AGENT_DIR, 'settings.json'), `${JSON.stringify({
    ...piPrefs,
    defaultProvider: 'orca-router',
    ...(first ? { defaultModel: `orca-router/${first}` } : {})
  }, null, 2)}\n`)
  atomicWrite(join(PI_AGENT_DIR, 'auth.json'), '{}\n')
  mkdirSync(PI_SESSION_DIR, { recursive: true })
}

/** Write the generated Pi agent dir used by an Orca-launched Pi. */
export function writePiLaunchConfig(config, { base, token, modelIds = [] } = {}) {
  const v1 = `${String(base).replace(/\/+$/, '')}/v1`
  writePiFiles({ v1, token, modelIds, first: modelIds[0] ?? '' })
  return PI_AGENT_DIR
}

/** Write the generated Kilo provider block used by an Orca-launched Kilo. */
export function writeKiloLaunchConfig(config, { base, token, modelIds = [] } = {}) {
  const v1 = `${String(base).replace(/\/+$/, '')}/v1`
  const provider = {
    npm: '@ai-sdk/openai-compatible',
    package: '@ai-sdk/openai-compatible',
    name: 'LLM Router for Orca',
    options: { baseURL: v1, apiKey: token },
    models: Object.fromEntries(modelIds.map((id) => [id, { name: id }]))
  }
  markCreated(KILO_CONFIG_FILE)
  atomicWrite(KILO_CONFIG_FILE, `${JSON.stringify({ provider: { 'orca-router': provider } }, null, 2)}\n`)
  return KILO_CONFIG_FILE
}

/** Env additions and command pin needed to launch Pi against the gateway. */
export function piLaunchInfo(modelIds = []) {
  return {
    env: {
      PI_CODING_AGENT_DIR: PI_AGENT_DIR,
      PI_CODING_AGENT_SESSION_DIR: PI_SESSION_DIR
    },
    provider: 'orca-router',
    model: modelIds[0] ?? ''
  }
}

/** Restore every file we touched. Safe to call repeatedly. */
export function restoreAgentConfigs() {
  migrateLegacyBackups()
  const restored = []
  const manifest = readManifest()
  const entryPaths = new Set()
  for (const entry of manifest) {
    if (!isAbsolute(entry.path)) continue
    entryPaths.add(entry.path)
    const backup = backupPath(entry.path)
    // Remove a file only while it still has exactly the content we wrote. If
    // the agent changed it, keep its data and strip only our text block.
    if (entry.hash && entry.hash === hashFile(entry.path)) {
      removeFileOnly(entry.path)
      restored.push(entry.path)
    } else if (!entry.hash && existsSync(backup) && isFile(entry.path)) {
      atomicWrite(entry.path, readFileSync(backup, 'utf8'))
    } else {
      stripManagedFile(entry.path)
    }
    rmSync(backup, { force: true })
  }
  rmSync(MANIFEST, { force: true })
  for (const backup of readdirSafe(BACKUP_DIR)) {
    // Only hex-encoded absolute paths are ours. `.DS_Store`, `created.json`
    // and stray files must never become an empty path that writes in the CWD.
    if (!/^[0-9a-f]+$/i.test(backup) || backup.length % 2) continue
    const path = Buffer.from(backup, 'hex').toString('utf8')
    if (!isAbsolute(path)) continue
    if (entryPaths.has(path)) continue
    const source = join(BACKUP_DIR, backup)
    if (existsSync(source)) {
      // Never recreate a config folder the user uninstalled.
      if (isFile(path)) {
        atomicWrite(path, readFileSync(source, 'utf8'))
        restored.push(path)
      }
    }
    rmSync(source, { force: true })
  }
  for (const group of Object.values(AGENT_GROUPS)) {
    for (const path of group.paths) stripManagedFile(path)
  }
  restoreClaudeGlobalEnv(AGENT_CONFIG_TARGETS.claude.settings)
  return restored
}

function readdirSafe(path) {
  try { return readdirSync(path) } catch { return [] }
}
