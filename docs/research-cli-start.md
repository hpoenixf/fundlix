# Fundlix: offline or live CLI

## 快速开始

**Your own PDF / 自己的 PDF：** [Inspect one local file before live submission / 先离线核对一份文件](#first-pdf).

**离线试用，不用 Key：** `npm run agent -- --case document-compare` 运行内置案例。旧的演示 `--live` 仍然拒绝真实请求。

**发一个真实问题：** 先用已获授权的 OpenAI 账户，通过现有环境配置或密钥管理器提供 `ETF_OPENAI_API_KEY`。不要把 Key 贴进题目、命令参数、配置或 Git。请选择当前 API Project 有权访问的模型。公开示例固定为 [GPT-5.4 mini 的 Responses 快照](https://developers.openai.com/api/docs/models/gpt-5.4-mini)；公开文档不保证你的 Key 有权限。如果使用 PostgreSQL，请沿用[已有配置](hosted-project-postgres.md)。

```sh
npm run research -- project init --project ./runs/real-cli --config fixtures/research-cli-live-public-model.json
printf '%s\n' '用一句话说说假设与结论有什么区别。' > question.txt
npm run research -- run ask --project ./runs/real-cli --run live-first --question question.txt \
  --approve-provider --approve-data --approve-cost
```

如果要自定义，复制示例 JSON 到自己的配置目录，不写 Key。允许的两组配置是：

| 项目类型                       | `openAIResponsesProfile` | `gateway.model`           |
| ------------------------------ | ------------------------ | ------------------------- |
| 公开快照（新建项目显式选用）   | `text-only-pinned@1`     | `gpt-5.4-mini-2026-03-17` |
| Astra 验收（新建项目显式选用） | `text-only-astra@1`      | `gpt-6.3-astra`           |

Astra 使用官方模型 ID，不声称锁定不可变快照；使用 `fixtures/research-cli-live-astra.json`，要求现有获授权的 API 项目本身有模型权限。CLI 校验响应的模型 ID 与该路线一致，不能使用 Terra 或其他模型替代。
| 原有 Terra 入口 | `text-only@1` | `gpt-6.1-terra` |

保留官方 Responses 地址与 `ETF_OPENAI_API_KEY` 变量名。最稳妥的是在 [OpenAI Platform](https://platform.openai.com/) 选中同一个 API Project，确认它有此快照的权限；文档列出模型与当前账户能调用是两回事。若服务商拒绝，先查看并保留原 Run，不会退回别的模型。固定快照必须与响应的模型 ID 完全一致，不能改成短别名。

项目只初始化一次。若不确定真实 CLI 有没有拿到配置，可选：在同一执行身份下运行 `npm run research -- run preflight --project ./runs/real-cli`：它不发题、不创建 Run、不访问模型，也不会显示 Key。通过只表示本机 Project 与绑定的格式符合要求，不代表账户有模型权限。普通终端不会继承 Workbench 登录或服务进程的密钥。三个参数分别同意使用配置中的提供方、发出这道题以及最多一次受限模型请求。不传 PDF、不启工具、不回落到假答案；用量没返回就视为未知，不记成零。失败或超时后别换 ID 重试同一问，先用 `run inspect` 和 `run report` 查看原 Run（不调用模型）。

**使用预构建的 Linux 归档：** 在解包后的根目录运行 `npm run research -- --help`。沿用上文随包配置时，将路径改为 `dist/fixtures/research-cli-live-public-model.json`。有自己的现金流输入文件时，可执行 `npm run wealth:cashfloor -- --input FILE --json`，不需要模型或数据库。

## English

`npm run agent -- --case document-compare` uses a fixture and needs no key. The commands above use one explicit [GPT-5.4 mini Responses snapshot](https://developers.openai.com/api/docs/models/gpt-5.4-mini) on a new text-only Project. Use the exact model from the table; choose it only if the same provider project/key can access it. The existing Terra profile is unchanged. Use your own authorized `ETF_OPENAI_API_KEY` through the environment or a secret manager, not in a question, argument, configuration file or Git. The three flags explicitly authorize the provider, the question data and one bounded request. A failed or ambiguous request never falls back to a fixture. Inspect or reopen the same Run instead of submitting it again. The existing explicit `run submit` / `run work` workflow is unchanged.

**Using the prebuilt Linux archive:** Run `npm run research -- --help` from the extracted directory. For the bundled configuration above, use `dist/fixtures/research-cli-live-public-model.json`. To run a cash-floor calculation from your own input file, use `npm run wealth:cashfloor -- --input FILE --json`. It needs no model or database.

<a id="first-pdf"></a>
### First PDF without a key / 首份 PDF 先不发请求

You can register one trusted, text-layer PDF from an **empty directory** with the published npm CLI. No source checkout, server, Docker, PostgreSQL or model key. The online installation downloads software; the rehearsal afterward reads local files and does not dispatch a model. It produces a queued Run, **not a research answer**.

在空目录安装下列固定版本即可；不用下载整套 Linux 归档。安装和获取合成样本需要联网，但选文件、排队和回读都是本地操作。演练不会给出基金结论、生成报告或验证发行方身份。

```sh
npm install --ignore-scripts --omit=optional --no-audit --no-fund --save-exact @fundlix/cli@2.0.2
cli() { ./node_modules/.bin/fundlix research "$@"; }
```

Pick **one** trusted local PDF and set `PDF` to its path (not a folder, URL or glob). For a reproducible public example, use this fictional Orion document. / 自己的可信文件只需设定 `PDF` 路径，不要上传。也可以用下面的合成样例，先核对文件字节：

```sh
curl -fsSL 'https://raw.githubusercontent.com/hpoenixf/fundlix/1e97941ac407b553351dd5ded198ec7cadec2584/fixtures/financial-report/orion-fy2025.pdf' -o orion.pdf &&
  node -e 'const b=require("node:fs").readFileSync("orion.pdf");if(require("node:crypto").hash("sha256",b)!=="03ca994eb0da2af67e49fcee1fa15aea639efb0c7b8fe803128361727999d0c0")throw Error("Unexpected PDF bytes")' &&
  PDF="$PWD/orion.pdf"
```

**Already using the verified [v2.0.4 Linux x64 archive](https://github.com/hpoenixf/fundlix/releases/tag/v2.0.4)?** Skip the install and download. From its extracted root with Node 26.15.1, set `cli() { node dist/src/research-cli.mjs "$@"; }` and `PDF="$PWD/dist/fixtures/financial-report/orion-fy2025.pdf"`. Both routes use the same steps below. / 已有校验过的归档可直接走同一套演练，不需要再安装 npm 包。

```sh
(
  set -eu
  umask 077
  mkdir first-pdf
  cp "${PDF:?Set PDF to one trusted local file}" first-pdf/source.pdf
  printf '%s\n' '["first-pdf/source.pdf"]' > first-pdf/files.json
  printf '%s\n' 'What is disclosed? Cite the physical PDF page. If undisclosed, say so.' > first-pdf/question.txt
  cat > first-pdf/config.json <<'JSON'
{"schemaVersion":"research-project@1","gateway":{"mode":"fixture","provider":"fixture","protocol":"fixture@1","model":"offline"},"capabilities":["report","pdf"],"limits":{"maxRounds":20,"maxTools":32,"timeoutMs":300000,"model":24,"tool":40}}
JSON
  cli project init --project first-pdf/project --config first-pdf/config.json
  cli source import --project first-pdf/project --files first-pdf/files.json > first-pdf/import.json
  manifest=$(node -p 'require("./first-pdf/import.json").manifestSha256')
  cli source list --project first-pdf/project --manifest "$manifest" > first-pdf/list.json
  cli run submit --project first-pdf/project --run pdf-dry --question first-pdf/question.txt --manifest "$manifest"
  cli run inspect --project first-pdf/project --run pdf-dry > first-pdf/inspect.json
  node - <<'JS'
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const read = name => JSON.parse(readFileSync('first-pdf/' + name));
const { manifestSha256, manifest: { files } } = read('list.json');
const run = read('inspect.json');
assert.equal(files.length, 1);
assert.equal(files[0].kind, 'pdf');
assert.equal(files[0].originalSha256, require('node:crypto').hash('sha256', readFileSync('first-pdf/source.pdf')));
assert.equal(manifestSha256, read('import.json').manifestSha256);
assert.equal(run.sourceManifestSha256, manifestSha256);
assert.equal(run.runId, 'pdf-dry');
assert.equal(run.phase, 'ready');
assert.equal(run.run.rootUsage.model, 0);
console.log('One local PDF bound to the queued Run; zero model calls. No answer yet.');
JS
)
```

Maintainer replay (Linux, Node 24.24.0, published `@fundlix/cli@2.0.2`, optional Data omitted): one original PDF, a matching manifest in a separate `run inspect` process, zero model calls. Reading a report at this point exited 1 with `PROJECT_REPORT_NOT_READY`. This is not an independent-user timing or a live PDF-answer test. / 这是实际 npm 安装包的本地回放，不是初访用户五分钟完成研究的证据。

The list must show exactly one `pdf` and its `originalSha256`. The manifest hash identifies the frozen selection, not the issuer. `run inspect` should show the same `sourceManifestSha256` and `rootUsage.model: 0`; `ready` is not answered. A second PDF is rejected (`PROJECT_SOURCE_LIMIT_PDFS`). Running `work` on this offline project refuses (`CLI_LIVE_WORK_REQUIRED`); attempting to read a report now returns `PROJECT_REPORT_NOT_READY`. / 清单应只列出一份 PDF 和原文件摘要；清单摘要绑定所选文件，不验证发行方身份。检查 Run 上的 `sourceManifestSha256` 一致、模型用量为 0；`ready` 不是已作答。两份 PDF 会被拒绝；演练项目不能 `work`，此时也没有可读报告。

### Research the selected PDF / 用选定的 PDF 做真实研究

Stay in the same directory and keep the `cli` function from above. The npm and archive routes use the same commands below; no `src/` checkout is required. Edit `first-pdf/question.txt` to ask your own question, then set `LIVE_CONFIG` to your reviewed [full live configuration](research-project.md#run-with-an-authorized-real-provider), with capability `pdf`. Do not reuse the fixture configuration above. The text-only `fundlix ask` shortcut cannot attach a file. Use your existing authorized credential workflow; never put a key in the configuration or question.

仍在上面的目录，沿用已经定义好的 `cli` 函数，不需要源码。先将 `first-pdf/question.txt` 改为自己的问题，例如“这份报告的管理费率是多少？请给出物理页码”。将 `LIVE_CONFIG` 指向自己已审核并启用 `pdf` 的[真实配置](research-project.md#run-with-an-authorized-real-provider)，不要使用前面的演练配置；继续沿用已有密钥管理方式。

Prepare a new local project without submitting a task or calling a model. These commands reuse the single selected PDF, build its new project's immutable manifest, and show the provider/model, execution limits and original file digest. Inspect the question locally before proceeding. / 以下只做本地准备：新建项目、选定同一份 PDF、核对模型、调用限额、文件摘要和题目，不提交 Run、不调用模型。

```sh
(
  set -eu
  umask 077
  mkdir first-pdf/live
  cli project init --project first-pdf/live/project --config "${LIVE_CONFIG:?Set the reviewed live configuration path}"
  cli source import --project first-pdf/live/project --files first-pdf/files.json > first-pdf/live/import.json
  manifest=$(node -p 'require("./first-pdf/live/import.json").manifestSha256')
  cli project inspect --project first-pdf/live/project
  cli source list --project first-pdf/live/project --manifest "$manifest"
  cat first-pdf/question.txt
)
```

Only if you explicitly approve the configured provider/model, selected material and question, and the execution limits, run the next block. Counts and time limits are not a currency cap: review your provider's pricing first. `run submit` records the approved task and requires a persisted report artifact; `run work` can send its first model request. / 确认模型与提供方、所选文件和题目、执行次数及时长以及实际计费后，才运行下一段。次数不是金额上限。`run submit` 登记授权任务并要求保留报告，`run work` 才可能发出模型请求。

```sh
(
  set -eu
  manifest=$(node -p 'require("./first-pdf/live/import.json").manifestSha256')
  cli run submit --project first-pdf/live/project --run pdf-first --question first-pdf/question.txt --manifest "$manifest" --report-delivery artifact-required@1 --approve-provider --approve-data --approve-cost
  cli run work --project first-pdf/live/project --run pdf-first
)
```

Use the same Run ID after success or failure, without sending the question again. The following reads its state and published result; the final command opens the saved artifact on loopback only (open the printed `origin` in your browser, then follow the original PDF-page citation). An unready or absent report is not an answer. Stop the reader with Ctrl-C when finished. / 无论成功、超时或结果未知，都先查同一 Run，不换编号重发。最后一条命令在有已发布报告时开启本地只读页面，打开输出中的 `origin`，点引用核对原 PDF 页码；未发布报告时会明确拒绝。看完按 Ctrl-C 关闭读回页面。

```sh
cli run inspect --project first-pdf/live/project --run pdf-first
cli run report --project first-pdf/live/project --run pdf-first
cli report serve --project first-pdf/live/project --run pdf-first --port 0
```

These are the existing live research commands, not evidence of a completed live PDF answer or a five-minute first-use test. Scans require the separate [selected-page image flow](selected-pdf-page.md). / 这里复用已有真实研究入口，不代表已完成真实 PDF 问答或初访五分钟实测。扫描件使用单独的[单页图像流程](selected-pdf-page.md)。

### 原答发布后自动交给 Fundlix Eval（可选）

在 [Fundlix Eval](https://github.com/hpoenixf/fundlix-eval) 中先为新的十题建立私有 v2 批次，并在独立终端运行 `node integrations/observe.mjs watch "$batch"`。使用清单中的 Run ID 与对应题面文件，在原来的 `run ask` 或 `run work` 命令末尾加 `--eval-batch "$batch"`。一旦有已发布原答，CLI 会原子写入清单对应的位置，由 Eval 单独评分；不等待评分，也不查用量。不要把报告目录提交到 Git。

这里的 `--eval-batch` 是可选的本地交接适配器，只读取预绑定的私有 `fundlix-cli-report-manifest@1` 并在其固定的 `reports/` 目录原子交接已发布原答。题目与评分版本必须是 1–40 位无前导零的正整数**字符串**；它们只是交接标识，Agent 不判断评分尺的含义或某个合法版本是否属于实际题包。换用独立 Eval 支持的新版评分尺，应使用新的、事先绑定的批次，并由 Eval 按该批次的冻结题包核验、评分，不能把旧回执改标成新版本。上面的 v2 observer 仍有自己的固定评测范围；交接成功不是评分通过，也不是发版资格。清单及已有原答的原始 JSON 不允许重复对象字段（包括转义后同名的字段）；拒绝时不改写已有文件。不启用此适配器时，Agent 无需安装 Eval 或启动 Eval 服务。

已经运行过的题不要重新提问。用下面的只读命令补交同一 Run 的原答：

```sh
npm run research -- run report --project "$project" --run "$run" --eval-batch "$batch"
```

目录须属于当前操作者且仅限本人访问，Run 和实际题面必须与发题前的清单一致。如转交失败，CLI 原答及其状态不变，原因写入 stderr。本入口不会启用在线 Judge。

**无需使用固定批次目录时：**在已授权的本机私有保存范围内，发题前记录可信的 caseId、题目与规则版本、Run ID 和实际题面摘要；使用不带 `--eval-batch` 的普通 `run report` 保存经核对、可导出的原答 JSON，由 [独立 Eval 原生报告适配器](https://github.com/hpoenixf/fundlix-eval/blob/main/docs/cli.zh-CN.md) 按其清单中指定的受限相对路径读取评分。当前带类型的发布记录须核对原文摘要和发布载荷；历史格式仍按原有核验能力判断，不补称已核验的载荷。保留实际捕获文件的摘要，不将脱敏或重写后的报告冒充原件。普通 `fundlix export` 输出仅答案评分格式，不携带原始报告、Run 和题面证据。以上离线路径均不授予额外权限、证明真实模型调用或替代正式发版门禁；Stage 原有固定批次布局不变。

Run `run preflight` under the same identity to check the environment binding before submitting a question. It creates no Run, makes no model request and cannot verify provider authorization or a key supplied through stdin.
