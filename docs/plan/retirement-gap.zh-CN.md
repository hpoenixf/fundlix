# 用 50 万元合成家庭核对养老金空档

这是 [#287](https://github.com/hpoenixf/fundlix/issues/287) 的离线计算切片。它不访问模型、数据库或真实账户，不预测法定养老金，不给收益保证。除明确的零回报和零通胀外，其他利率设定一律拒算。

```sh
node src/finance/planning/retirement-gap-cli.mts --example
node src/finance/planning/retirement-gap-cli.mts --example --pause-first-year
node --test test/retirement-gap.test.mjs
```

合成家庭有 50 万元现金，其中 32 万已留作应急和学费，养老本金从 18 万元起算。50 岁到 60 岁前每月末存 3,000 元，停工时预计 54 万元。60 岁开始每月生活费 8,000 元，65 岁开始每月领 3,000 元，试算到 70 岁前。前 60 个月需从资产提取 48 万，后 60 个月需要 30 万，停工时共需 78 万。按原方案缺 24 万；工作阶段需存 5,000 元/月，比当前假设多 2,000 元。原计划从停工后第 73 个月第一次不足。

只暂停前 12 个月的储蓄，假设那一年的生活费另有来源，停工时预计只剩 50.4 万元，缺 27.6 万元。差额 3.6 万元正是第 1–12 个月各少存 3,000 元。还剩 108 次储蓄时，最低月存额为 5,555.56 元。这个数字不是对用户储蓄能力的判断。

用 `--input FILE`（或 `--input -` 读取标准输入）可核对手填情景。示例输入格式：

```json
{
  "schemaVersion": "retirement-gap@1",
  "currency": "CNY",
  "annualNetReturnBps": 0,
  "annualInflationBps": 0,
  "currentAge": 50,
  "stopWorkAge": 60,
  "planThroughAge": 70,
  "availableRetirementPrincipal": "180000.00",
  "monthlySaving": "3000.00",
  "monthlySpending": "8000.00",
  "pension": { "kind": "specified", "startsAtAge": 65, "monthlyAmount": "3000.00" }
}
```

- 金额为人民币十进制字符串，最多两位小数。输出均为整分字符串；最低储蓄额向上取到分，不偷偷四舍五入。
- `planThroughAge` 不含该年龄第一月。每期养老金和生活费以同月合计；后续收入不能补回已经发生的缺口。若确认本次不计养老金，填 `"pension": { "kind": "excluded" }`。漏填不等于零。
- 当前已达到停工年龄时从当前年龄试算，只报告能覆盖多少个月、哪月首次不足，不反推不存在的月供。不推断试算截止后的资金。
- 暂停储蓄可指定 `"savingPause": { "firstMonth": 1, "lastMonth": 12, "livingCostsFundedSeparately": true }`；月份以计算开始计数，包含两端。需另外核对生活费，不自动调减本金。
- 这个切片不引入多成员、不同阶段生活开支、非零回报或通胀、持久方案、工作台与跨城数据。

## 先看规则，再确认这份合成试算

如果想把这次示例的输入和规则版本留给以后核对，在仓库根目录运行三步。命令只接受内置合成方案（`baseline` 或 `pause-first-year`），不读取账户、不发起模型请求，不写工作台或账本。

```sh
node src/finance/planning/retirement-review-cli.mts preview pause-first-year > preview.json
# 打开 preview.json，核对样例来源、输入、规则和访谈说明，复制其中的 previewSha256。
node src/finance/planning/retirement-review-cli.mts confirm preview.json --approve '<刚核对的 previewSha256>' > receipt.json
# 一并保留 receiptSha256，重开时使用之前记下的值，不从待核文件里重新取值。
node src/finance/planning/retirement-review-cli.mts read receipt.json --sha256 '<此前记下的 receiptSha256>'
```

预览不会执行试算。确认时只执行仓库内置、源码摘要已核对的退休计算；同一个预览会生成相同回执。回执分开记录计算版本和人生问法的修订，也保留合成数据来源及 12 个月停存的结果摘要。预览生成后若换了问法、算式或样例，请重新查看并确认。停用该包后不能新建或确认，但已保存的原回执仍可读。

重开只显示原记录，不用现有规则替算。它会告诉你本机计算规则与旧记录相同、已更换还是不可核对。摘要能帮助核对两份文件是否仍对应同一次确认，不验证身份或外部事实，也不是私人方案的长期留存功能。这里不会替你保存文件；示例里 `>` 是由你选择保存路径。

### 两份已确认回执，缺口到底差多少？

先按上面的步骤分别保存 `baseline`（基线）与 `pause-first-year`（停存一年）的回执，并单独记下确认时的两个摘要。比较用两份已保存的文件，不需模型、账户或数据库；不会重新试算、修改或保存任何回执：

```sh
node src/finance/planning/retirement-review-cli.mts compare baseline.json '<基线原摘要>' pause.json '<停存原摘要>'
```

方向是**右减左**，单位是**人民币分**。这个合成家庭的缺口从 24 万元变为 27.6 万元，所以 `difference.gapCents` 是 `3600000`（多缺 3.6 万元）；退休时预计本金少 3.6 万元，所需本金不变。反过来比较，差额会变号。修改访谈文字不会改变金融条件。

来源、规则、基础输入或覆盖年龄不同，不给差额，返回 `not-comparable` 及原因；本机无法核对当时的规则时也如此，仍可用 `read` 分别读旧回执。文件被改或任一摘要不符则报错，不输出部分比较。此命令只处理内置合成养老样例，不混算现金流、跨币种、真实家庭或不同购买力的结果。

## 复盘月度补存：恢复原计划和达到需求是两件事

独立试算（不需要模型、账户、数据库，也不保存方案）：

```sh
node src/finance/planning/retirement-gap-cli.mts --review-example
node src/finance/planning/retirement-gap-cli.mts --review-input review.json
```

内置合成案例的基准月末是 2026 年 1 月，起始本金 18 万元，原计划未来 120 个月每月末存入 3,000 元。2027 年 1 月末确认的养老本金仍为 18 万元，此时继续原月存预计到达 50.4 万元。恢复原计划终值 54 万元的最低**总月存**为 3,333.34 元，达到养老需求 78 万元则为 5,555.56 元。

金额输入为人民币十进制字符串；结果以整分字符串返回。预算 kind 为 total 时表示含原月存的总月度上限；additional 表示原计划以外可额外存的金额，先换算成总上限。预算缺失或实际本金未知（可填 null 或省略）时保留未知；到期不再虚构补存月数。本试算不核对资金成因、家庭现金底线或真实可执行性，也不提供投资建议。收益率和通胀仅接受零。

手填示例（`review.json`）：

```json
{
  "schemaVersion": "retirement-contributions-review@1",
  "currency": "CNY",
  "annualNetReturnBps": 0,
  "annualInflationBps": 0,
  "planStartMonth": "2026-01",
  "reviewMonth": "2027-01",
  "planMonths": 120,
  "openingPrincipal": "180000",
  "plannedMonthlySaving": "3000",
  "requiredPrincipal": "780000",
  "actualPrincipal": "180000",
  "budget": { "kind": "total", "monthlyAmount": "4000" }
}
```

### English: review two distinct savings targets

Run the same `--review-example` or `--review-input review.json` command. The opening and review months are month-end observations; the example has 108 months left. **Total** minimum monthly saving is CNY 3,333.34 to restore the original CNY 540,000 plan, or CNY 5,555.56 to meet the CNY 780,000 retirement need. The additional amounts over the original CNY 3,000 monthly saving are CNY 333.34 and 2,555.56, respectively.

The optional budget is either a total monthly limit (including the original saving) or an additional amount. Results use integer cents as strings; a missing confirmed balance (null or omitted) or budget remains unknown. At the deadline no further monthly saving is invented. This zero-return, zero-inflation arithmetic is independent of account access, cash-floor validation, plan writes, or model calls, and is not investment advice.

## 把目标差额、补存与现金底线放在同一次试算

```sh
node src/finance/planning/retirement-gap-cli.mts --progress-input progress.json
```

这是独立、只读的合成或手填试算。顶层使用 `retirement-progress@1`，并带三组数据：

- `attribution`：使用 `retirement-attribution@1`，明确目标账户范围、起止确认月末、原计划本期金额、确认余额、入金/损益/转账及其整期覆盖；差额可知并不表示成因已知。
- `contributions`：填写原计划起始月、计划月数、起始本金、原月存、需求本金与可选预算，币种与假设来自归因合同；不可再次填写实际余额或复盘日期，二者从归因的期末确认记录派生。原计划期初和本期入金必须符合原月存计划。
- `cashBudget`：可填 null 表示未知，或提供同一目标的 `targetId`、整期证据 `coverageSource`、原预算里的养老储蓄事件 `savingEventId` 及原有预算 `plan`。该事件必需是已经计入的原月存，试算仅分别替换它为两种目标的最低总月存，不叠加。

合成验收：现金底线与期初现金均为 10,000 元、其他支出后可用于养老的月净现金为 4,000 元，恢复原计划的最低月存为 3,333.34 元；达到需求的 5,555.56 元将于第一个月不足 1,555.56 元。如果另有 2,000 元期初缓冲，第二个月首次不足 1,111.12 元。期初低于底线则报告第 0 月。只检查现有预算覆盖的最多 12 个月，不推断之后能够执行；缺少预算、证据或实际本金时明确未知。

### English: current progress and cash-floor trial

The same `--progress-input progress.json` command accepts a single `retirement-progress@1` input: target attribution, original contribution-plan assumptions, and an optional declared cash budget. The confirmed closing principal and review month come only from attribution. The existing saving event is replaced once for each alternative; the earliest cash shortfall, including month zero, is calculated using the existing budget engine. Missing evidence stays unknown, and months beyond the checked horizon remain unverified.

This is a current read-only trial, not a saved plan or historical receipt. The original `retirement-review-receipt@1` is not updated or re-evaluated, and no actual account, model call, or new persistence is used.
