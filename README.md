# IntelMail

Windows AI 客户研究、开发信创作与人工审批桌面端。Electron + React + TypeScript + Pi SDK + SQLite。

## 开发

需要 Node.js 24、npm、Windows 10/11 x64。

```powershell
npm ci
# 若 Electron 二进制未自动下载：
node node_modules/electron/install.js
npm run dev:desktop
```

`npm run dev` 仅启动浏览器界面预览（http://127.0.0.1:5173），无邮件和模型调用权限。浏览器首启载入示例，桌面首启为空。示例客户永久禁止真实发送。设置中的“进入真实工作区”仅清除示例，不可清空真实业务数据。

```powershell
npm test                 # 领域规则、网络边界、Pi 无工具会话
npm run build            # 类型检查、前端构建、桌面编译
npm run start            # 打开已构建桌面端
npm run test:desktop     # 独立临时用户目录，验证真实 Electron / IPC / SQLite / 重启保存
npm run pack:dir         # release/win-unpacked/IntelMail.exe，正式进程名，不安装、不发布
npm run pack             # release/ 下生成 Windows 安装程序，不发布
```

## 本次实现

- 简约双栏审批界面，搜索、筛选、批量选择、编辑、批准、驳回意见和历史版本。
- CSV / XLSX 导入，邮件格式校验、按邮箱去重、手工添加客户。
- 公司、产品、签名与写作约束。
- Pi SDK 实际会话；禁用工具/扩展/项目上下文；统一 ModelRuntime、加密 CredentialStore、多服务商 API / 订阅 OAuth 和 OpenAI 兼容端点。
- 用户提供官网的受限研究：读取 robots.txt、官网及最多两个同站产品/关于页面；保存来源与获取时间。仅 HTTPS 公网，DNS 解析后固定地址连接，禁止跨域跳转、限制超时和体积。
- SMTP TLS 连接测试、经审批版本队列、间隔、每日上限、暂停/恢复、取消排队、禁止联系。
- 发送结果不确定时暂停队列并标记待核查，不盲目重试；重启默认暂停队列。
- SQLite 本地持久化；API Key / OAuth access 与 refresh token / SMTP 授权码使用 Electron safeStorage（Windows DPAPI）加密。业务正文和客户资料未做整库加密。
- GitHub Release 更新检查、自动下载、用户确认安装；启动和每 4 小时检查，退出不自动安装。

配置真实公司资料、真实客户官网并完成模型服务商登录后，选中客户点击“研究与写信”。联网请求和模型调用会发送必要资料并产生相应服务商费用，未配置不会调用。批准与发送分开；已批准邮件一旦修改，生成新版本并重新审批。

### 模型登录

桌面端进入 **设置 → 登录配置**。服务商列表、API Key / OAuth 能力及模型目录来自已安装的 Pi SDK，不硬编码所有厂商都支持订阅。

- 登录配置与任务模型选择分开。支持搜索、全部 / OAuth / API Key 筛选、账号列表、切换、登出和删除。
- API Key 经服务商的标准多步骤提示输入，支持额外配置、选择项；“已配置”仅表示保存成功，不代表已验证余额或 API 可用性。
- OAuth 支持授权地址、设备码、手工回调输入、取消与超时。需要用户点击“在浏览器授权”并亲自完成服务商授权；不自动操作浏览器登录。
- 登录和研究使用同一个 ModelRuntime。OAuth 续期走 SDK 与加密凭据存储的串行修改路径；生成过程中禁止更改账号，避免刷新令牌错配。
- IntelMail 不读取星环或全局 Pi 的 auth.json。旧版 IntelMail 加密 API Key 会迁移一次，迁移成功后删除旧条目。
- “登出”取消当前生效账号，但保留本机保存的账号供切回；“删除”才移除该账号本机凭据。两者不等于撤销服务商端授权。
- 自定义接口独立使用 `custom` 服务商，不允许把官方订阅令牌通过 Base URL 覆盖发送给第三方。
- 浏览器模式只展示无凭据的目录预览，不能登录或保存密钥。`node scripts/sync-model-catalog.mjs` 可同步公开预览目录；桌面端始终从运行时读取。
- 当前不查询和展示账号余额/额度，不编造账户余量。真实服务商授权与模型调用仍需用户账号联调；自动测试采用模拟 OAuth 适配器及不发送给服务商的测试 Key。

