# Cardbench · DSH 白板

在 DeepSeek Harness（DSH）里，用 Cardbench 贴一张便签记录任务、问题或参考资料。每张便签都是一棵节点树的起点。你可以把任务拆成几个步骤，也可以为同一个问题列出不同方向，再从任一节点和 Agent 开聊。下次回来，点这个节点就能继续上次的讨论。

![示例白板以网格展示实验想法、提醒和参考资料，右上角可切换为并排阅读](https://raw.githubusercontent.com/FireCatRush/dsh-cardbench/main/docs/assets/board-grid.png)

## 安装

Cardbench 0.0.1 支持 DSH `>=0.2.2-rc.5 <0.3.0-0`。桌面版和 Web 版分别在各自的插件页安装。

1. 将安装包保存到运行 DSH 的机器上，保留 `.tgz` 格式。[下载 Cardbench 0.0.1 安装包](https://github.com/FireCatRush/dsh-cardbench/releases/download/v0.0.1/dsh-cardbench-0.0.1.tgz)
2. 打开「插件 → 添加插件 → 安装第三方插件」，在「包名或地址」填入安装包的**绝对路径**，例如 `D:\Plugins\dsh-cardbench-0.0.1.tgz`，点击安装。
3. 按提示启用插件，在插件页确认 Cardbench 的版本是 `0.0.1`，再从左栏打开「白板」。

## 从一张便签开始

1. **记下来。** 在白板底部写下「把工作站做成实验笔记本」。首行是标题，按 `Shift+Enter` 换行写正文，按 `Enter` 贴上。卡片分类可选「想法」「提醒」或「参考」。网格适合浏览，切到「并排」后可以一边选卡一边读正文。拖动卡片手柄调整顺序，按 `/` 搜索。
2. **拆成分支。** 在卡片详情点「查看节点树」，或从顶部「节点」页签选择一张卡片。选中根节点，点「新增子节点」写下「训练监控」。再选中「训练监控」，可以继续添加「建立可复现基线」和「复现显存峰值」。
3. **沿一个节点开聊。** 选中「复现显存峰值」，点「开始讨论」，输入问题并发送。首次开聊会为整张卡创建项目工作区，同卡的分支共用项目文件。若上级节点已有会话，新讨论会从最近的已有会话分叉，并带上当前节点路径。
4. **回到上次的问题。** 选中已聊过的节点，点「继续讨论」回到它的 DSH 原生会话。只想回顾结论时，展开「查看原文」即可阅读该分支最近一轮的提问、回答和结束状态。

<details>
<summary>查看示例节点树</summary>

![节点树展开了训练监控和抽样与存储两个分支，选中节点后可开始讨论或新增子节点](https://raw.githubusercontent.com/FireCatRush/dsh-cardbench/main/docs/assets/idea-tree.png)

</details>

笔记和代码直接写在正文里，用三个反引号围住代码可以保留缩进。脚本、Agent 或其他 DSH 插件也可以把构建进度等数据附到卡片上，后续在原位置更新。[数据接入指南](https://github.com/FireCatRush/dsh-cardbench/blob/main/docs/integrations.md)

## 归档与找回

打开便签详情，点「归档」。确认框会显示便签标题，并提示是否会一起归档关联的 DSH 会话。点「确认归档」后，便签移入「归档箱」。点「取消」或按 Esc 可返回详情。若有讨论正在执行任务，等它结束后在详情点「重试归档」。

在「归档箱」点「恢复」，会一起找回随卡片归档的会话。此前单独归档的讨论仍留在归档状态。同一工作区中由你直接在 DSH 新开的会话由你单独管理。归档后仍能在 DSH 左栏看到项目名称，因为项目文件和工作区会保留。

从 DSH 侧栏单独归档一条会话后，节点树和卡片详情里的对应讨论会显示「会话已归档」。点「恢复会话」会留在白板，再点讨论即可回到原来的聊天记录。在 DSH 侧栏取消归档也会同步到白板。

## 更新与卸载

**更新安装包**　从发布页下载新版本的 `.tgz`，在原来的 DSH 窗口按安装步骤添加新包，再刷新插件列表核对版本。如果 DSH 提示重启，等正在运行的任务结束后再操作。[查看最新正式版](https://github.com/FireCatRush/dsh-cardbench/releases/latest)

**卸载**　在这个 DSH 窗口的「插件」已安装列表中选择 Cardbench 并卸载。卸载保留卡片、原生会话和项目文件。以后装回同一 DSH 数据目录，可以继续使用原白板。

**本地开发**　想直接使用仓库代码时，可在「包名或地址」填入本地仓库目录的绝对路径。DSH 会链接到该目录。之后在本地主线运行 `git pull --ff-only` 即可取得更新。

用命令行管理桌面版时，指定 `desktop`。Web 用户将其换成自己安装时使用的 profile 名称。

```powershell
# 安装或更新到 0.0.1（替换为实际安装包路径）
dsh plugin --profile desktop add "D:\Plugins\dsh-cardbench-0.0.1.tgz"

# 查看已安装版本
dsh plugin --profile desktop list --depth 0 --json
```

卸载命令为 `dsh plugin --profile desktop remove dsh-cardbench`。

**数据位置**　卡片、节点和讨论关联保存在 `$DSH_HOME/storages/cardbench/`。首次开聊后，项目文件位于 `$DSH_HOME/cardbench/projects/<卡片ID>/`，会话记录由 DSH 保存在 `$DSH_HOME/sessions/`。备份时需要同时考虑这几处以及 DSH 的工作区登记信息。

## 许可

本项目尚未选择分发许可证（`UNLICENSED`）。
