# llm-output-doctor

[English](README.md)

在本地和 CI 里诊断、安全修复并校验大模型的结构化 JSON 输出，不调用模型、不上传数据、不需要 API Key。

> 状态：v0.2.0，已发布到 npm。四个命令——`check`、`repair`、`repair-prompt`、`compat`。完整设计与路线见 [docs/design.md](docs/design.md)。

`llm-output-doctor` 不是又一个 JSON 校验器，也不是生成时重试框架。它是一个本地优先的离线诊断工具：检查你已经有的模型输出和日志，说明为什么不可用、失败属于哪一层、哪些问题能安全修复、哪些必须改 Prompt/Schema 或重新请求模型，并给出可机读、可审计的报告。

如果你在做全新的单厂商在线应用，厂商原生 structured outputs 加 Zod/Pydantic 校验大概就够了。这个工具适合已有日志、多厂商或本地模型、CI 把关，以及不想上传的数据。

## 安装

```bash
npx llm-output-doctor check output.txt --schema schema.json
# 或
npm install -g llm-output-doctor
```

## 本地试用

```bash
npm install
npm run build
node dist/cli.js check examples/valid.txt --schema examples/schema.json
node dist/cli.js check examples/fenced.txt --schema examples/schema.json
node dist/cli.js check examples/broken.txt --schema examples/schema.json
node dist/cli.js check examples/logs.jsonl --schema examples/schema.json --input-field output
cat examples/valid.txt | node dist/cli.js check - --schema examples/schema.json --format json
```

可以先试 [浏览器演示](https://jiajia82427.github.io/llm-output-doctor/)，纯本地计算、不上传输入。18 个真实形态的失败案例见 [examples/cases.json](examples/cases.json)（代码围栏、截断、拒绝、幻觉字段、双重编码的工具参数等），每个都在 CI 中验证。

## 当前能检查什么

- 原始 JSON、Markdown 代码围栏中的 JSON、散文中唯一的 JSON 值
- 多个 JSON 候选的歧义（报告，不猜测）
- 带行列位置的语法错误、重复 key、尾随逗号
- 完整 JSON Schema 校验（以 2020-12 为主，2019-09 / draft-07 / draft-04 按 `$schema` 识别），引擎为解释型、无 eval；选型验证见 [docs/validator.md](docs/validator.md)
- 不支持的构造（`$vocabulary`、未知关键字、未断言的 format）会明确报错，不会静默忽略
- JSONL 批量检查：单条坏记录不中断整批，识别 finish/stop reason，聚合失败代码
- 终端、JSON、Markdown、GitHub Actions annotation 四种报告
- 稳定退出码：`0` 通过，`1` 校验失败，`2` 用法/Schema 错误，`4` I/O 错误

## 修复分级

`check` 永远不修改任何东西。`repair` 必须显式调用，且分级：

- `--level syntax`：只做确定性文本修复——尾随逗号、注释、单引号字符串、无引号键、Python 字面量（`True`/`False`/`None`）、`NaN`/`Infinity` → `null`。
- `--level semantic`：语法修复加上 Schema 有据可依的语义修复——字符串化数字/布尔强制转换、唯一匹配的枚举大小写修正、删除 Schema 禁止的字段、移除可选字段的 null、解包双重编码 JSON。

每条修复都记录规则 id 和路径。缺失的必填值永不编造，枚举匹配不唯一时不猜，截断输出永不自动闭合。只有修复结果校验通过时 `repair` 才返回退出码 0。

```bash
llm-output-doctor repair output.txt --schema schema.json --level semantic
```

## 重试提示（repair-prompt）

有些失败不能安全地自动修复——缺必填值、枚举猜不准、输出被截断或拒绝。`repair-prompt` 把诊断转成一段可直接复制给模型的重试提示。工具本身不调用模型、不做重试循环：

```bash
llm-output-doctor repair-prompt output.txt --schema schema.json
llm-output-doctor repair-prompt output.txt --schema schema.json --lang zh
llm-output-doctor repair-prompt logs.jsonl --schema schema.json --input-field output --case 3
```

默认提示里只有路径和期望/实际摘要，不回显 Schema、也不回显原始输出（`--include-schema` / `--include-output` 可选嵌入）。截断和拒绝类输出用专用措辞，不假装是字段错误。输出已通过校验时提示为空、退出码 0；生成了提示退出码 1。库 API 是 `buildRepairPrompt(report, options?)`，浏览器演示页也有对应页签。

## 跨厂商 Schema 兼容性

同一份合法 JSON Schema 在各厂商行为不同：OpenAI strict 拒绝可选字段，Anthropic 拒绝数值界但静默不执行 `minLength`，Gemini 直接忽略不支持的关键词。`compat` 按厂商报告哪些会被拒绝、哪些会被接受但不执行：

```bash
llm-output-doctor compat schema.json   # openai-strict, anthropic-strict, gemini, mcp
```

规则均按厂商官方文档核实，来源与核实日期见 [docs/providers.md](docs/providers.md)。

## 在 AI Agent 里使用

仓库附带一份 Agent skill 示例：[skills/llm-output-doctor/SKILL.md](skills/llm-output-doctor/SKILL.md)。把它复制到你的 Agent 的 skills 目录，Agent 就知道什么时候该调用本工具、怎么读退出码、哪些修复绝不能自作主张——不编造缺失的必填值、不擅自补全截断输出、未经你同意不在重试提示里带上原始输出。

## 安全承诺

- 不调用模型、不上传、无遥测、无 API Key、无网络请求
- 永不修改输入文件；修复只报告，不静默改写你的数据
- 永不抓取外部 `$ref`
- JSON 报告默认不含解析后的原始值，更适合分享
- 对输入大小、嵌套深度和诊断数量设资源上限

## 路线

- v0.1：核心诊断、CLI、JSONL 批量、CI 报告、浏览器演示
- v0.2（已发布）：provider profiles（OpenAI strict、Anthropic strict、Gemini、MCP）、Schema 兼容性检查、修复 Prompt
- 下一步：基线漂移对比、工具调用模式、Schema 转换
- 后续：OpenAPI 与 OpenTelemetry 适配、流式 partial JSON 诊断、声明式业务规则

## 开发

```bash
npm install
npm test
```

## 参与贡献

最有价值的贡献是脱敏的失败样本：去掉 secret 的原始模型输出、相关 Schema、期望诊断，以及修复是否安全。见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

MIT
