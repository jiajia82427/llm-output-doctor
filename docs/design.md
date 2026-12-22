# llm-output-doctor 设计方案

- 状态：研究完成，待确认后开发
- 日期：2026-12-22
- 维护者：小熊（GitHub: `jiajia82427`）
- 前置项目：`json-shape-explorer`

## 1. 一句话定位

> Diagnose, safely repair, and validate LLM structured JSON outputs against JSON Schema — locally, in CI, and without an API key.

中文：**在本地和 CI 里诊断、安全修复并校验大模型的结构化 JSON 输出，不调用模型、不上传数据、不需要 API Key。**

更准确的产品定义是：

> `llm-output-doctor` 不是又一个 JSON validator，也不是生成时重试框架。它是一个本地优先的离线诊断工具：检查你已经有的模型输出和日志，说明为什么不可用、失败属于哪一层、哪些问题能安全修复、哪些必须改 Schema 或重新请求模型，并给出可机读、可审计的报告。

## 2. 为什么这个定位能活下去

### 2.1 已被商品化的部分不要做

调研结论很明确，下面这些能力已经有人占住，而且很多是免费的：

- 厂商原生 structured outputs 在解码层约束输出；
- Instructor、Guardrails、LangChain、Vercel AI SDK 做在线校验和带错误反馈重试；
- Ajv、Zod、Pydantic 做单值 Schema 校验；
- jsonrepair 等工具做纯语法修复；
- Promptfoo、Ragas、DeepEval 做 Prompt/Agent/RAG 评测；
- Langfuse、Phoenix 做在线追踪和评测平台。

如果我们做“在线调用模型、校验失败就重试”或“把坏 JSON 修到能 parse”，会直接撞上成熟工具，而且价值会随着厂商 constrained decoding 变强而缩小。

### 2.2 还没有被占住的位置

真正空缺的是把下面几件事做成一个轻量工具：

1. **离线批量取证**：检查已有的 JSONL 日志，而不是重新调用模型；
2. **失败分类聚合**：按失败类型、字段路径、模型、Prompt/Schema 版本统计；
3. **分级可审计修复**：只自动做安全修复，语义修复必须显式开启，发明内容永不自动；
4. **CI 把关**：稳定退出码、机器可读报告、基线对比和漂移检测；
5. **默认脱敏**：报告能安全贴进 PR，不泄露日志里的 secret/PII；
6. **跨厂商 Schema 兼容性检查**：同一份 JSON Schema 在 OpenAI、Anthropic、Gemini、MCP 上，哪些约束被强制、被拒绝、被接受但不强制、或被静默忽略。

第 6 点是调研中差异化最强的一点。厂商不会替竞品写对照表，而“合法 JSON Schema”并不等于“各家 provider 都能强制执行”。

### 2.3 证据边界

目前没有可信的行业级数据能说明生产环境中代码围栏、截断、Schema 漂移各占多少。现有证据来自厂商文档、受控基准、问卷和 GitHub issue 个案。因此：

- README 不写“X% 的 LLM JSON 是坏的”这类数字；
- 只陈述可验证的失败模式和工具行为；
- 用真实形态的示例语料证明价值，而不是靠夸张统计。

已知且可验证的残余失败包括：拒绝回答、输出截断、Schema 合法但语义错误、业务规则不满足、工具调用参数错误、跨厂商 Schema 子集差异。厂商文档也明确要求应用层继续校验，不能把 structured outputs 当成正确性保证。

## 3. 目标用户与非目标用户

### 目标用户

- 已经在用 structured outputs、function calling、信息抽取或 Agent 工具调用的开发者；
- 手里有模型输出日志，想知道失败率和失败原因的人；
- 同时接多家模型厂商、本地模型或 OpenAI 兼容端点的人；
- 想在 CI 里检查 fixture、日志样本或 Schema 兼容性的人；
- 不想把日志上传到第三方平台的人。

### 非目标用户