### Codex 官方 Gmail 插件适配

桌面端进入 **邮箱 → 使用 Codex Gmail 插件连接**。需要本机已安装 Codex、已登录，并在 Codex 中安装和授权官方 Gmail 插件。IntelMail 通过 Codex 文档化的本地 App Server 接入该连接；不是复制插件描述文件后声称接入，也不读取、导出或复制 Codex/Pi Halo 的登录令牌。

- 已验证的组合：Codex CLI `0.167.0-alpha.3.2`、官方 Gmail 插件 `0.1.10`。该 App Server 接口仍属试验性接口，依赖 Codex 安装和账号权限，后续 Codex 更新可能需要适配。
- 通过 `initialize`、`app/installed`、`app/read` 检查 Gmail 的有效 `enabled/callable` 状态及只读工具标注；经 `mcpServer/tool/call` 直接调用已授权工具，不启动模型 turn，也不让模型代替队列决定发信。
- Codex 作为独立受控子进程运行，使用用户自己的官方 Codex 账号服务。环境只传必要系统变量和系统代理，不继承 Pi/OpenAI API Key 等无关凭据；不修改全局 Codex 配置。禁用 hooks、外部 MCP 配置及执行工具，使用只读沙箱、临时会话，并拒绝服务端发起的任意执行/审批请求。
- 自动收件仅调用 `get_profile`、`search_emails`、`read_email`。阅读及手动已读标记使用独立受限会话，只通过 `batch_modify_email` 修改单封邮件的 `UNREAD` 标签，并回读确认；不允许任意标签、归档、删除或批量操作。发信只由 Mailer 的已批准版本调度调用 `send_email`（客户队列及手动邮件共享同一发送锁、间隔和每日限额），固定收件人、主题和 UTF-8 纯文本，不附加抄送、密送、附件或模型润色。不提供通用工具调用或携带任意发信内容的 IPC；手动发送请求仅接受已持久化草稿 ID 和版本。
- 发信前再次核对连接账号；连接切换、进程中断或账号变化会暂停队列。服务商返回邮件 ID 才确认发送成功；超时/中断/不明确错误不自动重发。连接账号元数据在本地加密保存，草稿与审计使用本机 SQLite 业务存储，不复制访问令牌；断开适配不会登出 Codex 或撤销 Google 授权。
- 邮件通过 OpenAI 的官方 Gmail 连接处理，受该连接和账号的服务条款约束。IntelMail 不把收件内容作为模型提示词。收件和发件不绕过 Google/OpenAI 的授权政策。
- Gmail 只保留此 Codex 连接方式。旧的独立 Google API 客户端导入、浏览器 OAuth、令牌刷新及发送通道已移除；启动时删除本机对应的旧加密配置与令牌，将旧 Gmail API 通道迁移为 Codex Gmail 并保持队列暂停。不删除云端 Google 项目，不撤销 Codex 的授权。

