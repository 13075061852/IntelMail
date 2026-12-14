# 架构与维护指南

[返回项目首页](../README.md) ｜ [Windows 发布指南](release.md)

## 从哪里开始改

渲染进程和主进程共用 `shared` 中的模型和业务规则。两者之间只传可序列化的参数和返回值。下表列出修改某个功能时优先阅读的文件。

| 任务 | 界面入口 | 主进程与业务规则 |
| --- | --- | --- |
| 新版提示、后台下载、安装确认 | [更新状态](../src/app/updates/UpdateCenter.tsx)、[弹窗和侧栏](../src/app/updates/UpdatePrompt.tsx)、[设置入口](../src/app/updates/UpdatePanel.tsx) | [更新服务](../electron/updater.ts)、[IPC 参数和更新说明](../shared/app-update.ts) |
| 页面切换、窗口、未保存保护 | [App](../src/app/App.tsx)、[UnsavedChanges](../src/app/UnsavedChanges.tsx) | [main](../electron/main.ts)、[updater](../electron/updater.ts) |
| 客户列表、导入与研究 | [customers](../src/features/customers)、[模板选择](../src/features/approval/TemplatePicker.tsx) | [客户导入模块](../shared/customers)、[名单监控与线索](../electron/customers)、[写信调度](../electron/agent.ts) |
| 审批与发件 | [审批预览](../src/features/approval/ApprovalPanel.tsx)、[队列控制](../src/features/mail/QueueControls.tsx) | [审批规则](../shared/mail/approval.ts)、[提交审批](../electron/workspace/approval.ts)、[发送调度](../electron/mailer.ts) |
| 邮箱、草稿、发送结果 | [mail](../src/features/mail) | [邮箱连接及操作](../electron/mailbox)、[手写草稿](../electron/mail/drafts.ts)、[结果核查](../shared/mail/resolution.ts) |
| 模型、网站与翻译 | [settings](../src/features/settings)、[website](../src/features/website) | [凭据](../electron/auth)、[模型任务](../electron/composer)、[网站服务](../electron/website) |
| 导出、恢复、迁移 | [工作区数据](../src/features/settings/WorkspacePanel.tsx) | [业务备份](../shared/backup.ts)、[文件读写](../electron/workspace/backup-files.ts)、[数据库](../electron/store.ts) |

`src/main.tsx` 负责启动。页面和功能样式放在相应的 `src/features` 子目录，共用控件放在 `src/components`。跨页面的样式进入 `src/styles`，由 `style.css` 维护加载顺序。较重的功能通过动态导入分包。检查性能时一起看入口、依赖块和按需块，单个入口的体积不代表总下载量。

## 一次修改经过哪些层

1. 组件通过 [src/bridge.ts](../src/bridge.ts) 调用 [Bridge](../shared/bridge.ts)。浏览器预览使用独立实现，桌面端通过 [preload](../electron/preload.cts) 提供约定的接口。
2. [IPC 路由](../electron/ipc/router.ts) 校验发送窗口、主框架和来源。[活动跟踪](../electron/ipc/activity.ts) 区分读取和会写入状态的任务，防止恢复时旧任务写回。各处理器校验请求参数，按功能放在 `electron/ipc`。
3. [领域命令](../shared/domain.ts) 计算新状态。涉及账号、外部服务和文件的检查在主进程完成。前端按钮禁用只能帮助使用者，主进程需独立校验。
4. [Store](../electron/store.ts) 负责 SQLite 事务、缓存与变更通知。[实体访问](../electron/workspace/entities.ts) 按 ID 保存客户、发送快照、手写草稿、审计、回复和联系规则。先提交事务，再替换缓存。打开数据库时检查实体和顺序的一致性。
5. 渲染端用 [useWorkspace](../src/app/useWorkspace.ts) 刷新。[StateFeed](../shared/state-delta.ts) 生成带版本的增量或完整快照。普通修改按位置发送，顺序变化时包含新顺序，移除可选字段需要显式传达。每条消息内的名片图片按 [图片字典](../shared/state-cards.ts) 去重。

`npm run verify:structure` 检查生产 TypeScript 的静态导入、可解析的动态导入及 Worker 路径。共享层不能导入界面或桌面实现，渲染层不能直接引用 Node 或 Electron。新增接口时同时修改 Bridge、preload、预览适配、主进程入口与测试。对会持续到下一次异步回调的写操作，检查是否需要纳入活动跟踪。

## 容易破坏的约束

### 快照、数据和示例