- 全新、单厂商、在线应用：直接用厂商 structured outputs + Zod/Pydantic 就够了，README 应明说；
- 需要判断事实正确性的人：本工具只能检查结构和确定性契约，不能判断内容真假；
- 需要完整评测平台、追踪平台或 Prompt 管理的人：应使用 Promptfoo、Langfuse 等工具。

诚实写清“不适合谁”，本身就是差异化的一部分。

## 4. 产品原则

1. **本地优先**：默认零网络、零遥测、零 API Key、零上传。
2. **只读诊断**：默认不修改输入文件；修复输出到 stdout 或新文件。
3. **不静默改义**：宁可明确说“没检查”或“需要你确认”，也不静默通过、静默修复、静默联网。
4. **诊断优先于修复**：核心资产是稳定的失败分类和解释，不是把文本修到能 parse。
5. **核心与适配层分离**：provider、文件格式、报告格式都可替换，核心不依赖某一家厂商。
6. **公共契约版本化**：诊断代码、JSON 报告、退出码、CLI flag 都是公共 API。
7. **正确性优先于零依赖招牌**：不手写号称完整的 JSON Schema validator。
8. **范围克制**：不做模型调用、不做评测平台、不做托管服务、不做通用 JSON 编辑器。

## 5. 范围规划

### 5.1 MVP（v0.1）：证明诊断有用

MVP 只做一条最短但完整的路径：

- CLI + 静态浏览器演示，共用同一 core；
- 输入：原始文本、文件、stdin、JSON、JSONL；
- JSONL 可配置输出字段路径，并读取 model、finish/stop reason、Schema 版本等元数据；
- Schema：JSON Schema 2020-12 为主，兼容常见 draft-07；
- 提取：raw JSON、Markdown 代码围栏、散文中唯一 JSON 候选；多候选时报告歧义，不猜；
- 诊断：语法错误位置、重复 key、缺字段、类型错误、多余字段、enum、数值/长度/数组约束、format、截断/拒绝样输出；
- 修复：只自动做安全级修复，并展示 diff 和修复记录；
- 批量：JSONL 流式处理，输出通过率、失败分类、按路径聚合；
- 报告：终端、JSON、Markdown、GitHub Actions annotation 四种格式；
- CI：稳定退出码、失败率阈值、GitHub Actions 示例 workflow；
- 示例：8–12 个真实失败案例，浏览器一键运行，文档示例在 CI 中执行；
- 双语 README（英文为技术基准，简体中文保持核心内容一致）。

MVP 不做：账号、云同步、模型 API 调用、插件系统、完整 provider Schema 转换、托管服务。

### 5.2 v0.2 / v1：形成差异化

- Provider profiles：OpenAI strict、Anthropic strict、Gemini、MCP；
- `lint-schema`：提前发现 provider 不支持、忽略或不强制的约束；
- `convert-schema`：输出目标 provider 可用 Schema + 语义损失报告；
- Tool-call mode：校验 function arguments、MCP `structuredContent`；
- Provider envelope adapters：OpenAI、Anthropic、Gemini 响应与批量结果格式；
- Repair prompt 生成：把诊断转成可复制的重试提示，工具本身不调用模型；
- 基线报告 diff：对比两批日志的失败率和结构漂移；
- 声明式业务规则：字段比较、求和相等、条件必填、枚举一致性等有限不变量，用 JSON 配置表达；
- Standard Schema 输入适配，方便 Zod/Valibot/ArkType 用户导出 JSON Schema；
- 独立 GitHub Action（CLI 契约稳定后做薄封装）。

### 5.3 Later：有真实需求再做

- OpenAPI 3.0/3.1/3.2 adapter 与 dialect 转换；
- OpenTelemetry GenAI trace adapter；
- Streaming partial JSON 状态诊断；
- 多 validator 交叉校验；
- Schema drift 深度分析；
- MCP server 形态，让其他 Agent 调用 Doctor；
- VS Code 扩展；
- 插件系统（必须先有多个真实用例）。

### 5.4 明确不做

