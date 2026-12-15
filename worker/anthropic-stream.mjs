// Incremental translation of OpenAI chat-completions / Responses SSE into
// Anthropic messages SSE. The gateway used to buffer a cross-protocol stream
// until the upstream body ended, which left an Anthropic client with zero
// bytes for as long as the model was thinking. This module makes the same
// translation one event at a time.
//
// Pure: no I/O, no timers. The sidecar feeds decoded text and writes whatever
// `push`/`finish` return. Usage is aggregated here so it can be applied once,
// when the stream completes (or fails), instead of per chunk.

const FINISH_TO_STOP = {
  stop: 'end_turn',
  length: 'max_tokens',
  tool_calls: 'tool_use',
  function_call: 'tool_use',
  content_filter: 'end_turn'
}

/** Anthropic's keepalive frame, also used while waiting for the first event. */
export const ANTHROPIC_PING = 'event: ping\ndata: {"type":"ping"}\n\n'

function sse(name, data) {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const part of content) {
    if (typeof part === 'string') text += part
    else if (part && typeof part.text === 'string') text += part.text
  }
  return text
}

/**
 * @param {{ model?: string, upstreamProtocol?: 'openai'|'responses' }} options
 */
export function createAnthropicSseTranslator({ model = '', upstreamProtocol = 'openai' } = {}) {
  let id = `msg_router_${Math.random().toString(36).slice(2, 12)}`
  let modelName = model
  let started = false
  let finished = false
  const out = []
  let pending = ''
  let nextIndex = 0
  let textIndex = null
  let thinkingIndex = null
  let sawText = false
  // Tool blocks are keyed by their upstream identity (chat index or Responses
  // item id); each becomes its own Anthropic content block.
  const tools = new Map()
  let stopReason = null
  let usage = null
  let failure = null

  const take = () => {
    const text = out.join('')
    out.length = 0
    return text
  }

  const usageFields = () => {
    const fields = {}
    if (usage?.input) fields.input_tokens = usage.input
    if (usage?.cacheRead) fields.cache_read_input_tokens = usage.cacheRead
    if (usage?.cacheWrite) fields.cache_creation_input_tokens = usage.cacheWrite
    return fields
  }

  const ensureStart = () => {
    if (started) return
    started = true
    out.push(sse('message_start', {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model: modelName,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: usage?.input ?? 0,
          output_tokens: 0,
          ...(usage?.cacheRead ? { cache_read_input_tokens: usage.cacheRead } : {}),
          ...(usage?.cacheWrite ? { cache_creation_input_tokens: usage.cacheWrite } : {})
        }
      }
    }))
  }

  const closeText = () => {
    if (textIndex == null) return
    out.push(sse('content_block_stop', { type: 'content_block_stop', index: textIndex }))
    textIndex = null
  }

  const closeThinking = () => {
    if (thinkingIndex == null) return
    out.push(sse('content_block_stop', { type: 'content_block_stop', index: thinkingIndex }))
    thinkingIndex = null
  }

  const pushText = (delta) => {
    if (!delta) return
    sawText = true
    ensureStart()
    if (textIndex == null) {
      closeThinking()
      textIndex = nextIndex++
      out.push(sse('content_block_start', {
        type: 'content_block_start',
        index: textIndex,
        content_block: { type: 'text', text: '' }
      }))
    }
    out.push(sse('content_block_delta', {
      type: 'content_block_delta',
      index: textIndex,
      delta: { type: 'text_delta', text: delta }
    }))
  }

  const pushThinking = (delta) => {
    if (!delta) return
    ensureStart()
    if (thinkingIndex == null) {
      closeText()
      thinkingIndex = nextIndex++
      out.push(sse('content_block_start', {
        type: 'content_block_start',
        index: thinkingIndex,
        content_block: { type: 'thinking', thinking: '' }
      }))
    }
    out.push(sse('content_block_delta', {
      type: 'content_block_delta',
      index: thinkingIndex,
      delta: { type: 'thinking_delta', thinking: delta }
    }))
  }

  const toolFor = (key, seed = {}) => {
    let tool = tools.get(key)
    if (!tool) {
      tool = { index: nextIndex++, id: '', name: '', args: '', input: '', custom: false, opened: false, closed: false, streamed: false }
      tools.set(key, tool)
    }
    if (seed.id && !tool.id) tool.id = seed.id
    if (seed.name && !tool.name) tool.name = seed.name
    if (seed.custom) tool.custom = true
    return tool
  }

  const openTool = (tool) => {
    if (tool.opened || !tool.name) return
    ensureStart()
    closeText()
    closeThinking()
    tool.opened = true
    out.push(sse('content_block_start', {
      type: 'content_block_start',
      index: tool.index,
      content_block: {
        type: 'tool_use',
        id: tool.id || `toolu_router_${Math.random().toString(36).slice(2, 12)}`,
        name: tool.name,
        input: {}
      }
    }))
    // Arguments can arrive before the name in a chat-completions stream; flush
    // whatever was buffered once the block exists.
    if (tool.args) {
      out.push(sse('content_block_delta', {
        type: 'content_block_delta',
        index: tool.index,
        delta: { type: 'input_json_delta', partial_json: tool.args }
      }))
      tool.streamed = true
    }
  }

  const pushToolArgs = (tool, delta) => {
    if (!delta) return
    tool.args += delta
    if (!tool.opened) {
      openTool(tool)
      return
    }
    out.push(sse('content_block_delta', {
      type: 'content_block_delta',
      index: tool.index,
      delta: { type: 'input_json_delta', partial_json: delta }
    }))
    tool.streamed = true
  }

  const closeTool = (tool) => {
    if (!tool.opened || tool.closed) return
    tool.closed = true
    out.push(sse('content_block_stop', { type: 'content_block_stop', index: tool.index }))
  }

  // Responses `custom_tool_call` carries freeform input rather than JSON. The
  // Anthropic client expects tool_use.input to be JSON, so wrap it in the same
  // `{ input }` shape responsesToOpenAI uses when translating the request.
  const finishCustomTool = (tool) => {
    if (!tool.name) return
    if (!tool.args) tool.args = JSON.stringify({ input: tool.input })
    openTool(tool)
    if (!tool.streamed) {
      out.push(sse('content_block_delta', {
        type: 'content_block_delta',
        index: tool.index,
        delta: { type: 'input_json_delta', partial_json: tool.args }
      }))
      tool.streamed = true
    }
    closeTool(tool)
  }

  const noteUsage = (raw) => {
    if (!raw || typeof raw !== 'object') return
    const input = raw.input_tokens ?? raw.prompt_tokens ?? 0
    const output = raw.output_tokens ?? raw.completion_tokens ?? 0
    const read = (raw.cache_read_input_tokens ?? 0)
      + (raw.prompt_tokens_details?.cached_tokens ?? 0)
      + (raw.input_tokens_details?.cached_tokens ?? 0)
    const write = raw.cache_creation_input_tokens ?? 0
    const reasoning = raw.completion_tokens_details?.reasoning_tokens ?? raw.output_tokens_details?.reasoning_tokens ?? 0
    if (!input && !output && !read && !write && !reasoning) return
    usage ??= { input: 0, output: 0, cache: 0 }
    // Providers repeat cumulative snapshots; keep the max per counter.
    if (input) usage.input = input
    if (output) usage.output = output
    if (read || write) usage.cache = Math.max(usage.cache ?? 0, read + write)
    if (read) usage.cacheRead = Math.max(usage.cacheRead ?? 0, read)
    if (write) usage.cacheWrite = Math.max(usage.cacheWrite ?? 0, write)
    if (reasoning) usage.reasoning = Math.max(usage.reasoning ?? 0, reasoning)
    usage.inputIncludesCache = true
  }

  const settleResponseOutput = (response) => {
    let sawTool = false
    for (const item of response?.output ?? []) {
      if (!item || typeof item !== 'object') continue
      if (item.type === 'function_call') {
        sawTool = true
        const tool = toolFor(item.id ?? item.call_id ?? 'fn', { id: item.call_id ?? item.id, name: item.name })
        if (!tool.args && typeof item.arguments === 'string' && item.arguments) pushToolArgs(tool, item.arguments)
        openTool(tool)
      } else if (item.type === 'custom_tool_call') {
        sawTool = true
        const tool = toolFor(item.id ?? item.call_id ?? 'custom', { id: item.call_id ?? item.id, name: item.name, custom: true })
        if (item.input != null) tool.input = String(item.input)
        finishCustomTool(tool)
      } else if (item.type === 'message' && !sawText) {
        const text = contentText((item.content ?? []).map((part) => part?.text ?? ''))
        if (text) pushText(text)
      }
    }
    if (sawTool) stopReason ??= 'tool_use'
  }

  const handleChat = (event) => {
    if (Array.isArray(event.choices)) {
      for (const choice of event.choices) {
        const delta = choice?.delta ?? choice?.message ?? {}
        const reasoning = delta.reasoning_content ?? delta.reasoning
        if (typeof reasoning === 'string' && reasoning) pushThinking(reasoning)
        const text = contentText(delta.content)
        if (text) pushText(text)
        for (const call of delta.tool_calls ?? []) {
          const key = `chat:${call.index ?? call.id ?? 0}`
          const tool = toolFor(key, { id: call.id, name: call.function?.name })
          if (call.function?.name && !tool.name) tool.name = call.function.name
          if (call.function?.arguments) pushToolArgs(tool, call.function.arguments)
          else openTool(tool)
        }
        if (choice?.finish_reason) stopReason = FINISH_TO_STOP[choice.finish_reason] ?? stopReason
      }
    }
    if (event.usage) noteUsage(event.usage)
  }

  const handleResponses = (event) => {
    const type = String(event.type ?? '')
    switch (type) {
      case 'response.created':
      case 'response.in_progress': {
        const response = event.response ?? {}
        if (response.id && !started) id = String(response.id)
        if (response.model) modelName = response.model
        if (response.usage) noteUsage(response.usage)
        ensureStart()
        return
      }
      case 'response.output_item.added': {
        const item = event.item ?? {}
        if (item.type === 'function_call') {
          openTool(toolFor(item.id ?? item.call_id ?? event.output_index ?? 0, { id: item.call_id ?? item.id, name: item.name }))
        } else if (item.type === 'custom_tool_call') {
          const tool = toolFor(item.id ?? item.call_id ?? event.output_index ?? 0, { id: item.call_id ?? item.id, name: item.name, custom: true })
          if (typeof item.input === 'string' && item.input) tool.input = item.input
          openTool(tool)
        }
        return
      }
      case 'response.output_text.delta':
        pushText(String(event.delta ?? ''))
        return
      case 'response.output_text.done':
        if (!sawText && typeof event.text === 'string' && event.text) pushText(event.text)
        return
      case 'response.reasoning_text.delta':
      case 'response.reasoning_summary_text.delta':
        pushThinking(String(event.delta ?? ''))
        return
      case 'response.function_call_arguments.delta':
        pushToolArgs(toolFor(event.item_id ?? event.output_index ?? 0), String(event.delta ?? ''))
        return
      case 'response.function_call_arguments.done': {
        const tool = toolFor(event.item_id ?? event.output_index ?? 0)
        if (!tool.args && typeof event.arguments === 'string') pushToolArgs(tool, event.arguments)
        return
      }
      case 'response.custom_tool_call_input.delta': {
        const tool = toolFor(event.item_id ?? event.output_index ?? 0, { custom: true })
        tool.input += String(event.delta ?? '')
        return
      }
      case 'response.custom_tool_call_input.done': {
        const tool = toolFor(event.item_id ?? event.output_index ?? 0, { custom: true })
        if (event.input != null) tool.input = String(event.input)
        return
      }
      case 'response.output_item.done': {
        const item = event.item ?? {}
        if (item.type === 'function_call') {
          const tool = toolFor(item.id ?? item.call_id ?? event.output_index ?? 0, { id: item.call_id ?? item.id, name: item.name })
          if (!tool.args && typeof item.arguments === 'string' && item.arguments) pushToolArgs(tool, item.arguments)
          openTool(tool)
        } else if (item.type === 'custom_tool_call') {
          const tool = toolFor(item.id ?? item.call_id ?? event.output_index ?? 0, { id: item.call_id ?? item.id, name: item.name, custom: true })
          if (item.input != null) tool.input = String(item.input)
          finishCustomTool(tool)
        }
        return
      }
      case 'response.completed':
      case 'response.incomplete': {
        const response = event.response ?? {}
        if (response.usage) noteUsage(response.usage)
        settleResponseOutput(response)
        if (response.status === 'incomplete') stopReason ??= 'max_tokens'
        return
      }
      case 'response.failed': {
        const response = event.response ?? {}
        if (response.usage) noteUsage(response.usage)
        failure ??= response.error?.message ?? event.error?.message ?? 'upstream response failed'
        return
      }
      case 'error':
        failure ??= event.error?.message ?? event.message ?? 'upstream stream error'
        return
      default:
        return
    }
  }

  return {
    /** First frame (message_start); emit it as soon as response headers are sent. */
    start() {
      ensureStart()
      return take()
    },
    /**
     * Feed decoded upstream SSE text. Returns the translated frames that are
     * ready to write plus how many upstream events were parsed (the sidecar
     * uses that to lift its first-event timeout).
     */
    push(chunk) {
      if (!chunk) return { text: '', events: 0 }
      pending += chunk
      let events = 0
      for (;;) {
        const index = pending.indexOf('\n')
        if (index < 0) break
        let line = pending.slice(0, index)
        pending = pending.slice(index + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        let event = null
        try { event = JSON.parse(payload) } catch { continue }
        events++
        if (upstreamProtocol === 'responses') handleResponses(event)
        else handleChat(event)
      }
      return { text: take(), events }
    },
    /** Close open blocks and emit message_delta / message_stop (or an error). */
    finish() {
      if (finished) return ''
      finished = true
      ensureStart()
      closeText()
      closeThinking()
      let sawTool = false
      for (const tool of tools.values()) {
        if (tool.name) sawTool = true
        if (tool.custom) {
          finishCustomTool(tool)
          continue
        }
        if (!tool.opened && tool.args) openTool(tool)
        closeTool(tool)
      }
      if (failure) {
        out.push(sse('error', { type: 'error', error: { type: 'api_error', message: failure } }))
        return take()
      }
      const reason = stopReason ?? (sawTool ? 'tool_use' : 'end_turn')
      out.push(sse('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: reason, stop_sequence: null },
        usage: { output_tokens: usage?.output ?? 0, ...usageFields() }
      }))
      out.push(sse('message_stop', { type: 'message_stop' }))
      return take()
    },
    /** Record an upstream/transport failure and emit it as an Anthropic error. */
    fail(message) {
      failure ??= String(message ?? 'upstream stream failed')
      return this.finish()
    },
    get usage() {
      return usage
    },
    get failed() {
      return Boolean(failure)
    },
    get failure() {
      return failure
    },
    get seen() {
      return started
    }
  }
}
