# Using the Fundlix CLI / 使用 Fundlix 命令行

Choose what you want to do first. The npm package is a terminal client, not a hosted service. These examples use bundled fictional inputs; none needs an account or a model key. The initial npm download needs internet access.

先选问题，再选命令。这个包是本地终端客户端，不是托管服务。下面三个例子使用随包的虚构输入，不用账号或模型密钥；首次从 npm 获取软件需要联网。

## Get the CLI / 准备环境

See the [package installation guide](../packages/cli/README.md) for supported Node versions and the version-pinned install command. Run `fundlix --version` once installed. Keep this version with any example you share; do not substitute the web application's version.

按[包安装指南](../packages/cli/README.md)选 Node 版本，安装后用 `fundlix --version` 记录客户端版本。应用部署和 npm 可以分别发版。

## Pick a question / 按问题选示例

| Question / 问题 | Command / 命令 | What to look for / 读哪个结果 |
| --- | --- | --- |
| How long can I take off work? / 转型空窗能留几个月？ | `fundlix demo --case career-break` | `maxMonths` is 4. At month 5 the cash floor still holds but the missed retirement deposits exceed the limit. / 4 个月；第 5 个月超的是养老停存额度。 |
| What if I skip one year of saving? / 首年停存会怎样？ | `fundlix demo --case retirement-pause` | `extraGapCents` is 3600000 (CNY 36,000). The fixture assumes zero return and inflation. / 缺口多 3.6 万元，金额字段以分计；示例假设零收益、零通胀。 |
| Can I reopen an observation later? / 能否回看同一条观测记录？ | `fundlix data`, then `fundlix read RUN_ID` | Use the actual `runId` from the first command in the same directory. This is a saved synthetic observation, not a refreshed quote. / 把输出的 ID 代入第二条命令，在同一目录回读；不是查实时行情。 |

The two planning examples print JSON without saving a Run. Use the observation workflow if you need a saved result; it uses the optional Data package. If your installation omitted optional dependencies, follow the [package guide](../packages/cli/README.md) to reinstall the same version with Data.

前两个试算直接输出 JSON，不生成可回读的 Run。第三个例子才会保存记录，并使用可选的 Data 包。可用 `fundlix demo --list` 查看当前安装版本自带的全部示例。

## Bring your own material / 换成自己的资料

Start with [your first local PDF](research-cli-start.md#first-pdf) to register a trusted text-layer file, inspect the selection digest and reopen the queued Run. Registering it does not request a model answer. For available research commands and optional answer export, see the [package reference](../packages/cli/README.md).

从[第一份本地 PDF](research-cli-start.md#first-pdf)开始，登记一份有文本层的可信文件，查看选择摘要并重新打开任务。登记不等于已得到模型回答；不用先接入 Eval。