- 生成时封装、re-ask 重试循环；
- Prompt 评测、LLM-as-judge、红队；
- 通用 JSON 修复器克隆；
- 托管在线校验器（与隐私定位矛盾）；
- 从零实现完整 JSON Schema validator；
- 静默闭合截断、编造缺失必填值、不留痕删除多余字段；
- 宣称能判断语义或事实正确性；
- 执行用户提供的 JS/Zod/Pydantic 代码作为 Schema。

## 6. 用户体验设计

### 6.1 三十秒试用

```bash
npx llm-output-doctor check output.txt --schema schema.json
cat output.txt | npx llm-output-doctor check - --schema schema.json
npx llm-output-doctor check logs.jsonl --schema schema.json --input-field output
```

浏览器演示与 CLI 同等重要：粘贴输出和 Schema，或一键加载失败案例，立即看到诊断、安全修复、修复后 JSON 和等价 CLI 命令。演示必须纯本地计算，不存输入、不发网络请求、不把用户输入放进分享 URL。

2026-12-22 检查时，npm 上未发现 `llm-output-doctor` 包，GitHub 仓库名搜索也未发现同名仓库。发布前需再次确认；不要为了占名发布空包。

### 6.2 CLI 契约

- 人类可读报告为默认；`--format json|markdown|github` 输出机器/CI 报告；
- `--quiet` 只靠退出码；`--verbose` 显示解析后的路径和配置；`--debug` 才显示堆栈；
- `-` 表示 stdin/stdout；主输出走 stdout，警告和错误走 stderr；
- 非 TTY 时无颜色、无 spinner；尊重 `NO_COLOR`；
- MVP 无交互式 prompt，避免阻塞 CI 和 Agent；
- 未知 flag 给出拼写建议；
- 配置只接受 JSON，只通过显式 `--config` 加载，MVP 不做自动发现；
- 诊断顺序确定性排序，同一输入在不同机器上产生字节一致的 JSON 报告。

退出码建议：

| Code | 含义 |
|---:|---|
| 0 | 全部通过，或显式 repair 后结果校验通过 |
| 1 | 模型输出校验失败 |
| 2 | 用法、配置或 Schema 本身错误/不支持 |
| 3 | 资源超限、超时、pattern/format 未检查等 inconclusive |
| 4 | I/O 错误 |
| 70 | 内部错误 |

批处理不能在部分失败时返回 0。`check` 看原始输出是否有效；`repair` 只有修复结果校验通过才返回 0，报告始终记录原始状态和修复动作。

### 6.3 诊断长什么样

每条诊断回答六个问题：什么失败了、在哪里、期望什么、实际是什么、能否安全修复、下一步做什么。

诊断包含稳定代码、严重程度、JSON Pointer 路径（如 `/user/age`）、行列位置（如可得）、期望/实际类型、提示和修复安全性。默认不回显原始值，只给路径、类型、长度和类别，避免报告泄露敏感数据。

## 7. 技术架构

### 7.1 分层

```text
CLI / Browser / Library API
        │
        ▼
Input Adapters
  raw text | file | JSONL | provider envelope | tool call | MCP | OpenAPI | OTel
        │
        ▼
Case IR
  payloadText / payloadValue / schema / dialect / provider / completionState / provenance
        │
        ▼
Extraction & Parsing
  strict parse | fence/prose extraction | tolerant diagnosis | partial/stream state
        │
        ▼
Schema Registry & Dialect Layer
  detect $schema | normalize | bundle local refs | complexity metrics
        │
        ▼
Validator Engine Interface
  interpretive validator / Ajv differential / future engines
        │
        ▼
Provider Profiles
  openai-strict | anthropic-strict | gemini | mcp | openapi
        │
        ▼
Diagnostic IR
  stable codes | JSON Pointer paths | severity | evidence | repair safety
        │
        ▼
Repair Planner
  safe syntactic | explicit coercion | schema transform | repair prompt | no-repair
        │
        ▼
Renderers
  terminal | JSON report | Markdown | HTML | CI annotations | exit codes
```

