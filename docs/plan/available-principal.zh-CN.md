# 养老可用本金：一次性资金占用试算

对应 [#277（W03）](https://github.com/hpoenixf/fundlix/issues/277) 的资产与资金用途切片。使用明确列出的同日快照，先区分家庭净资产、可投资资产、未占用现金与本次养老可用本金，不把自住房、经营性资产或未来收入算作养老本金。已有养老缺口入口仍接受明确本金，本试算不修改原输入、投资组合、工作台、记忆或账本。

## 免 Key 合成例子

在仓库根目录用支持的 Node.js 运行：

```sh
node src/finance/planning/available-principal-cli.mts --input fixtures/wealth-life/available-principal.v1.json
```

[合成输入](../../fixtures/wealth-life/available-principal.v1.json) 沿用 [W01 十万元参考用例](./wealth-life-reference.zh-CN.md)：现金 100,000 元、自住房 800,000 元；应急金 30,000 元、学费 20,000 元。样例明确列示无负债，净资产 900,000 元、可投资资产 100,000 元；资金占用 50,000 元，可用现金和本次养老可用本金均为 **50,000 元**。也可通过 `--input -` 读取标准输入。结果中每一资产列出已申报专款 ID、占用一次的金额和两个可用金额。

## 输入与口径

- `schemaVersion: "available-principal@1"`、`currency: "CNY"`、`asOf: "YYYY-MM-DD"`。每一资产、负债、专款都显式标注 CNY，金额必须是非负十进制字符串，最多两位小数；不支持换汇，不猜缺失金额，不用浮点数。显式 `"0"` 与未填写、`null` 不同。必须列出三个数组，空数组表示此次没有列示该类项，不证明现实中没有。
- `assets` 中每行具有稳定 `id`、`kind`、`amount`、`currency`。`cash` 为明确可动用现金，`financial` 为可投资但非现金金融资产，`restricted-cash`、`restricted-financial` 为当前整笔受限金融资产，`non-investable` 为住房等非投资资产。资产 ID 必须唯一，不能既列账户总额又列其组成持仓。毛可投资资产包含已列示受限金融资产（与 W01 一致）；非投资资产只进入总资产与净资产。净资产 = 总资产 − 列示负债，负值可以如实展示。
- `liabilities` 行含稳定 `id`、`amount`、`currency`，用于净资产；余额是长期负债总额，不一定需要今日全部偿还。确需为近期偿债保留的资金应在对应资产中显式列为 `near-term` 专款；不将全部长期负债再机械扣一次。
- `reservations` 行含稳定 `id`、`assetId`、`purpose`、`amount`、`currency`。用途仅 `emergency`、`education`、`near-term`、`other`，均为本次养老之外的资金占用。每笔占用绑定一个已列示的投资类资产。同一占用 ID 且资产、用途、金额一致时去重，冲突拒绝；整笔受限资产中的明确专款不会再扣一次。不同 ID 的部分必须由输入者确认互不重叠（`distinctReservationsNonOverlapping: true`），否则拒算；不凭金额、文本或用途猜测。单笔资产的专款合计超过该资产金额时拒算。
- 可用现金仅未被占用的 `cash`；本次养老可用本金 = 毛可投资资产 − 已确认占用（整笔受限资产仅扣一次）。未占用的金融资产市值可进入养老本金，但不是马上到账现金。金额均以整数分计算、两位小数输出。没有价格预测、税费/赎回成本、流动性验证或未来约束推断。

CLI 输出 `scope: "listed-snapshot-only"` 和 `basis`，明确只计算用户实际列示的人民币资产、债务与专款，完整性未经核实，并说明负债、专款去重与本金的口径。不同账户或不同 ID 的资产不能靠相同金额自动判为重叠；不能据此声称完整家庭财务或保证资金可用。缺少重要资产、债务、用途或估值时，应补齐再做真实决策。结果只是试算，不会将任何资金分配或写入持仓。配合养老缺口工具时，人工核对该 `availableRetirementPrincipal` 后再作为原工具的明确本金输入。

## 离线回归与回退

```sh
node --test test/available-principal.test.mjs test/wealth-life-reference.test.mjs
```

验证五档 W01 参考本金、两位成员等场景仍由原事件/养老测试独立管理；本切片只验证快照分类、金额和占用。移除独立新入口即可回退，不涉及数据库迁移、旧持仓精度或授权。
