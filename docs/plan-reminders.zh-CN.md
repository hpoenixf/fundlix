# 到期与复核提醒的站内试验（历史）

这是 2.2.1 及以前保留的一项独立合成试验：用注入的调度端口演示到期、越界及站内回执，并未接入正式工作台、Worker 或已发布的独立 CLI 包。2.3.0 不再维护该试验实现与专用回归，不提供第二套提醒运行入口。旧文件和回执不迁移、不删除，也不自动重投递。

- 现行定时任务使用[工作台与 PostgreSQL 调度](scheduled-tasks.zh-CN.md)。
- 独立本地 CLI 的既有[提醒与操作确认](action-confirmation.md)不变。
- 历史试验及原始测试可按固定源码 [422378d](https://github.com/hpoenixf/fundlix/tree/422378d8cb74e0f076ad1b3c7c0fe2edecf93509) 追溯，不能作为现行正式功能或兼容承诺。
