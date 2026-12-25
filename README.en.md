# cc-meter

[中文](README.md) | [English](README.en.md)

A status-line meter plugin for the Claude Code function-hooks harness.

It draws three rows under the prompt:

1. **Live metrics** — model, thinking effort, output speed (token/s), prompt-cache hit rate, active subagents, session cost (CNY), DeepSeek wallet balance, cumulative output tokens. Items wrap between metrics according to terminal width, so nothing is cut mid-word and the animated effort word never breaks across lines.
2. **Context window bar** — a colored bar showing how the context window is filled, with the used percentage.
3. **Legend** — the color key for the bar: system prompt, user messages, skill listing, thinking, tool definitions, injected content, tool calls, replies.

## Features

- **Thinking effort** with per-level colors; `xhigh` and `max` animate. Tracks `/effort` changes and `CLAUDE_EFFORT`.
- **Output speed** measured from first token to final message (decode speed only, excluding TTFT and tool time). Color tiers: <190 red, 190–230 yellow, 230–310 blue, 310+ green. Subagent speed (yellow) is shown while subagents run.
- **Cache hit rate** with thresholds: ≥97.5% green, ≥95% blue, ≥92% yellow, below 92% red, no data gray.
- **Cost** estimated from DeepSeek's official RMB rates (peak/off-peak aware). Displays `—` when a model has no rate table.
- **Balance** fetched from `https://api.deepseek.com/user/balance` using `DEEPSEEK_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`). Skipped when no key is available or the key is `PROXY_MANAGED`.
- **Context breakdown** folded from `/context` usage data, persisted in the transcript across sessions.

## Install

Install from npm into your plugins directory:

```bash
npm install @doghostzero/cc-meter
```

Then load the package folder via `CLAUDE_CODE_PLUGIN_DIRS`, or point the directory loader at the directory containing `.claude-plugin/plugin.json`.

## Requirements

- A Claude Code harness that supports function-hooks plugins (`claude-code` module with `ui.render` `StatusLine`).
- For the balance reading: a DeepSeek API key in the environment.
- For accurate cost: a model present in the built-in DeepSeek rate table (`deepseek-flash`, `deepseek-v4-flash`, `deepseek-v4-pro`, and related variants).

## Website

GitHub Pages: <https://bgsgp.github.io/cc-meter/>

## License

MIT