参考：[OpenAI 官方 Gmail 插件](https://github.com/openai/plugins/tree/main/plugins/gmail)、[Codex App Server](https://learn.chatgpt.com/docs/app-server)。已完成本机真实连接、收件列表与正文读取检查；未自动发送真实邮件，发信仍需用户审批后联调。

### 收件箱与自动同步

- 阅读优先布局：连接配置收进工具栏设置，列表 / 正文分别滚动；窄屏可返回列表。正文按纯文本显示，保留 HTML 段落，不加载远程图片、脚本或附件。
- 软件运行并连接期间，主进程每 30 秒同步最近 20 封收件邮件，切换其他页面后仍继续；这是定时轮询，不是服务商推送，也不是全量离线同步。退出软件后停止。
- 首次加载建立基线，不把历史邮件全部当作新来信。新邮件有页内横幅、通知角标及系统支持时的隐私友好桌面提醒（只显示数量，不暴露主题、发件人或正文）。提醒可关闭，不会切换或滚动正在阅读的邮件。
- 明确显示已读 / 未读，支持全部 / 未读 / 已读筛选及数量统计（均指最近 20 封）。打开后异步同步已读，正文不必等待标签修改；可手动改回未读。只有服务端回读确认后才更新标记，缺少权限或修改失败会提示，不伪造本地成功。
- 连接和账号变更时清空 RAM 缓存，过期请求不能回填到另一个账号。并发刷新合并；同步失败保留现有内容并退避重试，不触发发送或模型调用。状态修改失败不自动重复写入。此处不影响发信审批及不确定发送不自动重试规则。

### 固定格式客户名单自动导入

桌面版会自动监控桌面上的 `14.阿波罗交接名单893人.xlsx`。按该表第一行固定表头读取：`First Name` + `Last Name` 作为联系人，`Company Name` 作为公司名称，`Email`（兼容 `Email Address`）作为邮箱，`Address` 的最后一段作为国家/地区，`Title` 作为职位/行业。网站留空；公司地址和电话暂不写入客户字段。文件保存后系统会自动读取并添加有效邮箱行，已有相同邮箱不会重复添加；部分写入中的文件会等下次修改后重试。启动软件时也会读取一次。不要改变表头名称；以后只需更新该 Excel 内容即可。

“导入客户”按钮仍可对其他 CSV/XLSX 使用 AI 表头识别和导入预览。

### 手动写信、草稿与回复

- 邮箱工具栏 **写邮件**：输入单个收件邮箱、主题及纯文本正文，可保存本机草稿；**草稿与发件** 可重新打开编辑或查看提交结果。这不是 Gmail 云端草稿或全量已发送文件夹。
- **审核发送 → 确认并发送** 两步确认。保存修改会增加版本、使旧审批失效；服务端检查当前版本、账号、发信限额并记录提交。明确发送一封手动邮件不会恢复其他暂停的客户队列。
- 阅读器 **回复**：从真实原邮件读取 `Reply-To`（没有则使用 `From`），仅支持唯一合法邮箱。收件人、原主题与 Gmail 原消息 ID 绑定，使用官方 `send_email.reply_message_id` 保留会话。只提交本次新增正文，插件会自动附上原信引用；不默认回复全部，不增加抄送或密送。
- 草稿、审批版本、发送状态和服务商邮件 ID 持久化到现有 SQLite。账号切换、旧版本、发信中的修改均会阻止提交；收到服务商邮件 ID 才记为已发送，接受提交不等于送达。超时或异常结果标记待核查、暂停队列且不自动重发；重启时遗留的发送中状态也转为待核查。
- 收到或已发送的原邮件不可原地编辑。本次发信与回复通过模拟 RPC 的真实桌面 IPC 测试，尚未自动发送真实测试邮件。

### 邮件连接与系统代理

- Gmail：`smtp.gmail.com:465` 开启隐式 TLS；或 `587` 关闭隐式 TLS、强制 STARTTLS。使用完整邮箱账号和应用专用密码，不是 Google 网页密码。
- SMTP 测试与发送均经 Electron `session.resolveProxy()` 查询同目标主机/端口的系统代理规则（含 PAC / bypass）。使用 Nodemailer 原生 HTTP/HTTPS CONNECT、SOCKS4/5 支持；只采用首选路由，代理失败不自动直连。SOCKS 适配器显式注册，HTTPS 代理证书与 SMTP 服务器证书均保持校验。
- 测试不会发邮件。邮箱配置未保存时阻止测试旧配置；成功保存后清空表单中的密码文本，但保留加密凭据。测试有单次并发保护和连接、欢迎消息、空闲超时；结果保留在设置页，显示目标、代理路由与耗时，区分连接/TLS/认证失败。
- 提供账号时强制完成 SMTP AUTH 后才报告认证成功；对方不提供 AUTH 不能被误报为登录成功。STARTTLS 失败立即中止，不发送明文 AUTH。
- `PROXY ...` / HTTP `CONNECT 200` 不代表远端 SMTP 已连通，也不代表代理实际出站一定经过节点。代理仍可按进程、域名或端口分流；Google 网页 443 成功不是 SMTP 465/587 的验证。开发模式进程为 `electron.exe`；检查代理是否对此进程有强制直连规则，正式目录版进程为 `IntelMail.exe`。
- 定位时先不带账号测试 TCP → CONNECT → TLS / SMTP 欢迎消息，再做认证。独立 curl/OpenSSL 和应用都在 AUTH 前失败时，应继续检查代理实际出站规则及节点 SMTP 端口策略，而不是反复更换授权码或禁用 TLS 校验。Gmail 请使用上述 Codex 插件连接，无需独立 Google OAuth 应用配置。

实现参考：[Nodemailer 代理文档](https://nodemailer.com/smtp/proxies)、[Electron 系统代理 API](https://www.electronjs.org/docs/latest/api/session#sesresolveproxyurl)、[EmailEngine SMTP 连接管理](https://github.com/PostalSys/emailengine/blob/master/lib/email-client/smtp-pool-manager.js)、[Nodemailer #1684 代理 socket 欢迎消息交接问题](https://github.com/nodemailer/nodemailer/issues/1684)。回归测试覆盖 CONNECT 与 SMTP 欢迎消息同包抵达、TLS 前不发送 AUTH。

### 导入列

首行为表头，支持以下英文或中文列名：

| 英文     | 中文     | 要求                 |
| -------- | -------- | -------------------- |
| name     | 公司名称 | 必填                 |
| email    | 邮箱     | 必填，格式正确       |
| website  | 网站     | HTTPS 官网，研究必需 |
| contact  | 联系人   | 可选                 |
| country  | 国家     | 可选                 |
| industry | 行业     | 可选                 |

批次中任意非法行会拒绝整个批次；重复邮箱跳过。当前按固定列名匹配，尚无可视化字段映射。XLSX 读取首个工作表。

## 尚未实现 / 发布前必须完成

这是可运行的第一阶段开发版，不是完整产品：

- Gmail 经 Codex 官方插件接入，已验证真实收件及已读状态接口；手动编辑、本机草稿、经审核发送和会话回复已接入，真实发送仍需用户明确确认联调。IMAP / Microsoft Graph、转发、附件和多邮箱尚未接入。
- 模型订阅 OAuth 已接入 Pi 标准登录流程；尚未使用真实用户订阅完成第三方端到端授权与调用验证。真实 API 调用和邮件发送同样仍需用户账号联调。
- 当前仅研究已提供的官网，不含搜索引擎发现、复杂动态网页、新闻或社交网站研究。不绕过访问限制。
- 退订处理、自动退信识别、回复关联、跟进活动、计划任务、富文本和文件附件待实现。
- 当前单一生效发件通道；服务端接受不等于客户送达。SMTP 尚未通过 IMAP 将邮件写入已发送文件夹，核查需要服务商日志及 Message-ID；Gmail API 由 Google 管理已发送邮件。
- 发送失败/不确定结果目前只展示与记录，不提供自动重发按钮，避免重复投递；后续需加入人工核查恢复流程。
- SQLite 当前以事务性快照保存业务状态，适合初期规模，后续需按客户、版本、审批、队列拆表、分页和迁移。
- 首版无数据库迁移，正式自动升级前需补充版本迁移、备份恢复及双版本升级测试。
- 自动更新模块已接线，但尚未发布 Release，也未完成两个真实安装版本之间的更新测试。正式发布须配置 Windows 代码签名和发布者校验。
- `npm audit` 当前有 8 项 moderate，来源为构建工具 minimatch 链和 ExcelJS 的 uuid；上线前需要评估、升级/替换。不要盲目执行 `audit fix --force` 降级整个打包栈。

## GitHub 发布

已按现有 remote 配置 `13075061852/IntelMail`，未推送、未创建 Release。修改 package.json 版本后推送对应 `vX.Y.Z` 标签，Windows CI 测试、打包并创建草稿 Release。确认 EXE、blockmap、latest.yml 完整后人工发布。

代码签名证书放 GitHub Secrets `WIN_CSC_LINK` 与 `WIN_CSC_KEY_PASSWORD`，不得提交到仓库。无证书构建只是开发测试包。当前默认公开仓库更新；私有仓库分发需要额外更新服务，不把 GitHub token 内置客户端。

## 数据与安全

桌面数据库位于 Electron `app.getPath('userData')/intelmail.sqlite`。退出后完整备份用户数据目录；不要删除 WAL 文件进行在线备份。Windows 加密凭据通常不能直接移到另一用户或计算机解密。

渲染进程使用沙箱、contextIsolation、最小 IPC 白名单和 CSP，不开放 Node 或终端；抓取的网页文本仅作为不可信研究数据。Pi 无发信工具。真实发送只能经主进程校验已审批的当前版本。

遵守收件人所在地规则和邮箱服务商的发送政策，正式营销使用前应实现并验证退订及禁止联系处理。
