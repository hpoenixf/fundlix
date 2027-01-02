# 按原事件比较家庭停收情景

这是 [#277](https://github.com/hpoenixf/fundlix/issues/277) 的独立离线差异切片，沿用已有 [收支事件投影](cash-events.zh-CN.md)，不写账本、不调用模型或数据源。

```sh
node src/finance/planning/cash-event-scenario-cli.mts --input fixtures/wealth-life/cash-event-scenario.v1.json
node --test test/cash-event-scenario.test.mjs test/cash-events.test.mjs
```

输入 `cash-event-scenario@1` 的 `baseline` 是原 `cash-events@1` 输入，`pauses` 仅接受显式停收差异：`id` 为稳定差异 ID，`eventId` 和 `actor` 必须与基线已投影的**同一笔外部收入**匹配，`from` 和 `through` 是基线窗口内包含两端的日期。缺少对应发生日、错误成员、支出或转账均拒绝，不推断谁的收入应该停。差异是调用者给出的假设，不改原事件的来源或事实标记。

合成家庭 A 每月底 4,000 元、B 每月底 6,000 元，家庭共有支出每月底 4,000 元且另有 1,000.01 元支出。A 二月停收、B 三月停收，两人其余日期按原月末锚点继续。基线净额 16,999.99 元，情景 6,999.99 元，差额 -10,000 元。共有支出和 3,000 元活期到养老账户的内部转账不变。

- 先用原投影得到 `baseline`，`scenario` 仅移除明确命中的收入发生行，整体标为假设；`suppressed` 保留原发生行的来源、日期、标识与命中的差异 ID。保留行仍有自己的原始来源标记，不代表情景已发生。
- 相同差异 ID 和内容重放只算一次；同 ID 冲突拒绝。多个不同差异 ID 命中同一原收入行仍只移除一次。金额按原投影整分字符串汇总，`delta` 为有符号的情景减基线；不舍入、不重复计算共有支出、不改变转账配对。 只有原稳定事件 ID 相同的重放才去重，不把不同 ID 的支出自行合并。
- 保留原输入及结果；每次都从原基线重新应用明确差异，不将情景输出作为账本或新基线。停用独立入口即可回退，无迁移。其他资产分类、净资产、养老金及自然语言提取不属于这个切片。
