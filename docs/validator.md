# Validator 选型验证报告

日期：2026-12-22
候选：Ajv 8.20.0 (+ajv-formats 3.0.1)、@cfworker/json-schema 4.1.9、@hyperjump/json-schema 1.18.1
（另调研 json-schema-library、@exodus/schemasafe：前者 2026 年有 prototype pollution CVE 且体积大，后者停滞 3 年，均排除。）

## 官方测试套件实测（JSON Schema Test Suite，2020-12 适用用例）

口径：只跑 2020-12 适用的用例；排除 format-* 文件（2020-12 中 format 默认是 annotation）、
legacy 文件、optional/proposals，以及一切需要外部/远程 schema 的用例（本产品永不 fetch，
这类 schema 会在 lint 层被拒绝）。共 1,132 个测试。

| 引擎 | 通过 | 失败（判定错误） | 报错 | 主要问题 |
|---|---:|---:|---:|---|
| @cfworker/json-schema | **1,126 (99.47%)** | 4 | 2 | 全部集中在 $dynamicRef/$dynamicAnchor（不支持） |
| @hyperjump/json-schema | 1,110 (98.06%) | **0** | 22 | 布尔 schema 无法判定 dialect（18）、file: URI $id（4），均为 adapter 可绕开的问题 |
| Ajv | 1,097 (96.91%) | 27 | 8 | $dynamicRef 部分支持且有爆栈用例、unevaluatedItems 多个判定错误、__proto__/constructor 等 required 判定错误、空 enum 编译抛错 |

## 错误质量（同一坏样本，7 个真实问题）

- Ajv：7 条错误，带 instancePath/keyword/params/message，质量最佳。
- cfworker：14 条，含 applicator 父级汇总错误（properties/items）和 additionalProperties
  的一条冗余 "false boolean schema"；无 params，但 keywordLocation 可回溯 schema 取约束值。
  adapter 需过滤汇总错误并合成 params。
- Hyperjump：详细输出是 Experimental API，无 params/message。

## 性能与体积

- 20,000 次典型对象校验：Ajv 6ms（代码生成），cfworker 205ms（解释型）。
  批量日志场景下 cfworker 约 10 万条/秒量级，足够；瓶颈不在校验。
- 浏览器 bundle（esbuild minify+gzip）：cfworker **6.4 kB**，Ajv+formats 44 kB，
  Hyperjump 默认入口无法直接 bundle（依赖 Node 内置模块，需额外配置）。
- 深嵌套 500 层实例：Ajv 正常，cfworker 栈溢出抛错。我们的解析器已有深度上限，
  adapter 层再加 schema 深度/错误条数上限即可覆盖；抛错必须被捕获转成 inconclusive 诊断。

## 安全与契合度

- Ajv：运行时 `new Function` 代码生成，严格 CSP 浏览器环境直接不可用；官方明确警告
  不可信 schema 按代码同等可信处理。与"不可信 schema + 浏览器演示"定位冲突。
- Hyperjump：规范最完整（0 判定错误），但默认会 fetch http/https/file 的未知 $ref
  （必须逐个移除 scheme plugin）、全局 registry 状态、async API、详细错误非稳定 API。
- cfworker：解释型零依赖、同步 API、没有任何 fetch 机制（未解析引用直接报错）、
  draft-07 与 2020-12 齐全、维护活跃（2026-12-17 发布）、约 1780 万/周下载。
  缺口：$dynamicRef/$vocabulary/未知 format/未知关键字静默忽略——由我们自己的
  schema lint 层 fail-closed，与现有 subset validator 的语义一致。

## 结论与建议

**主引擎选 @cfworker/json-schema，Ajv 仅作 devDependency 差分测试 oracle，Hyperjump 为备选。**

集成时 adapter 必须补四件事：
1. Fail-closed 预检：$dynamicRef、$dynamicAnchor、$vocabulary、未知 format、
   未知关键字 → SCHEMA_UNSUPPORTED_FEATURE / SCHEMA_FEATURE_NOT_CHECKED，不静默放行。
2. 错误清洗：过滤 applicator 汇总错误与冗余 false-schema 错误；用 keywordLocation
   回溯 schema 合成 params（required 缺失字段、enum allowedValues、type 期望类型等），
   映射到稳定的 Diagnostic IR，不暴露第三方原始错误对象。
3. 资源上限：schema/实例深度与大小、错误条数上限；引擎抛错捕获为 inconclusive。
4. 差分测试：同一语料同时跑 cfworker 与 Ajv，判定不一致时在测试中显式记录原因
   （已知差异：$dynamicRef、unevaluatedItems 边界、__proto__ required）。

若未来真实语料出现 $dynamicRef 需求，再评估切换 Hyperjump（届时移除全部
scheme plugin 并隔离 registry）。