核心不认识 GitHub、终端颜色或浏览器 API；报告器只消费 Diagnostic IR，不重新解析人类可读文本；provider 代码不进入核心。

### 7.2 必须稳定的内部契约

**Case IR**：adapter 把各家响应 envelope 统一成内部案例，包含 payload、Schema、dialect、目标 profile、完成状态（complete/truncated/refusal/streaming/unknown）和来源信息。完成状态必须是一等字段，否则截断、拒绝和普通语法错误会被混为一谈。

**Diagnostic IR**：公开报告带 `reportVersion`，每条诊断有稳定 code、severity、JSON Pointer、message、evidence、suggestion、repairSafety。绝不把某个 validator 的原始 error object 当长期公共 API。

**Validator Engine Interface**：校验引擎可替换，输入 Schema 与值，输出内部诊断。未来换引擎、支持新 JSON Schema draft、或在浏览器换 WASM 实现，都不需要重写产品。

**Provider Profile 是带版本的数据包**，不是散落在代码里的 if/else。每个 profile 记录 id、版本、核查日期、官方来源、关键字状态、结构规则、复杂度上限、转换规则和 fixture tests。厂商文档变化时只更新 profile 和测试。

### 7.3 语言与依赖决策

推荐：**TypeScript（strict）+ ESM + Node ≥ 20**，CLI 与浏览器演示共用 core。

理由：诊断模型和公共 API 复杂，类型能显著减少维护错误；目标用户大量在 TypeScript/Zod 生态。代价是需要构建步骤，应保持工具链极简，发布产物可直接运行，source map 和类型声明齐全。

依赖策略：

- extraction、parser、repair、report 等 core 逻辑自己写，尽量零运行时依赖；
- JSON Schema 校验使用一个成熟的解释型 validator 依赖（候选如 `@cfworker/json-schema`，无 eval、适合浏览器），放在 adapter 后面；
- Ajv 作为 devDependency 做 differential testing，也可作为“Schema 可信”场景的可选引擎；
- 对外诚实表述为“core 轻依赖、一个经审计的 validator 依赖”，不为零依赖招牌牺牲正确性；
- 若解释型 validator 在正确性、错误细节、包体积或维护状态上不达标，宁可明确声明支持的 Schema 子集并对不支持特性 fail closed，也不能静默忽略。

开发前先做一个短 spike，用官方 JSON Schema Test Suite 和真实失败语料验证候选 validator，再锁定选择。

### 7.4 仓库结构建议

```text
llm-output-doctor/
  src/
    core/          # Case IR、Diagnostic IR、提取、解析、修复规划
    validator/     # ValidatorEngine 接口与实现 adapter
    profiles/      # provider profile 数据包（v0.2 起）
    adapters/      # 输入格式 adapter
    reporters/     # terminal/json/markdown/github
    cli.ts
    index.ts       # library API
  demo/            # 浏览器演示（复用 core）
  examples/        # 失败案例语料，CI 中执行
  tests/
    fixtures/
    conformance/
    adversarial/
  docs/
  README.md
  README.zh-CN.md
```

## 8. 失败分类法（初稿）

稳定代码是产品资产，发布后只增不改义。初稿类别：

