# Host 的存储和会话

[index.js](index.js) 打开一次存储域。HTTP、Agent 工具和 `cardbenchBlocks` 服务均经 `withBoard` 调用 [board.js](board.js)。三方共用的操作在这里实现。存储域打开失败须向调用方报错，卸载时等待已接纳的操作完成后再关闭存储域。

## 写入与兼容

- [records.js](records.js) 处理卡片和讨论的持久化格式。[blocks.js](blocks.js) 处理数据块格式、容量和修订号。复用已有校验和错误类型，用旧卡、重复插入和过期修订号验证写入。
- [discussion-journal.js](discussion-journal.js) 区分内部恢复记录与公开响应。向客户端和 Agent 只返回恢复操作所需的信息。
- 修改关联存储时，同时检查无向端点交换、反向有向记录、删除标记和节点晋升。新格式接纳请求前须完成旧记录及未完成删除计划的转换，重开存储仍能沿用原确认令牌。[关联迁移](directed-edges.js) · [删除计划](node-delete-plan.js)

## 会话与归档

- 节点可先保存为草稿，首次讨论才建立工作区、创建或分叉会话。改动 [session-start.js](session-start.js) 时，分别验证会话分配、绑定持久化和首句入队中断后的恢复。复用已知绑定与请求 ID。分叉结果未知时，保留人工核对入口。
- [archive.js](archive.js) 按绑定的会话 ID 归档和恢复。在隔离 DSH 中核对根讨论、子节点、先前单独归档的讨论以及同工作区的无关会话。以原生会话状态判断结果，项目目录和工作区名称可继续存在。
- [turn-history.js](turn-history.js) 区分当前分支自己开始的轮次和继承的历史。改动历史读取时覆盖两种情况。