- `snapshot()` 是当前已发布的只读视图。保留相同引用可以跳过大量无变化行。要修改数据，请用命令或 `store.mutate`。不能把异步函数传入同步事务，也不要把临时的可变代理缓存到任务中。
- `businessSnapshot()` 始终指向持久业务数据。示例操作只改变内存预览。切回真实客户或从示例开始导入时，以业务快照为准。
- 旧 JSON 工作区先生成保护副本再迁移。数据库 `PRAGMA user_version` 和业务 JSON 备份格式版本相互独立。新增持久字段时同步检查 [数据模型](../shared/models.ts)、[输入校验](../shared/validation.ts)、[恢复结构](../shared/backup/schema.ts) 和重启迁移测试。
- 备份只包含明确选择的业务字段。恢复前先解析、确认预览令牌、检查活跃任务，再把当前业务写入保护副本。写入临时文件并回读成功后才换名。恢复不自动重启监控名单或外发任务。
- 图片去重只作用于已知的名片字段。表格值、正文、来源与备注即使是 `image:0` 也应原样保存。SQLite 实体仍可包含独立的历史图片，备份体积不能代表数据库体积。

### 写信与发送

- 任务开始时固定客户身份、引用模板和选择的附加列。附加资料最多 12 列、5 行，每格最多 500 个字符，列名和值合计最多 8,000 个字符。身份发生变化后旧原始行不参与新研究。结果写回前再次比较身份和版本。
- [客户操作校验](../shared/customers/review.ts) 核对编辑和删除时的客户身份、跟进、状态和草稿版本。批量提交先检查全部目标，一处冲突则整批中止。发送结果待核查时不能删除对应客户。
- 每次保存附带打开时的草稿版本。审批冻结选中行、状态、版本、内容、收件人、发件身份和公司资料。任一项不匹配即拒绝整批。切换身份时对照实际发出的签名和名片重新确认。
- 新版本启动时，审批绑定信息缺失的旧队列退回待核对。提交前复核发件账号、收件人、审批与禁止联系规则。外部提交中断时根据独立的尝试记录处理，手写邮件与开发信即使版本相同也不能共用结果。
- 远端读取、搜索、已读与删除均需匹配邮箱上下文。IMAP 还要核对文件夹和 UIDVALIDITY。部分成功时只移除已确认的条目，失败条目保留供用户核查。
- Ctrl+S 只触发唯一已注册的本地保存动作。隐藏的网站编辑器仍需保护未保存内容。更新、关闭、恢复和切换账号都要考虑异步失败及用户取消。

### 应用更新

- 更新服务只在打包版启动后自动检查，默认间隔四小时。下载和安装分别携带用户看到的版本号。关闭 `autoDownload` 和 `autoInstallOnAppQuit`，不通过退出应用来触发安装。
- [更新状态](../src/app/updates/UpdateCenter.tsx)在整个窗口内只订阅一次。已有确认弹窗时排队等待，自动检查尊重同一版本的「稍后再说」。手动检查可以再次唤起弹窗。下载任务由主进程持有，换页后仍会继续。
- 进度 100% 仍需等待 `update-downloaded` 才能安装。失败后保留说明和重试入口。重启前使用 `leaveWindowSafely` 处理未保存的草稿，再由主进程复核活动任务。安装调用出错时恢复关闭保护。
- [更新说明](../build/release-notes.md)与安装包一起构建，[更新资产校验](../scripts/release/artifacts.mts)核对清单和原文。[发布脚本](../scripts/release/upload.mts)仅在新建发布草稿时填入说明。

## 回归与排错

先运行 `npm run validate`。仅排查一个桌面流程时，可先构建一次，再重复运行指定场景。

```powershell
npm run build
npm run test:desktop:built -- --case=backup
npm run test:desktop:built -- --case=largeList
```

| 测试入口 | 主要覆盖 |
| --- | --- |
| [单元与集成测试](../tests) | 领域约束、账号隔离、恢复、SQL 回滚、通信增量、模型输入、更新资产与发布失败重试 |
| [workspace](../tests/desktop/workspace.mts)、[settings](../tests/desktop/settings.mts) | 页面、小窗口、示例、临时凭据的保存、重启、注销 |
| [largeList](../tests/desktop/large-list.mts)、[approval](../tests/desktop/approval.mts)、[backup](../tests/desktop/backup.mts) | 25,000 行客户、过期审批、版本冲突、发送身份、备份恢复与 XLSX 监控 |
| [lead](../tests/desktop/lead.mts)、[generation](../tests/desktop/generation.mts)、[mailbox](../tests/desktop/mailbox.mts)、[website](../tests/desktop/website.mts) | 离线替身模拟搜索、模型、邮箱与网站响应，覆盖取消、跨账号和部分失败 |
| [updates](../tests/desktop/updates.mts) | 用真实更新组件读取离线发布信息，测试前后台弹窗、跨页面下载、重试、未保存内容和任务保护 |

目录版运行前五个场景。其余场景需要测试专用的主进程入口，测试替身不会打入发布应用。每个场景使用临时用户目录和合成数据。设定 `INTELMAIL_SCREENSHOTS` 后会把指定节点的界面截图保存到该目录。自动测试不能代替真实服务商授权、真实投递、系统签名及跨版本安装升级验收。

运行 `npm run benchmark` 前先停止其他构建。按相同机器、Node 版本、样本、编译配置和负载比较中位数。序列化字节数便于复核补丁大小，不代表 Electron 底层真实网络流量。