| 类别 | 示例代码 | 说明 |
|---|---|---|
| 提取 | `LLM_JSON_NOT_FOUND`、`LLM_JSON_AMBIGUOUS` | 找不到或有多个候选 JSON |
| 语法 | `LLM_JSON_SYNTAX`、`LLM_JSON_DUPLICATE_KEY`、`LLM_JSON_TRAILING_COMMA` | 含行列位置 |
| 完成状态 | `LLM_OUTPUT_TRUNCATED`、`LLM_OUTPUT_REFUSAL_LIKE`、`LLM_OUTPUT_EMPTY` | 结合 finish/stop reason 判断 |
| Schema | `SCHEMA_REQUIRED`、`SCHEMA_TYPE`、`SCHEMA_ENUM`、`SCHEMA_ADDITIONAL_PROPERTY` | 含 JSON Pointer 路径 |
| 约束 | `SCHEMA_RANGE`、`SCHEMA_LENGTH`、`SCHEMA_FORMAT`、`SCHEMA_PATTERN` | format/pattern 未检查时单独标注 |
| Schema 本身 | `SCHEMA_INVALID`、`SCHEMA_UNSUPPORTED_FEATURE`、`SCHEMA_UNKNOWN_KEYWORD` | fail closed，不静默忽略 |
| Provider | `PROFILE_KEYWORD_IGNORED`、`PROFILE_KEYWORD_REJECTED`、`PROFILE_NOT_ENFORCED` | v0.2 起 |
| 语义契约 | `RULE_FIELD_COMPARE`、`RULE_SUM_MISMATCH` | 声明式业务规则，v1 |
| 资源 | `RESOURCE_LIMIT`、`VALIDATION_INCONCLUSIVE` | 超限不是 pass，也不是普通 invalid |
| 修复 | `REPAIR_MARKDOWN_FENCE`、`REPAIR_TRAILING_COMMA` | 记录已应用/建议的修复 |

## 9. 提取与修复分级

| 级别 | 例子 | 默认行为 |
|---|---|---|
| L0 提取 | 去代码围栏、提取唯一 JSON 候选 | 可自动，记录原文 span |
| L1 语法 | 尾随逗号、注释、单引号、智能引号 | 建议修复；批量需显式开启 |
| L2 语义但有依据 | `"42"`→`42`、enum 大小写、删除多余字段、填 Schema default | 逐规则 opt-in，永不默认 |
| L3 发明内容 | 补缺失必填、猜 enum、闭合截断、填 `null` | 永不自动，只生成 repair prompt 或建议 |

硬规则：

- 原始输入永不原地修改；`--write` 必须显式，拒绝覆盖输入本身；
- 每条修复记录 ruleId、path、脱敏 before/after 摘要、理由、定性置信度、可逆性和是否已应用；
- 多个候选或多种等价修复时报告歧义，不替用户选；
- 修复后重新 parse + validate；修复必须 idempotent；
- 修复计划用结构化操作表达，便于审计、回滚和测试；
- repair prompt 把原始输出视为不可信数据并分隔，默认不含 secret/PII 原值，工具永不自动发送给模型。

## 10. 跨厂商 Schema 兼容性

核心判断：**合法 JSON Schema ≠ provider 能强制执行 ≠ 输出语义正确。** 工具应同时给出四层结论：语法、Schema、provider contract、语义/业务。

已知差异（开发 profile 时以官方文档为准并标注核查日期）：

- **OpenAI strict**：根节点必须 object、所有字段 required（可选=required+nullable）、每层 `additionalProperties: false`、不支持 `allOf`/`not`/`if-then-else` 等，有规模上限，不支持的 Schema 直接报错；
- **Anthropic strict**：`additionalProperties` 必须为 `false`、不支持递归/`oneOf`/数值约束，`minLength`/`maxLength` 接受但不强制，pattern 只支持有限正则特性，有 grammar 复杂度上限；
- **Gemini**：只支持子集，多个关键字会被剥离并静默忽略，`allOf` 被忽略，`oneOf` 退化为 `anyOf`，Schema 过大过深会被拒绝；
- **MCP**：tool `inputSchema`/`outputSchema` 以 JSON Schema 2020-12 为方向，`structuredContent` 需校验，外部 `$ref` 不应自动抓取；
- **OpenAPI**：3.1/3.2 与 2020-12 对齐，3.0 是旧方言，adapter 必须区分。

因此 profile 必须区分四种状态：`enforced`、`accepted-not-enforced`、`rejected`、`ignored`，外加 SDK 改写（`transformed`）。转换 Schema 时必须生成语义损失报告，例如 optional 改 required+nullable 会改变下游数据形态。

