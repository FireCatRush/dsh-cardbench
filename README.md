# Cardbench · DSH 白板

Cardbench 是 DeepSeek Harness（DSH）的白板插件。把任务、问题或资料贴成便签，再拆成子节点。每个节点都可以和 Agent 单独讨论，下次点回节点就能接着聊。

![网格白板上的实验笔记、提醒和参考资料](https://raw.githubusercontent.com/FireCatRush/dsh-cardbench/v0.0.1/docs/assets/board-grid.png)

## 安装

Cardbench 0.0.1 支持 DSH `>=0.2.2-rc.5 <0.3.0-0`。

1. 将安装包保存到运行 DSH 的机器上，保留 `.tgz` 格式。[下载 Cardbench 0.0.1](https://github.com/FireCatRush/dsh-cardbench/releases/download/v0.0.1/dsh-cardbench-0.0.1.tgz)
2. 在要使用的桌面版或 Web 版 DSH 中打开「插件 → 添加插件 → 安装第三方插件」，将安装包的**绝对路径**填入「包名或地址」，例如 `D:\Plugins\dsh-cardbench-0.0.1.tgz`。
3. 点击安装并启用 Cardbench，从左栏打开「白板」。

## 从便签到讨论

1. **贴便签。** 在白板底部写下「训练实验」。首行是标题，按 `Shift+Enter` 换行写正文，按 `Enter` 贴上。可在网格中拖动排序，也可切到「并排」一边选卡一边读。
2. **拆节点。** 打开卡片详情，点「查看节点树 → 新增子节点」，写下「训练监控」。选中它，还可以继续添加「复现显存峰值」。
3. **开始或继续讨论。** 选中「复现显存峰值」，点「开始讨论」并发送问题。同卡的分支共享项目文件。如果上级节点已有会话，新讨论会从最近的已有会话分叉。下次点「继续讨论」回到原会话，或点「查看原文」回顾最近一轮问答。

<details>
<summary>查看节点树示例</summary>

![实验笔记的节点树，可从选中的节点开始讨论或继续添加子节点](https://raw.githubusercontent.com/FireCatRush/dsh-cardbench/v0.0.1/docs/assets/idea-tree.png)

</details>

卡片正文支持代码块。脚本、Agent 和其他 DSH 插件也可以向卡片写入数据，并在原位置更新。[数据接入指南](https://github.com/FireCatRush/dsh-cardbench/blob/v0.0.1/docs/integrations.md)

## 开发快照中的分组与画布

- **按组看卡。** 在底部贴卡框点击当前分组，从向上展开的列表单选，或点「＋ 新建分组」。已有卡可在详情中改组。白板顶部可以只看某一组，也可以查看「未分组」。从选择器进入「管理分组」可改名或删除。删除前会显示受影响的在板和归档卡数量，这些卡都会转入「未分组」。
- **自由摆放。** 切到「自由画布」，抓住卡片手柄拖到空白处或叠到另一张卡上，也可以点手柄再点落点。聚焦手柄后用方向键微调，按住 Shift 可加大步长。拖动空白处平移，用缩放按钮或「适应画布」找回全貌。卡片位置会保存到白板，其他窗口也能看到。
- **连接任意节点。** 在「节点 → 关系图」中，从卡名或任意子节点的端口拖向另一行，也可以依次点两个端口。可在同卡或跨卡之间接线，也可连成环。收起分支后，隐藏节点的关系汇总在可见祖先上；打开「关联列表」可以定位到原节点。
- **取消或解除。** 接线途中右键或按 Esc 可取消。右键已有连线或只有一条关联的节点可直接解除；有多条时，按两端的完整路径选一条。刚解除的关联可撤销。触屏和键盘用户也可从「关联列表」操作。

从 0.0.1 升级时，旧卡沿用原来的想法、提醒和参考分组。新建关联后，两个节点仍分别沿自己的父子树继续讨论。归档会暂时隐藏相应关联，两端恢复后会再显示。开发快照使用第 2 版存储格式；如需试用后回到 0.0.1，请先备份原数据，再用该备份回退。

## 归档与恢复

在卡片详情点「归档 → 确认归档」，便签和关联的 DSH 会话会一起移入归档。若有讨论正在运行，等任务结束后点「重试归档」。工作区和项目文件会保留，同一工作区中自行新开的会话仍由你管理。

在「归档箱」点「恢复」会找回便签和随它归档的会话。此前单独归档的讨论仍保持归档。如果是在 DSH 侧栏归档的会话，可在对应节点点「恢复会话」。

如果单个节点的操作中断，重新打开卡片详情或节点大纲，会看到「节点归档未完成」或「节点恢复未完成」。点「完成归档／完成恢复」继续，或点「撤销归档／撤销恢复」回到操作前的节点状态。如果侧栏先完成了同一会话的归档，恢复节点后仍可通过「恢复会话」单独找回它。

## 更新与卸载

**更新**　下载新版 `.tgz`，在原来的 DSH 窗口按安装步骤添加新包，刷新插件列表核对版本。如果提示重启，等后台任务结束后再操作。[最新正式版](https://github.com/FireCatRush/dsh-cardbench/releases/latest)

**卸载**　在「插件」的已安装列表中选择 Cardbench 并卸载。卡片、原生会话和项目文件都会保留。装回同一 DSH 数据目录即可继续使用。

<details>
<summary>命令行安装与备份</summary>

桌面版使用 `desktop`，Web 版将其换成对应的 profile 名称。

```powershell
# 安装或更新（替换为实际安装包路径）
dsh plugin --profile desktop add "D:\Plugins\dsh-cardbench-0.0.1.tgz"

# 查看已安装版本
dsh plugin --profile desktop list --depth 0 --json

# 卸载
dsh plugin --profile desktop remove dsh-cardbench
```

卡片和节点存于 `$DSH_HOME/storages/cardbench/`，会话记录存于 `$DSH_HOME/sessions/`，首次开聊后创建的项目文件存于 `$DSH_HOME/cardbench/projects/<卡片ID>/`。备份时也要保留 DSH 的工作区登记信息。

</details>

[本地开发指南](https://github.com/FireCatRush/dsh-cardbench/blob/v0.0.1/AGENTS.md)

## 许可

本项目尚未选择分发许可证（`UNLICENSED`）。
