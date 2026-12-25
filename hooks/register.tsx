import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  Register,
  SessionUsage,
  TurnUsage,
} from 'claude-code'

import type { Balance, ContextMeter, Meter } from '../types'

const metrics = atom({ plugin: 'status-meter', key: 'metrics' } as const, null, {
  shape: 'meter-4',
})
const submetrics = atom(
  { plugin: 'status-meter', key: 'submetrics' } as const,
  null,
  { shape: 'sub-meter-3' },
)
const balance = atom({ plugin: 'status-meter', key: 'balance' } as const, null)
const tick = atom({ plugin: 'status-meter', key: 'tick' } as const, 0)

/** The main loop's latest effort, for the animation timer. */
let currentEffort: string | null = null
let effortTicker: { cancel: () => void } | null = null
let effortPoll: { cancel: () => void } | null = null
let transcriptPath: string | null = null
let transcriptSize = 0

/** The levels a manual `/effort` may set. */
function isEffortLevel(value: string): boolean {
  return (
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max' ||
    /^\d+$/.test(value)
  )
}
const agents = atom({ plugin: 'status-meter', key: 'agents' } as const, [])
const context = atom({ plugin: 'status-meter', key: 'context' } as const, null, {
  shape: 'context-2',
})
const effort = atom({ plugin: 'status-meter', key: 'effort' } as const, null)
const modelName = atom({ plugin: 'status-meter', key: 'model' } as const, '')

const EMPTY_METER: Meter = {
  decodeMs: 0,
  outputTokens: 0,
  promptTokens: 0,
  cacheReadTokens: 0,
  costCny: 0,
  isPriced: true,
}

type Rates = { hit: number; miss: number; output: number }

/**
 * DeepSeek's official RMB rates, per 1M tokens
 * (api-docs.deepseek.com/zh-cn/quick_start/pricing): off-peak is half of peak,
 * and cache writes are billed as cache-miss input (no separate write rate).
 */
const PRICING: Record<string, { peak: Rates; offPeak: Rates }> = {
  'deepseek-flash': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4.1-flash': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-flash': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-flash-0731': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-flash-vision-exp': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-pro': {
    peak: { hit: 0.3, miss: 9, output: 27 },
    offPeak: { hit: 0.15, miss: 4.5, output: 13.5 },
  },
}

/** Drop a proxy prefix (`ccs-claude-deepseek--`) and context suffix (`[1m]`). */
function baseModel(model: string): string {
  return model
    .toLowerCase()
    .replace(/\[[^\]]*\]\s*$/, '')
    .replace(/^.*--/, '')
    .trim()
}

/** Peak is Beijing 09:00–12:00 and 14:00–18:00, Monday–Friday (UTC 01–04, 06–10). */
function isPeak(at: number): boolean {
  const hour = Math.floor(at / 3_600_000) % 24
  const weekday = (Math.floor(at / 86_400_000) + 4) % 7
  return (
    weekday >= 1 &&
    weekday <= 5 &&
    ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))
  )
}

/** One response's USD from the API's own token counts and the official rates. */
function usageCost(usage: TurnUsage, at: number): number | null {
  const table = PRICING[baseModel(usage.model)]
  if (table === undefined) return null
  const rates = isPeak(at) ? table.peak : table.offPeak
  const missTokens = usage.input_tokens + usage.cache_creation_input_tokens

  return (
    (missTokens * rates.miss +
      usage.cache_read_input_tokens * rates.hit +
      usage.output_tokens * rates.output) /
    1_000_000
  )
}

/** A short CNY reading; small sessions keep enough digits to be useful. */
function formatCny(value: number): string {
  if (value <= 0) return '≈¥0'
  if (value < 0.001) return '<¥0.001'
  if (value < 1) return `≈¥${value.toFixed(4)}`
  return `≈¥${value.toFixed(2)}`
}

/** `¥32.68` for CNY, `$32.68` for USD, else the amount with its code. */
function formatBalance(value: Balance): string {
  const amount = value.total.toFixed(2)
  if (value.currency === 'CNY') return `¥${amount}`
  if (value.currency === 'USD') return `$${amount}`
  return `${amount} ${value.currency}`
}

/** Fixed effort colors; xhigh and max animate instead. */
const EFFORT_COLOR: Record<string, string> = {
  low: '#ffc107',
  medium: '#4eba65',
  high: '#b1b9f9',
  xhigh: '#af87ff',
  max: '#ffffff',
}