内部 canonical dialect 使用 JSON Schema 2020-12；每份输入 Schema 保存原始内容、声明的 `$schema`、推断 dialect、来源和转换记录。未知关键字报告 warning，自定义扩展使用 `x-` 前缀。核心支持任意 JSON 根值，不假设永远是 object。

## 11. 安全设计

定位：**本地、离线、只读诊断；修复永远显式且可审计。** LLM 输出、JSON Schema、JSONL 日志、仓库 config 全部按不可信输入处理。

### 11.1 资源上限

先限流再解析，超限返回明确诊断，不能挂死、爆内存或截断后宣称通过。MVP 默认值（可配置但有硬上限）包括：单输出 10 MiB、Schema 1 MiB、JSONL 单行 1 MiB、嵌套深度 100、诊断数量上限、修复操作上限、单记录时间预算。浏览器版更低。JSONL 流式读取，逐行限长。

### 11.2 不可信 JSON

- 需要自己的 tolerant scanner/parser，保留 span、行列、原始 number lexeme、重复 key；
- 重复 key 默认 error，不自动选 first/last；
- 超大整数、`1e400`、`-0` 等给精度/溢出警告，金额和 ID 不只靠 JS `number`；
- 不静默做 Unicode normalization；报告非法 UTF-8、BOM、控制字符、bidi override；
- 终端、Markdown、HTML、CSV、GitHub annotation 输出分别转义，防注入；
- 防 prototype pollution：字典用 `Map`/null-prototype，永不 deep-merge 不可信对象，修复路径用结构化 segment 并拒绝危险路径段。

### 11.3 不可信 Schema

- `$ref` 默认只允许文档内引用；禁止自动抓取 `http:`/`https:`/`file:` 和相对路径，防 SSRF 和展开爆炸；外部 Schema 只能由用户显式以本地文件提供；
- 组合关键字和递归引用可能指数爆炸：预扫描深度/节点/分支，校验带步数预算和 memoization，超限结果是 inconclusive；
- `pattern`/`patternProperties` 有 ReDoS 风险：限制长度，在可终止 Worker 中执行并超时，或明确报告 `PATTERN_NOT_CHECKED`；未检查不能算无条件 pass；
- `format` 区分 annotation 与 assertion，未实现的 format 必须报告未检查；
- 不把用户 Schema 当可信代码无预算编译；关闭 validator 的 mutating options（如自动删字段、填 default、强制转换），修复只由自己的 planner 生成。

### 11.4 隐私与脱敏

- 默认报告不含原始值，只含路径、类型、长度、类别；
- `--show-values` 显式开启后仍做 key 名和 pattern 脱敏（authorization、password、token、api_key、邮箱、手机号等）；
- 明确说明脱敏是 safety net，不是保证；
- 浏览器版不存输入、不发网络、不把输入放进 URL；
- CI annotation 和 artifact 默认脱敏、截断、限量，并转义 workflow command，防止不可信输出注入 CI 日志；
- 无遥测、无 analytics、无 update check。以后若考虑遥测也必须 opt-in，但对本产品大概率不值得。

### 11.5 配置、插件与供应链

- MVP 无 JS plugin、无 JS config；config 只接受 JSON 并严格校验，未知 key 报错；
- config 不能放宽资源上限、脱敏和本地 `$ref` 限制，放宽只能靠命令行显式参数；
- 后期 plugin 定义为与依赖同等信任的代码，显式启用、版本锁定，不宣称 `node:vm` 是沙箱；
- npm trusted publishing（OIDC）+ provenance，不用长期 token；`files` allowlist 防误发文件；
- GitHub Actions 最小权限、第三方 Action pin 到 commit SHA、不用 `pull_request_target` 跑 PR 代码；
- lockfile 入库、frozen install、Dependabot、CodeQL、OpenSSF Scorecard、`SECURITY.md`；
- 每 release 附 SBOM 和人工 release notes；新增运行时依赖需说明理由、维护状态和许可证。

## 12. 可靠性与测试策略

对 doctor 类工具，误诊比少功能更伤信誉。必须有：

