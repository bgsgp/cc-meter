# cc-meter

[中文](README.md) | [English](README.en.md)

为 Claude Code function-hooks 插件框架提供的状态栏计量插件。

它会在提示符下方绘制三行内容：

1. **实时指标** — 模型、思考强度、输出速度（token/s）、缓存命中率、活跃子代理、会话费用（CNY）、DeepSeek 钱包余额、累计输出 token。按终端宽度在指标之间自动换行，不会把单项截断或让动画字符错行。
2. **上下文窗口条** — 用彩色进度条展示上下文窗口的占用情况与使用百分比。
3. **图例** — 进度条的颜色说明：系统提示词、用户消息、技能注入、模型思考、工具定义、注入内容、工具调用、模型回复。

## 功能

- **思考强度**：每一档独立配色；`xhigh` 与 `max` 带动画。跟随 `/effort` 与 `CLAUDE_EFFORT` 实时变化。
- **输出速度**：只统计解码阶段——从首 token 到最终回复，排除首字等待（TTFT）与工具耗时。颜色档位：<190 红、190–230 黄、230–310 蓝、310+ 绿。子代理运行期间额外显示子代理速度（黄色）。
- **缓存命中率**：≥97.5% 绿、≥95% 蓝、≥92% 黄、低于 92% 红、无数据灰。
- **费用**：按 DeepSeek 官方人民币价目表估算，自动区分北京时间工作日峰谷时段；模型不在价目表中时显示 `—`。
- **余额**：通过 `DEEPSEEK_API_KEY`（或 `ANTHROPIC_AUTH_TOKEN`）查询 `https://api.deepseek.com/user/balance`。无密钥或密钥为 `PROXY_MANAGED` 时跳过。
- **上下文分解**：从 `/context` 用量数据折叠而来，并随 transcript 持久化到后续会话。

## 安装

从 npm 安装到你的插件目录：

```bash
npm install @doghostzero/cc-meter
```

然后通过 `CLAUDE_CODE_PLUGIN_DIRS` 加载该包目录，或让目录加载器指向包含 `.claude-plugin/plugin.json` 的目录。

## 运行要求

- 支持 function-hooks 插件的 Claude Code 框架（提供 `ui.render` `StatusLine` 的 `claude-code` 模块）。
- 显示余额需要环境中有 DeepSeek API 密钥。
- 精确费用估算需要模型位于内置 DeepSeek 价目表中（`deepseek-flash`、`deepseek-v4-flash`、`deepseek-v4-pro` 及其相关变体）。

## 网站

GitHub Pages：<https://bgsgp.github.io/cc-meter/>

## 许可证

MIT
