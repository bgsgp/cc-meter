/** Session-cumulative numbers, as DSH's stats pill sums them. */
export type Meter = {
  /** Summed decode wall time (first token → final message), ms. */
  decodeMs: number
  /** Output tokens over the same timed steps. */
  outputTokens: number
  /** Billed prompt-side tokens: uncached + cache read + cache write. */
  promptTokens: number
  /** The cache-read part of `promptTokens`. */
  cacheReadTokens: number
  /** CNY summed from each response's tokens at DeepSeek's official RMB rates. */
  costCny: number
  /** False once a response's model had no rate table; the cost is a floor. */
  isPriced: boolean
}

/** The official DeepSeek wallet reading. */
export type Balance = {
  /** total_balance, in `currency`. */
  total: number
  /** CNY or USD, as the endpoint reports it. */
  currency: string
  /** granted_balance. */
  granted: number
  /** topped_up_balance. */
  toppedUp: number
}

/** The live context window, split into the shares the bar paints. */
export type ContextMeter = {
  /** The window measured against, in tokens. */
  window: number
  /** System prompt, memory and MCP instructions. */
  systemPrompt: number
  /** The person's messages. */
  user: number
  /** The skill listing. */
  skills: number
  /** Reasoning tokens; 0 where the API reports none separately. */
  thinking: number
  /** Tool definitions and MCP/agent schemas. */
  toolDefs: number
  /** Attachments and injected context. */
  injected: number
  /** Tool calls and their results. */
  toolCalls: number
  /** The assistant's replies. */
  replies: number
  /** The autocompaction reserve. */
  buffer: number
  /** The window left. */
  free: number
  /** Everything occupying the window. */
  used: number
  /** `used` over `window`, as a percentage with its fraction kept. */
  percent: number
}

declare module 'claude-code' {
  interface PluginState {
    'status-meter': {
      metrics: Shaped<Meter | null>
      submetrics: Shaped<Meter | null>
      context: Shaped<ContextMeter | null>
      effort: string | null
      model: string
      balance: Balance | null
      agents: string[]
      tick: number
    }
  }
}