1. **Golden tests**：典型失败语料断言诊断 code、path、span、修复计划和退出码，不只断言快照文本；
2. **JSON Schema conformance**：固定 commit 的官方 Test Suite，跳过项必须列明原因；
3. **Differential testing**：用 Ajv 对支持子集对照，不一致时以规范和 test suite 为准并记录；
4. **Property-based testing**：parser 不崩溃、修复 idempotent、修复后可 parse、脱敏 canary 不出现、确定性输出一致；
5. **Fuzzing**：extractor、tolerant parser、JSONL reader、repair planner；崩溃、超时、内存暴涨都算 bug；
6. **Adversarial corpus**：深嵌套、超长行、重复 key、超大整数、`__proto__` 路径、远程 `$ref`、组合爆炸 Schema、evil pattern、终端/HTML/workflow 注入、secret canary；
7. **性能预算测试**：每个 adversarial fixture 有时间和内存上限；
8. **跨平台 CLI 测试**：Windows 路径、CRLF、BOM、stdin、SIGPIPE、退出码；
9. **发布包 smoke test**：`npm pack` 后在干净目录安装 tarball 并运行示例；
10. **文档示例进 CI**：README 和 examples 的命令真实执行，防止文档漂移；
11. **浏览器演示无障碍检查**：键盘操作、焦点可见、错误不只靠颜色、移动端和 200% 缩放可用。

版本策略：SemVer，`0.x` 阶段直到 CLI、JSON 报告、诊断代码和 library API 经真实用户验证。JSON 报告有独立 `reportVersion`。破坏性变更写迁移说明，flag 和报告字段先弃用警告再移除。

## 13. 传播与采用设计

采用取决于四件事：30 秒能试、敢用在敏感日志上、像个正经开发者工具、范围窄。

- README 首屏回答：是什么、给谁、失败长什么样、浏览器怎么试、一行命令怎么跑、数据会不会上传；
- 定位句在 GitHub 描述、npm 描述、README、演示标题和发布帖中保持一致；
- GitHub topics 使用准确词：`llm`、`structured-output`、`json-schema`、`cli`、`developer-tools`、`validation`、`ai`、`nodejs`、`github-actions`；provider 名只在真有 adapter/示例时加；
- 贡献路径以“脱敏失败样本”为核心：原始输出（脱敏）+ Schema + 期望诊断 + 修复是否安全；每个新失败模式必须带 fixture 和测试；
- 发布前找 5–10 位目标用户做干净机器测试，测 time-to-first-diagnosis，先修上手摩擦再求流量；
- 发布渠道分阶段：软发布 → Show HN → 失败分类法技术文章 → 细分社区 → 中文开发者渠道；遵守各社区自推广规则，不刷量；
- 指标看真实使用：外部 issue、脱敏样本贡献、真实仓库/CI 采用、重复问题暴露的文档缺口；star 只是注意力指标，不是成功本身；
- 早期成功标准示例：10 位开发者完成真实诊断、5 位给实质反馈、3 个仓库在 CI 中使用、收到外部失败 fixture、无严重安全/隐私意外。

