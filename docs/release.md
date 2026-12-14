# Windows 发布指南

[返回项目首页](../README.md) ｜ [架构与维护指南](architecture.md)

## 填写本次更新内容

1. 确定下一版本号，同步更新 `package.json` 和 `package-lock.json`。打开 [build/release-notes.md](../build/release-notes.md)，将首行的 `<!-- IntelMail v0.1.25 -->` 改为对应版本，替换下方的改动列表。每项一行，写清用户可见的变化和需要留意的操作。全文最多 5,000 个字符。
2. Windows 打包会将该文件写入 `latest.yml` 的 `releaseNotes`。发布脚本也用同一份说明创建 GitHub 草稿。重试时会保留已有草稿的手工修改，客户端优先使用更新清单中的说明。发布前请核对二者是否一致。
3. 首行版本标记不会显示在弹窗中。客户端以纯文本显示说明，保留分行，不加载其中的外部图片。没有清单说明的旧发行版可使用 GitHub 发布正文，两者均为空时提供发布页入口。
4. 修改说明后应重新打包并复核整套文件。不要只替换发布页正文来更改已嵌入清单的内容。可用 `npm run test:desktop:built -- --case=updates` 在构建后演练发现新版、推迟、后台下载、重试和确认安装。演练使用本地传输替身，安装动作只计数。

更新界面由发起检查的客户端决定。旧客户端第一次升级到含有新弹窗的版本时，仍会沿用旧的检查和下载逻辑。

## 本地构建与验收

在干净的 Windows x64 工作区安装 Node.js 24。使用与 CI 一致的依赖安装方式。没有签名配置时产物可能未签名，签名状态必须单独核对。

```powershell
npm ci --ignore-scripts
node node_modules/electron/install.js
npm run validate
npm run pack
npm run test:packaged
```

上述命令只在本地运行。默认安装包位于 `release/IntelMail-Setup-<版本>-x64.exe`，目录版位于 `release/win-unpacked/IntelMail.exe`。`npm run pack` 始终复核它刚生成的 `release/`。单独复核或测试其他构建时，把环境变量 `RELEASE_DIR` 设置为该次构建的输出根目录。未设置、空字符串和纯空白都会使用默认目录。

| 检查 | 失败时如何处理 |
| --- | --- |
| `npm run verify:lock` | 对照依赖声明、归档名称和实际安装版本。在干净目录按锁文件重装，避免手改版本号掩盖不一致 |
| `npm run verify:desktop` | 检查 `dist-electron` 与当前主进程及共享层的模块清单，重新运行 `npm run build` 排除遗留模块 |
| `npm run verify:package` | 检查 ASAR 中的应用清单及 `dist`、`dist-electron`、`build` 内逐文件内容。使用与目录版同一提交、同一配置的本地构建 |
| `npm run release:verify` | 校验版本、更新说明、文件名、体积、SHA-512、差分块大小和每块校验值。任一失败时使用同一构建的原始完整文件集 |
| `npm run verify:installer` | 用当前 electron-builder 的 7-Zip 工具流式读取安装包内的应用文件，与目录版逐文件比较路径、大小和 SHA-256。若不一致请重新构建整套产物 |
| `npm run test:packaged` | 运行目录版的工作区、凭据、列表、审批和恢复场景。保留失败日志并检查测试用临时目录是否隔离 |

`verify:installer` 同时包含 ASAR 和更新资产校验。它复用打包工具缓存，首次使用可能需要获取 7-Zip 工具。它会直接读取内嵌归档，无需将归档释放到磁盘。

`release:verify` 读取本地版本信息、更新说明、安装包、相邻的 `.exe.blockmap` 和 `latest.yml`，无需 GitHub 令牌。它不启动安装程序，也不验证 Windows 代码签名。可用 PowerShell 查看签名。

```powershell
Get-ChildItem -Path 'release/*.exe' -File | Get-AuthenticodeSignature
Get-AuthenticodeSignature -LiteralPath 'release/win-unpacked/IntelMail.exe'
```

## 从草稿到公开发布

下列流程会写入 GitHub。只在确实需要发布时使用，先确认仓库、目标提交、版本号和签名状态。新构建请使用新版本号，避免用相同标签分发不同安装包。

1. 确认 `package.json` 和锁文件中的版本一致，Git 标签为 `v<版本>`。先提交并推送需要发布的代码。通过 [.github/workflows/release.yml](../.github/workflows/release.yml) 生成草稿时，推送匹配的标签会触发 Windows 构建。若本地发布已经创建了正式版本和标签，工作流会下载并复核已发布的三个文件，避免为同一版本再次打包。签名使用成对配置的 `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD`。存在签名配置时会核对安装包和目录版主程序的签名。
2. 手工流程使用 `GH_TOKEN`。`npm run release` 完成本地验证，默认在独立临时目录构建，校验并上传发布草稿。已有完整构建时可设置 `RELEASE_DIR` 指向包含目录版的输出根目录，复用原文件。令牌只通过环境提供，避免放入仓库或日志。
3. 上传草稿前先校验更新资产、比对 ASAR 与安装包内部文件，再运行目录版验收。上传时核对远端文件名、状态、体积和 SHA-256。网络中断后用相同原件重试，已有相同文件会跳过，同名内容冲突会停止。脚本不会删除其他发行版，也不会替换冲突文件。
4. 审核发布说明、签名、目录版和升级演练结果后，可在 GitHub 确认发布，或使用指向原构建的 `RELEASE_DIR` 运行 `npm run release -- --publish`。该命令会再次验证并显式公开完整草稿。只想检查本地文件时使用 `npm run release:verify`。

## 真实升级验收

使用独立 Windows 测试环境与授权测试账号。退出旧版后备份整个用户目录，确认测试数据、发件人、暂停状态和待核查记录。验证安装、更新提示、未保存编辑保护、重启、旧库迁移、备份恢复和卸载后的数据保留。最后分别核对真实服务商的授权、投递、回收站和同步。不要在业务账号上执行批量发件或删除演练。

离线测试覆盖失败分支和状态约束。只有真实签名、安装及升级演练完成后，才可记录这些项目已验收。
