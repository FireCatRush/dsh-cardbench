# Cardbench · DSH 想法白板

Cardbench 把想法、参考资料和 Agent 讨论放进 DeepSeek Harness（DSH）的同一块白板。你可以先贴一张便签，把它拆成几个值得追问的方向，等准备好再从某个节点开聊。下次回来，点这个节点就能接着上次的会话往下走。

![示例白板以网格展示实验想法、提醒和参考资料，右上角可切换为并排阅读](https://raw.githubusercontent.com/FireCatRush/dsh-cardbench/main/docs/assets/board-grid.png)

## 安装

桌面版和 Web 版都从各自的插件页安装。下面的下载固定在已验证的提交 `9240bdd`，安装后 DSH 插件页显示的包版本为 `0.0.7`。需要 DSH `>=0.2.2-rc.5 <0.3.0-0`。

1. 下载并解压到准备长期保留的目录，找到含有 `package.json` 和 `src` 的那一层文件夹。[下载提交 9240bdd 的源码包（ZIP）](https://github.com/FireCatRush/dsh-cardbench/archive/9240bdd245e0ffde398032186df846bdb7c66f86.zip)
2. 在要使用的 DSH 窗口打开「插件 → 添加插件 → 安装第三方插件」，在「包名或地址」填入这个文件夹的**绝对路径**，点击安装。DSH 会链接到该目录。
3. 按宿主提示启用插件，在插件页确认 Cardbench 的版本和运行状态，再从左栏打开「白板」。

## 从一张便签开始

1. **记下来。** 在白板底部写下想法，例如「把工作站做成实验笔记本」。首行是标题，按 `Shift+Enter` 换行写正文，按 `Enter` 贴上。网格适合浏览，切到「并排」后可以一边选卡一边读正文。拖动卡片手柄调整顺序，按 `/` 搜索。
2. **拆成分支。** 打开卡片，点「查看想法树」。选中根卡片，点「新增子想法」写下「训练监控」。再选中「训练监控」，可以继续添加「建立可复现基线」和「复现显存峰值」。
3. **沿一个节点开聊。** 选中「复现显存峰值」，点「开始讨论」，输入问题并发送。首次开聊会为整张卡创建项目工作区，同卡的分支共用项目文件。若上级节点已有会话，新讨论会从最近的已有会话分叉，并带上当前节点路径。
4. **回到上次的问题。** 选中已聊过的节点，点「继续讨论」回到它的 DSH 原生会话。只想回顾结论时，展开「查看原文」即可阅读该分支最近一轮的提问、回答和结束状态。

<details>
<summary>查看示例的想法树与节点操作</summary>

![示例想法树展开了训练监控和抽样与存储两个分支，选中节点后可开始讨论或新增子想法](https://raw.githubusercontent.com/FireCatRush/dsh-cardbench/main/docs/assets/idea-tree.png)

</details>

卡片也可以保存代码和数据。正文里的代码用三枚反引号围住，即可保留缩进。在详情点「插入数据」可以粘贴 JSON。想让自己的脚本、Agent 或其他 DSH 插件持续更新同一块数据，可按示例接入。[数据接入指南](https://github.com/FireCatRush/dsh-cardbench/blob/main/docs/integrations.md)

## 归档与找回

撕掉卡片会把它移入「归档箱」。有关联会话时，操作名为「归档便签和会话」，根节点与子节点已绑定的会话都会一起归档。若有讨论正在执行任务，等它结束后点「重试归档」。

在「归档箱」点「恢复」，会一起找回随卡片归档的会话。此前单独归档的讨论仍留在归档状态。同一工作区中由你直接在 DSH 新开的会话由你单独管理。归档后仍能在 DSH 左栏看到项目名称，因为项目文件和工作区会保留。

## 更新与卸载

**更新**　从上面的下载入口取得更新后的源码包，解压时保留含提交哈希的文件夹名。在原来的 DSH 窗口，按安装步骤添加新目录。使用 `.tgz` 安装的用户可在原配置中添加带新版本号的包。刷新插件列表，核对 Cardbench 详情中的包版本。如果宿主提示重启，等当前任务结束后再操作。

**卸载**　在这个 DSH 窗口的「插件」已安装列表中选择 Cardbench 并卸载。卸载保留卡片、原生会话和项目文件。以后装回同一 DSH 数据目录，可以继续使用原白板。

用命令行管理桌面版时，始终指定 `desktop`。Web 用户将其换成自己安装时使用的 profile 名称。

```powershell
# 从解压目录安装或更新（替换为本机实际路径）
dsh plugin --profile desktop add "D:\Plugins\dsh-cardbench-9240bdd245e0ffde398032186df846bdb7c66f86"

# 查看已安装版本
dsh plugin --profile desktop list --depth 0 --json
```

卸载命令为 `dsh plugin --profile desktop remove dsh-cardbench`。

**数据位置**　卡片、节点和讨论关联保存在 `$DSH_HOME/storages/cardbench/`。首次开聊后，项目文件位于 `$DSH_HOME/cardbench/projects/<卡片ID>/`，会话记录由 DSH 保存在 `$DSH_HOME/sessions/`。备份时需要同时考虑这几处以及 DSH 的工作区登记信息。

## 许可

本项目尚未选择分发许可证（`UNLICENSED`）。
