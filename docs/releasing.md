# 发布 Cardbench 正式版

用户从 GitHub Release 下载 `.tgz`，再在 DSH 插件页安装。仓库使用 `npm pack` 制作这个附件。`package.json` 中的 `private: true` 可防止误发到 npm 注册表。

## 1. 准备版本和升级说明

候选分支保存准备交付的改动。推送后可通过拉取请求（PR）对照它与主线 `main` 的差异，运行自动检查并请人评审。评审通过后合入主线，正式标签标记最终用于打包的提交。

在主题分支同步 `package.json`、`package-lock.json`、README 和 CHANGELOG。README 中的安装包名、下载地址、图片与仓库文档链接都要指向新标签。历史版本的变更日志保留原标签。用候选包在独立的 `DSH_HOME` 和测试 profile 中从上一正式版升级，检查已有数据和本次改动的操作，再将变更提交 PR，按仓库评审流程合入 `main`。[代码评审指南](code-review.md)

试装时用 `npm run pack:beta` 从已提交的源码生成快照。评审记录里标明实际安装的文件名、SHA-256 和 DSH 版本。新标签建立前，可从包内 README 逐项核对下载文件名，并在待发布提交中确认每个文档、截图的路径和大小写。[0.0.4 候选验收](acceptance-0.0.4.md)

## 2. 从合入提交制作安装包

以下为仓库根目录中的 PowerShell 命令。切到合入后的 `main`，确认工作区干净、HEAD 是要发布的提交且 CI 已通过。各项检查通过后再继续。

```powershell
git switch main
git pull --ff-only origin main
git status --short --branch
git log -1 --oneline
npm ci
npm run build
git diff --exit-code -- src/client/client.js
npm run check
npm run architecture -- --check
npm pack --dry-run --json
```

从该提交打包，记录本地 SHA-256。用包内 README 核对新标签下的文档路径、图片路径和下载文件名。用这份最终包复验升级流程。

```powershell
$version = (Get-Content -Raw -Encoding utf8 package.json | ConvertFrom-Json).version
$tag = "v$version"
$asset = "dsh-cardbench-$version.tgz"
New-Item -ItemType Directory -Force dist | Out-Null
npm pack --ignore-scripts --pack-destination dist
tar -tzf "dist/$asset"
tar -xOf "dist/$asset" package/README.md
Get-FileHash -Algorithm SHA256 "dist/$asset"
```

## 3. 打标签并发布附件

确认远端还没有同名标签，在刚刚打包的提交上创建附注标签并推送。核对远端附注标签的 `^{}` 行与本地提交 SHA 一致，等待标签 CI 通过。

```powershell
git ls-remote --tags origin "refs/tags/$tag"
git rev-parse HEAD
git tag -a $tag -m "Cardbench $version" HEAD
git push origin "refs/tags/$tag"
git ls-remote --tags origin "refs/tags/$tag*"
```

在仓库 **Releases → Draft a new release** 选择刚推送的标签。标题填写 `Cardbench <版本>`，正文采用 CHANGELOG 对应条目，附上安装方法与实际 SHA-256。上传 `dist/$asset`，作为正式版发布。仓库的 CI 负责检查标签和包内容，Release 附件需要在这一步上传。[GitHub Release 操作说明](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

## 4. 从公开入口复核

从新 Release 的下载地址另存附件，比较本地和下载文件的 SHA-256，再打开 README 里的版本文档与截图。

```powershell
$download = "https://github.com/FireCatRush/dsh-cardbench/releases/download/$tag/$asset"
$copy = "dist/downloaded-$asset"
Invoke-WebRequest -Uri $download -OutFile $copy
if ((Get-FileHash $copy).Hash -ne (Get-FileHash "dist/$asset").Hash) {
  throw "公开附件与本地发布包的 SHA-256 不一致"
}
```

在使用 0.0.4 或更高版本的测试 profile 中打开白板的「版本 → 刷新版本」，确认正式版可选择安装。面板从 GitHub 的正式 Release 读取目录，只接受已上传、大小大于零且带有 SHA-256 摘要的同名附件。若版本可见但安装按钮不可用，先核对 Release 类型、附件名称和 GitHub 返回的摘要。[版本目录实现](../src/host/release-sources.js)