/** xhigh's highlight moves across the word; max's seven colors sweep. */
const RAINBOW = [
  '#ff4d4d',
  '#ff9f43',
  '#feca57',
  '#1dd1a1',
  '#48dbfb',
  '#5f6cff',
  '#c56cf0',
]

/** Output speed grades: <190 red, 190–230 yellow, 230–310 blue, 310+ green. */
function speedColor(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return 'gray'
  if (value < 190) return '#ef4444'
  if (value < 230) return '#eab308'
  if (value < 310) return '#3b82f6'
  return '#22c55e'
}

/** 97.5+ green, 95–97.5 blue, 92–95 yellow, below red. */
function cacheHitColor(rate: number | null): string {
  if (rate === null) return 'gray'
  const percent = rate * 100
  if (percent >= 97.5) return '#22c55e'
  if (percent >= 95) return '#3b82f6'
  if (percent >= 92) return '#eab308'
  return '#ef4444'
}

/** Compact token total: 512 / 12.4K / 1.25M. */
function formatTokens(value: number): string {
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) return `${Math.round((value / 1_000) * 10) / 10}K`
  return `${Math.round((value / 1_000_000) * 100) / 100}M`
}

/** DSH's reading: whole numbers from 10 up, one decimal below. */
function formatSpeed(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

/** Fold one `/context`-shaped breakdown into the bar's shares. */
function foldBreakdown(usage: SessionUsage): ContextMeter | null {
  const breakdown = usage.context.breakdown
  if (breakdown === undefined) return null

  const window =
    breakdown.rawMaxTokens > 0
      ? breakdown.rawMaxTokens
      : usage.context.window || 1_000_000
  let systemPrompt = 0
  let skills = 0
  let toolDefs = 0
  let buffer = 0
  let free = 0
  let messages = 0
  for (const category of breakdown.categories) {
    if (category.kind === 'free') {
      free += category.tokens
      continue
    }
    if (category.isDeferred || category.kind === 'deferred') continue
    if (category.kind === 'buffer') {
      buffer += category.tokens
      continue
    }
    switch (category.id) {
      case 'messages':
        messages += category.tokens
        break
      case 'skills':
        skills += category.tokens
        break
      case 'system_tools':
      case 'mcp_tools':
      case 'system_tools_deferred':
      case 'mcp_tools_deferred':
      case 'custom_agents':
        toolDefs += category.tokens
        break
      case 'system_prompt':
      case 'mcp_instructions':
      case 'memory_files':
        systemPrompt += category.tokens
        break
      default:
        systemPrompt += category.tokens
    }
  }

  const parts = breakdown.messageBreakdown
  const user = parts?.userMessageTokens ?? 0
  const replies = parts?.assistantMessageTokens ?? 0
  const toolCalls =
    (parts?.toolCallTokens ?? 0) + (parts?.toolResultTokens ?? 0)
  const injectedBase =
    (parts?.attachmentTokens ?? 0) +
    (parts?.redirectedContextTokens ?? 0) +
    (parts?.unattributedTokens ?? 0)
  const injected = injectedBase + Math.max(0, messages - user - replies - toolCalls - injectedBase)
  const used = systemPrompt + skills + toolDefs + messages

  return {
    window,
    systemPrompt,
    user,
    skills,
    thinking: 0,
    toolDefs,
    injected,
    toolCalls,
    replies,
    buffer,
    free: free > 0 ? free : Math.max(0, window - used - buffer),
    used,
    percent: (used / window) * 100,
  }
}

/** Fold one step's usage into a cumulative meter. */
function addMeter(
  sum: Meter | null,
  decodeMs: number,
  usage: TurnUsage,
  at: number,
): Meter {
  const base = sum ?? EMPTY_METER
  const stepCost = usageCost(usage, at)

  return {
    decodeMs: base.decodeMs + decodeMs,
    outputTokens: base.outputTokens + usage.output_tokens,
    promptTokens:
      base.promptTokens +
      usage.input_tokens +
      usage.cache_read_input_tokens +
      usage.cache_creation_input_tokens,
    cacheReadTokens: base.cacheReadTokens + usage.cache_read_input_tokens,
    costCny: base.costCny + (stepCost ?? 0),
    isPriced: base.isPriced && stepCost !== null,
  }
}

async function refreshModel($: EngineInterface) {
  try {
    const name = await $.session.model()
    await update($, modelName, () => name)
  } catch {
    // Keep the last known model.
  }
}

type BalancePayload = {
  is_available?: boolean
  balance_infos?: Array<{
    currency?: string
    total_balance?: string
    granted_balance?: string
    topped_up_balance?: string
  }>
}

/** Ask the official DeepSeek wallet once, after each round. */
async function refreshBalance($: EngineInterface) {
  const dedicated = await $.env.get('DEEPSEEK_API_KEY')
  const ambient = dedicated ?? (await $.env.get('ANTHROPIC_AUTH_TOKEN'))
  const key = ambient?.trim()
  if (!key || key === 'PROXY_MANAGED') return

  try {
    const response = await $.http.fetch(
      'https://api.deepseek.com/user/balance',
      {
        headers: { Authorization: `Bearer ${key}` },
        timeoutMs: 15_000,
      },
    )
    if (!response.ok) return
    const payload = JSON.parse(response.text) as BalancePayload
    const infos = payload.balance_infos ?? []
    const info = infos.find(row => row.currency === 'CNY') ?? infos[0]
    if (info === undefined) return
    const total = Number(info.total_balance)
    if (!Number.isFinite(total)) return
    const reading: Balance = {
      total,
      currency: info.currency ?? 'CNY',
      granted: Number(info.granted_balance ?? 0) || 0,
      toppedUp: Number(info.topped_up_balance ?? 0) || 0,
    }
    await update($, balance, () => reading)
  } catch {
    // Keep the last reading; the next round asks again.
  }
}

async function refreshContext($: EngineInterface) {
  try {
    const next = foldBreakdown(await $.session.usage({ breakdown: 'summary' }))
    if (next !== null) await update($, context, () => next)
  } catch {
    // Keep the last measured window; the bar simply waits a turn.
  }
}

export const register: Register = on => {
  // Seed the level before the first request has been seen.
  on('session.start', async ($, e, next) => {
    const level = await $.env.get('CLAUDE_EFFORT')
    if (level && level !== 'auto' && level !== 'unset') {
      currentEffort = level
      await update($, effort, current => current ?? level)
    }
    const result = await next(e)
    await refreshModel($)
    await refreshContext($)
    await refreshBalance($)

    // `/effort` writes its confirmation into the transcript; follow it twice a
    // second, and fall back to the process environment where a host sets it.
    try {
      transcriptPath = (await $.session.info()).transcriptPath
    } catch {
      transcriptPath = null
    }
    effortPoll?.cancel()
    effortPoll = $.clock.every(500, async () => {
      let level: string | undefined
      if (transcriptPath !== null) {
        try {
          const stat = await $.fs.stat(transcriptPath)
          if (stat.size !== transcriptSize) {
            transcriptSize = stat.size
            const offset = Math.max(0, stat.size - 131_072)
            const tail = await $.fs.read(transcriptPath, {
              offset,
              length: stat.size - offset,
            })
            if (typeof tail === 'string') {
              const matches = [
                ...tail.matchAll(
                  /"message":\{"role":"user","content":"<local-command-stdout>Set effort level to\s+(low|medium|high|xhigh|max)\b/gi,
                ),
              ]
              level = matches.at(-1)?.[1]?.toLowerCase()
            }
          }
        } catch {
          // Unreadable transcript; the env fallback below still runs.
        }
      }
      if (level === undefined) {
        const hookEnv = await $.process.hookEnv()
        const raw =
          hookEnv.CLAUDE_EFFORT ?? (await $.env.get('CLAUDE_EFFORT'))
        level = raw?.trim().toLowerCase()
      }
      if (level === undefined || !isEffortLevel(level)) return
      if (level === currentEffort) return
      currentEffort = level
      await update($, effort, () => level)
    })

    // One sweep every 1s, redrawn at 60fps while xhigh or max is showing.
    effortTicker?.cancel()
    effortTicker = $.clock.every(16, async () => {
      if (currentEffort === 'xhigh' || currentEffort === 'max') {
        const now = await $.clock.now()
        await update($, tick, () => now)
      }
    })

    return result
  })

  // Track which subagent loops are running, so their speed shows only then.
  on('turn.start', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId !== undefined) {
      await update($, agents, list =>
        list.includes(agentId) ? list : [...list, agentId],
      )
    }

    return next(e)
  })

  // One model request inside a turn: the effort it carried, then what it cost.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined && e.effort !== undefined) {
      currentEffort = String(e.effort)
      await update($, effort, () => String(e.effort))
    }
    const isMain = e.agentId === undefined

    const stream = next(e)
    let firstTokenAt: number | null = null
    for await (const chunk of stream) {
      if (
        firstTokenAt === null &&
        chunk.kind !== 'engine' &&
        chunk.kind !== 'stop'
      ) {
        firstTokenAt = await $.clock.now()
      }
      yield chunk
    }

    const step = await stream.result
    const finishedAt = await $.clock.now()
    const usage = step?.usage ?? null
    if (usage !== null && firstTokenAt !== null) {
      // Decode speed only: first token → final message. TTFT and tool time are out.
      const decodeMs = Math.max(1, finishedAt - firstTokenAt)
      if (isMain) {
        await update(
          $,
          metrics,
          previous => addMeter(previous, decodeMs, usage, finishedAt),
          { lasts: 'transcript' },
        )
      } else {
        await update(
          $,
          submetrics,
          previous => addMeter(previous, decodeMs, usage, finishedAt),
          { lasts: 'transcript' },
        )
      }
    }

    return step
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const agentId = e.agentId
    if (agentId === undefined) {
      await refreshModel($)
      await refreshContext($)
      await refreshBalance($)
    } else {
      await update($, agents, list => list.filter(id => id !== agentId))
    }

    return result
  })

  // `/effort` prints its new level; take it the moment the command answers.
  on('command.run', { command: 'effort' }, async ($, e, next) => {
    const result = await next(e)
    const match = /effort level to\s+(low|medium|high|xhigh|max)\b/i.exec(
      result?.text ?? '',
    )
    if (match?.[1] !== undefined) {
      const level = match[1].toLowerCase()
      currentEffort = level
      await update($, effort, () => level)
    }

    return result
  })

  // The thinking word ends in six dots instead of the engine's single ellipsis.
  on('ui.render', { component: 'Spinner' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, suffix: '······' } }),
  )

  // The status line under the prompt, the lowest row a mod can draw.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const meter = await read($, metrics)
    const subMeter = await read($, submetrics)
    const activeAgents = await read($, agents)
    const contextMeter = await read($, context)
    const level = await read($, effort)
    const model = await read($, modelName)
    const wallet = await read($, balance)
    const engine = await next(e)
    const { Box, Text } = $.ui.resolve(e)

    const speedValue =
      meter !== null && meter.decodeMs > 0
        ? meter.outputTokens / (meter.decodeMs / 1000)
        : 0
    const speed =
      meter !== null && meter.decodeMs > 0 ? formatSpeed(speedValue) : '—'
    const cacheRate =
      meter !== null && meter.promptTokens > 0
        ? meter.cacheReadTokens / meter.promptTokens
        : null
    const cache = cacheRate === null ? '—' : `${(cacheRate * 100).toFixed(2)}%`
    const subSpeed =
      subMeter !== null && subMeter.decodeMs > 0
        ? formatSpeed(subMeter.outputTokens / (subMeter.decodeMs / 1000))
        : null
    const hasSubagents = activeAgents.length > 0 && subSpeed !== null
    const total = meter === null ? '—' : formatTokens(meter.outputTokens)
    const isPriced = (meter?.isPriced ?? true) && (subMeter?.isPriced ?? true)
    const hasUsage = meter !== null || subMeter !== null
    const cost =
      hasUsage && isPriced
        ? formatCny((meter?.costCny ?? 0) + (subMeter?.costCny ?? 0))
        : '—'
    const walletText = wallet === null ? '—' : formatBalance(wallet)

    const tickNow = await read($, tick)
    const effortText = level ?? '—'
    const effortChars = [...effortText]
    const phase = (tickNow % 1000) / 1000
    const animated = level === 'xhigh' || level === 'max'
    const effortSpans = effortChars.map((char, index) => {
      let color = EFFORT_COLOR[level ?? ''] ?? 'gray'
      if (level === 'xhigh') {
        const head =
          Math.floor(phase * effortChars.length) % effortChars.length
        color =
          index === head
            ? '#d0b0ff'
            : head > 0 && index === head - 1
              ? '#c7a2ff'
              : '#af87ff'
      } else if (level === 'max') {
        const step = Math.floor(phase * RAINBOW.length)
        color = RAINBOW[(index + step) % RAINBOW.length] ?? '#ffffff'
      }

      return { char, color, key: String(index) }
    })

    const segments = [
      { name: '系统提示词', color: '#5b6ee1', tokens: contextMeter?.systemPrompt ?? 0 },
      { name: '用户消息', color: '#22c55e', tokens: contextMeter?.user ?? 0 },
      { name: '技能注入', color: '#f59e0b', tokens: contextMeter?.skills ?? 0 },
      { name: '模型思考', color: '#8b5cf6', tokens: contextMeter?.thinking ?? 0 },
      { name: '工具定义', color: '#fbbf24', tokens: contextMeter?.toolDefs ?? 0 },
      { name: '注入内容', color: '#a855f7', tokens: contextMeter?.injected ?? 0 },
      { name: '工具调用', color: '#14b8a6', tokens: contextMeter?.toolCalls ?? 0 },
      { name: '模型回复', color: '#ec4899', tokens: contextMeter?.replies ?? 0 },
    ]
    const percentText =
      contextMeter === null ? '' : ` ${contextMeter.percent.toFixed(2)}%`
    const columns = e.props.columns > 0 ? e.props.columns : 80
    const barWidth =
      contextMeter === null ? 0 : Math.max(0, columns - percentText.length)
    const widths = segments.map(segment =>
      contextMeter === null || contextMeter.window <= 0
        ? 0
        : Math.floor((segment.tokens / contextMeter.window) * barWidth),
    )
    const freeWidth = Math.max(
      0,
      barWidth - widths.reduce((sum, width) => sum + width, 0),
    )

    return (
      <Box flexDirection="column">
        {/* Each metric is its own box, so wrapping happens only between
            metrics (never mid-word or inside the animated effort word). */}
        <Box flexWrap="wrap">
          <Box>
            {engine}
            <Text color="cyan">{model || '—'}</Text>
            <Text dimColor> · </Text>
          </Box>
          <Box>
            <Text dimColor>思考强度 </Text>
            {animated ? (
              effortSpans.map(span => (
                <Text key={span.key} color={span.color}>
                  {span.char}
                </Text>
              ))
            ) : (
              <Text color={EFFORT_COLOR[level ?? ''] ?? 'gray'}>
                {effortText}
              </Text>
            )}
            <Text dimColor> · </Text>
          </Box>
          <Box>
            <Text dimColor>输出 </Text>
            <Text color={speedColor(speedValue)}>{speed}</Text>
            <Text dimColor> token/s · </Text>
          </Box>
          <Box>
            <Text dimColor>缓存命中 </Text>
            <Text color={cacheHitColor(cacheRate)}>{cache}</Text>
            <Text dimColor> · </Text>
          </Box>
          {hasSubagents ? (
            <Box>
              <Text dimColor>子代理×{activeAgents.length} </Text>
              <Text color="yellow">{subSpeed}</Text>
              <Text dimColor> token/s · </Text>
            </Box>
          ) : null}
          <Box>
            <Text dimColor>费用 </Text>
            <Text color="cyan">{cost}</Text>
            <Text dimColor> · </Text>
          </Box>
          <Box>
            <Text dimColor>余额 </Text>
            <Text color="cyan">{walletText}</Text>
            <Text dimColor> · </Text>
          </Box>
          <Box>
            <Text dimColor>累计 </Text>
            <Text color="cyan">{total}</Text>
            <Text dimColor> token</Text>
          </Box>
        </Box>
        {contextMeter !== null ? (
          <Box>
            {segments.map((segment, index) => (
              <Text key={segment.name} color={segment.color}>
                {'█'.repeat(widths[index] ?? 0)}
              </Text>
            ))}
            <Text dimColor>{'░'.repeat(freeWidth)}</Text>
            <Text dimColor>{percentText}</Text>
          </Box>
        ) : null}
        {contextMeter !== null ? (
          <Box flexWrap="wrap">
            {segments.map((segment, index) => (
              <Box key={segment.name}>
                <Text color={segment.color}>■ </Text>
                <Text dimColor>{segment.name}</Text>
                {index < segments.length - 1 ? (
                  <Text dimColor> · </Text>
                ) : null}
              </Box>
            ))}
          </Box>
        ) : null}
      </Box>
    )
  })
}