维护边界写进仓库：`LICENSE`（MIT）、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`、issue/PR 模板、明确 non-goals。说明业余维护、安全报告优先、功能请求可能因范围被拒。不加 CLA，不强制外部贡献者用 Conventional Commits。

## 14. 开发路线与验收标准

### 阶段 0：设计冻结与 spike

- 确认本方案的定位、MVP 范围和技术决策；
- validator spike：官方 test suite 通过情况、错误细节、包体积、浏览器兼容、维护状态；
- 用多模型批量生成的真实形态日志验证失败分类法；
- 验收：选定 validator 并记录理由；分类法能覆盖样本且无大量“其他”。

### 阶段 1：Core

- Case IR、Diagnostic IR、extraction、tolerant parser、validator adapter、repair planner；
- 验收：golden/adversarial/property tests 通过；安全修复 idempotent；不支持的 Schema 特性 fail closed。

### 阶段 2：CLI 与报告

- check/repair 命令、stdin、JSONL 批量、终端/JSON/Markdown/GitHub 报告、退出码；
- 验收：跨平台 CLI 测试通过；确定性报告；CI 示例 workflow 可运行。

### 阶段 3：浏览器演示与文档

- 纯本地演示、失败案例库、双语 README、examples 进 CI；
- 验收：无网络请求、无输入持久化、无障碍检查通过；新用户 30 秒内完成第一次诊断。

### 阶段 4：硬化与发布

- fuzz、性能预算、供应链设置、trusted publishing、release notes；
- 5–10 位目标用户试用并修复摩擦；
- 验收：发布包 smoke test 通过；已知限制公开；安全与隐私承诺可验证。

### 阶段 5：v0.2 差异化

- provider profiles、lint-schema、convert-schema、tool-call mode、repair prompt、基线 diff；
- 验收：每个 profile 有官方来源、核查日期和 fixture；转换必带语义损失报告。

## 15. 主要风险与应对

| 风险 | 应对 |
|---|---|
| 厂商 strict 模式消灭语法失败 | 主定位放在离线批量、分类聚合、跨厂商兼容和语义契约，不靠修围栏生存 |
| Promptfoo 扩展覆盖 | 保持轻量、离线、脱敏、修复分级和漂移对比，不做评测平台 |
| Provider profile 过期 | profile 数据化、带版本和来源、fixture 驱动更新，明确标注核查日期 |
| Validator 选错或停更 | adapter 隔离、conformance gate、differential testing，可替换引擎 |
| 自动修复制造假数据 | 四级修复、默认只诊断、语义修复 opt-in、发明内容永不自动 |
| 恶意 Schema/日志打挂工具 | 资源上限、本地 `$ref`、Worker 超时、adversarial corpus |
| 报告泄露敏感数据 | 默认脱敏、CI 转义限量、浏览器不存不传 |
| 范围膨胀拖垮维护 | non-goals 公开、插件和平台功能延后、每个功能问维护成本 |
| 没人用 | 先找真实用户验证日志导入和分类法，再投入传播；README 明说不适合谁 |

## 16. 待小熊确认的决策

1. 是否接受定位收窄为“离线批量诊断 + CI + 跨厂商兼容”，而不是通用修复/校验工具？
2. 是否接受 TypeScript + 一个成熟 validator 依赖，放弃纯零依赖招牌换正确性？
3. MVP 是否包含 JSONL 批量模式？（建议包含，这是差异化核心，哪怕先做基础聚合。）
4. Provider 兼容性检查放 v0.1 的静态警告子集，还是 v0.2 完整做？（建议 v0.2，MVP 先证明诊断闭环。）
5. 浏览器演示是否与 CLI 同步发布？（建议同步，它是最高杠杆的试用入口。）

确认后下一步：建 GitHub 仓库骨架、写 validator spike、定 Diagnostic IR 和失败语料，再开始 core 开发。

## 17. 主要来源

- OpenAI Structured Outputs：https://developers.openai.com/api/docs/guides/structured-outputs
- Anthropic Structured Outputs schema rules：https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
- Google Gemini Structured Output：https://aistudio.google.com/docs/structured-output?lang=web
- JSON Schema Draft 2020-12：https://json-schema.org/draft/2020-12
- JSON Schema Test Suite：https://github.com/json-schema-org/JSON-Schema-Test-Suite
- MCP Tools specification：https://modelcontextprotocol.io/specification/2025-11-25/server/tools
- Ajv Security：https://ajv.js.org/security.html
- Instructor：https://github.com/567-labs/instructor
- Guardrails AI：https://github.com/guardrails-ai/guardrails
- jsonrepair：https://github.com/josdejong/jsonrepair
- Promptfoo：https://github.com/promptfoo/promptfoo
- Command Line Interface Guidelines：https://clig.dev/
- npm Trusted Publishers：https://docs.npmjs.com/trusted-publishers/
- Open Source Guides：https://opensource.guide/starting-a-project/
