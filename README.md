# DSH Bridge Studio

一个用于 Windows 本机的 DSH、QQ 和微信桥接整合项目。插件实际运行文件、聊天导出与处理工具、语音模型和自有管理网页统一放在本项目内，根目录提供成对的启动与关闭脚本。

当前仓库按 **Private** 使用；没有发布公开网站或开放公网管理接口。控制台默认只监听 `127.0.0.1:3190`。

## 功能

- 总览 DSH、SnowLuma、QQ 大号、QQ 小号与微信个人号代聊的状态。
- 按依赖顺序启动，复用已有进程；逐项记录需要登录、配置或处理的情况。
- 修改 QQ 私聊白名单、模型参数、二代仿真设置和人物卡正文。
- 修改 SnowLuma 运行参数、两套账号的 OneBot 配置，并连接其管理 API。
- 修改微信账号、接收好友、群聊、人设与规则；管理 dsh-im 微信机器人扫码、重连及工作区/模型/预设。
- 独立启动和停止 QQ 实时提取器、QQ 聊天查看器、微信聊天导出 GUI。
- 使用项目内的 rust-silk 与 SenseVoice Small Int8 处理微信语音；从带本人身份标记的聊天 JSON 生成本地 Prompt 草稿。
- 调用已有 QQ 表达分析工具，生成新目录中的分析结果，保留原始记录。
- 配置保存前检查版本并保留备份；凭据不发送到网页参数编辑器，掩码不会替换原值。
- 全局“允许 DSH 自动回复”开关：关闭后保持插件监听，阻止新的平台发送并取消旧生成任务；恢复时按最新双向上下文重新判断，允许选择不回复。
- 在网页内选择 QQ/微信账号与会话、设置格式和媒体选项、创建导出、查看进度、取消任务及打开输出目录。
- 各服务保留原管理页面入口，微信原导出窗口也可以继续使用。

## 双方互动分析

第二版增加文件/目录上传、说话风格对比、连续发言与追发分布、五类回应投入、有原文证据的AI报告与关键内容提取。API配置保存地址/模型并部分打码回显Key；支持“导入并生成AI报告”和Markdown/HTML/JSON导出。[第二版说明](docs/chat-insights-v2.md)。

运行根目录 `Start-Chat-Insights.cmd`，或在控制台进入“双方互动分析”。支持 QQ/微信结构化导入、双方基础统计、主动联系、话题、生活分享、关注与回应、月度时间线，以及原文复核、校正、合并和报告下载。按账号统计，包含 DSH 代发。

语义分析可以连接本机 DSH 或自行配置 OpenAI 兼容 API；基础统计不需要 API Key。经本人开启后，同账号同会话的导出完成可自动更新。`Stop-Chat-Insights.cmd` 暂停分析及自动任务，已有报告和桥接保留。模型识别结果有待复核标记，不将消息量或回复速度换算为“在意程度概率”。

[完整使用方法、统计口径与覆盖边界](docs/chat-insights.md)。源码位于 `packages/chat-insights`，上游原始源码位于 `third_party/chat-analysis`；本机分析库和 Key 位于被 Git 忽略的 `.local/chat-insights`。DSH/Agent 只读分析流程见 `skills/chat-insights/SKILL.md`。

## 目录

```text
apps/control-center/          自有本地前端与管理后端
packages/reply-control/       QQ、微信共用的接管状态、代际校验与发送屏障
runtime/                      本机实际运行文件与数据，全部排除在 Git 外
  python312/                  独立 Python 基础运行环境
  qq/                         QQ 桥接、SnowLuma、MCP、账号配置和已有 QQ 记录
  qq-chat-exporter/            QQChatExporter Framework 与独立查看器
  wechat/                     微信插件、三套独立 Python 环境、导出及 Prompt
  wechat-media/               rust-silk、SenseVoice 模型及本地语音缓存
  devtools/                   原工作区的开发工具与缓存
  migration-backups/          迁移前的安装、配置与回退副本
plugins/qq-bridge/             QQ 桥接及 qq-agent-presets / qq-mode-console
plugins/dsh-im/                dsh-im 源码快照
plugins/wechat-personal/       Windows 微信个人号桥接源码快照
plugins/local-dsh-mcp/         本机 MCP 配置模板与生成器
tools/wechat-chat-export/      聊天导出工具源码快照
tools/wechat-local/            本机导出与个人 Prompt 辅助脚本
integrations/qq-launchers/     双账号启动与进程检查适配
tools/wechat-skill-distill/    固定提交的上游子模块
integrations/snowluma/         SnowLuma 的许可与接入说明
scripts/                      本机启动、路径初始化与辅助脚本
sources.lock.json             上游地址、固定提交和许可记录
.local/                       仅本机的路径与运行信息，不进入 Git
```

## 本机使用

1. 双击根目录 `Start-Bridge-Studio.cmd`，管理页在 `http://127.0.0.1:3190` 打开。
2. 总览按依赖顺序启动 DSH、SnowLuma、QQ 大号、小号和已配置的微信代聊。也可以双击 `Start-All.cmd` 打开网页并启动这些桥接服务。
3. “导出与个人 Prompt”页独立管理聊天提取、查看、微信语音资源和本地分析入口。
4. DSH 桌面应用、QQ、微信客户端仍使用本人已有安装和登录状态。插件及配套 Node/Python/模型位于 Studio 内；客户端应用本身属于外部前置条件。
5. 首次账号接入、微信扫码和 SnowLuma 登录由本人在对应界面完成。资料未填齐的微信代聊会显示“待配置”。

### 根目录脚本

以下脚本全部位于各插件子文件夹之外。脚本会连接同一个本机管理后端，复用已运行的实例；失败时保留窗口显示原因。

| 用途 | 启动 / 操作 | 关闭 |
|---|---|---|
| 自有统一管理网页 | `Start-Bridge-Studio.cmd` | `Stop-Bridge-Studio.cmd` |
| 全部桥接服务 | `Start-All.cmd` | `Stop-All.cmd` |
| SnowLuma | `Start-SnowLuma.cmd` | `Stop-SnowLuma.cmd` |
| 两条 QQ 桥接 | `Start-QQ-Bridge.cmd` | `Stop-QQ-Bridge.cmd` |
| QQ 大号 / 小号 | `Start-QQ-Main.cmd` / `Start-QQ-Small.cmd` | `Stop-QQ-Main.cmd` / `Stop-QQ-Small.cmd` |
| 微信个人号代聊 | `Start-WeChat-Bridge.cmd` | `Stop-WeChat-Bridge.cmd` |
| QQ 实时聊天提取 | `Start-QQ-Chat-Exporter.cmd` | `Stop-QQ-Chat-Exporter.cmd` |
| QQ 导出记录查看器 | `Start-QQ-Chat-Viewer.cmd` | `Stop-QQ-Chat-Viewer.cmd` |
| 微信聊天导出 GUI | `Start-WeChat-Chat-Exporter.cmd` | `Stop-WeChat-Chat-Exporter.cmd` |
| 微信 Prompt / QQ 表达分析 | `Build-WeChat-Prompt.cmd` / `Process-QQ-Records.cmd` | `Stop-Record-Processing.cmd`，或关闭处理窗口 |
| 状态与导出目录 | `Check-Bridge-Studio.cmd`、`Open-QQ-Exports.cmd`、`Open-WeChat-Exports.cmd` | 文件夹窗口自行关闭 |

`Stop-All.cmd` 按反向依赖停止桥接，保留管理网页、DSH、QQ/微信客户端及聊天导出任务。若要关闭网页，最后使用 `Stop-Bridge-Studio.cmd`。dsh-im 随 DSH 加载，在网页“微信机器人”页管理连接，不另启动一个重复进程。

### 聊天提取与处理

- QQ 实时提取使用 Framework 专用启动器，需要先自行退出正在运行的普通 QQ，再通过新入口打开并登录。程序不会替用户强行退出 QQ。新启动的实时提取网页端口为 `40652`；查看器为 `40653`；内部桥端口为 `40655`。端口冲突会报错，不结束占用端口的其他进程。
- `Stop-QQ-Chat-Exporter.cmd` 通过已核对的 NapCat 本机管理接口停用 QCE 插件，QQ 窗口保留；正在导出时应先等待任务完成。旧启动环境或启用了 NapCat 双重验证时，请按提示在原生窗口处理。
- 微信导出工具和语音资源分别位于 `runtime/wechat` 与 `runtime/wechat-media`。导出或资源处理忙碌时，关闭入口会拒绝中断；空闲窗口通过自身事件循环退出。
- 微信 Prompt 入口让本人选择 JSON，沿用 `resolved`、`is_self=true` 和纯文本类型等身份检查，只生成新草稿。QQ 分析沿用此前整理在 `runtime/qq/chat-exports/raw` 的数据格式与联系人范围；当前入口不自动把任意格式的新文件认作本人记录。
- 本次迁移只搬运和校验原数据，没有重新分析私人聊天。分析与 Prompt 功能只在本人点击后运行，结果保存在新的时间戳目录。

### 本机数据位置

| 内容 | Studio 内的位置 |
|---|---|
| 微信聊天导出与媒体 | `runtime/wechat/data/exports` |
| 微信 Prompt 与分析清单 | `runtime/wechat/data/persona` |
| 微信个人号配置 | `runtime/wechat/data/personal-bot/config` |
| 微信语音解码器 | `runtime/wechat-media/tools/rust-silk.exe` |
| SenseVoice 与识别缓存 | `runtime/wechat-media/models/sensevoice`、`runtime/wechat-media/cache` |
| 已有 QQ 原始记录与分析 | `runtime/qq/chat-exports` |
| QCE 新导出、定时导出、用户状态 | `runtime/qq-chat-exporter/exports`、`scheduled-exports`、`user-data` |
| QQ 两套配置与角色 | `runtime/qq/dsh-qq-bridge/config.json`、`instances/small/config.json`、`roles` |
| SnowLuma 账号与 OneBot 配置 | `runtime/qq/SnowLuma-v2.0.2-win-x64/config` |
| 迁移及校验记录 | `.local/migrations/2026-11-07` |

旧 DSH-QQ/DSH-WeChat 的插件入口、旧启动脚本及 C 盘旧语音目录链接已清理。迁移备份中的旧虚拟环境、重复模型、旧 QQ 导出发行包、SnowLuma 安装压缩包及被替代的管理页程序也已按清单删除，文件逻辑大小合计约 1.79 GB。

保留的兼容入口均不含第二份程序数据：`D:/Anything/DSH-QQ/workspace` 仍是 9 个历史 DSH 会话的工作目录链接；QCE 的 `~/.qq-chat-exporter` 是其固定用户目录到项目内 `user-data` 的链接；DSH 的插件注册入口继续指向本项目。当前客户端安装、全部聊天原件、角色、Prompt、账号状态与独有配置归档均保留。清理清单及逐文件指纹位于 `.local/cleanup-2026-11-07.json`。

### 本人接管与 DSH 自动接管

页面顶部开关在每个页面都可见。首次升级保持“本人接管”，开启桥接进程和允许自动回复是两项独立操作。

1. **关闭开关：** 先写入持久暂停状态；发送端在实际提交前复查，旧代队列和迟到结果失效。QQ 撤销旧工具能力并停止已登记任务，微信个人号取消自有 headless 进程，微信机器人停止本通道拥有的任务与延迟投递。插件继续接收并在本机记录获准会话。
2. **本人回复：** 当前账号发出的消息进入上下文，不作为新的机器人指令唤醒。QQ 在恢复时还会读取当前会话最新的双向历史作为补充。
3. **重新开启：** 交给 DSH 的是新的判断任务。它会看到期间双方对话及“可能已由本人处理”的指引；不直接补发旧草稿。已处理、无需参与时可以保持静默。

完整接管日志保留在 `.local/reply-control/journal`，恢复提示采用最近的有界上下文窗口；日志不会进入 Git。通道切换失败或旧进程没有加载保护时，页面会显示待处理状态并阻止贸然恢复。微信机器人升级后需要正常重启 DSH 一次；页面会核对模块文件与宿主启动时间。

发送屏障覆盖本项目管理的发送链路。已经交给 QQ/微信平台的请求无法撤回；遇到不可立即取消的窗口操作，页面会显示正在确认暂停。确认收尾后再进行需要独占窗口的手动操作。

### 页面内导出

“导出与个人 Prompt”页支持直接操作：

- **QQ：** 读取实时提取账号的好友、群聊，按时间范围导出 JSON/TXT/HTML/Excel、流式 JSONL 目录或 HTML ZIP，选择图片/语音/视频/文件下载，查看并取消任务。联系人选择绑定读取时的账号，账号变化需要重新读取。
- **微信：** 读取本机账号，核对实际连接账号后列出可导出会话，按稳定 ID 选择，设置媒体与本地语音识别。每次写入新的任务目录，同时保留 JSON、TXT 和 Markdown。
- **任务：** 任务记录落盘；重载管理网页可以继续查看。异常退出的 worker 会标成中断，不会自动重跑。取消会等待当前数据库或音频步骤结束，再清理临时密钥缓存；清理失败会明确提示。

QQ 实时提取框架与 SnowLuma 不能同时接入同一 QQ。页面提供“暂停自动回复并准备 QQ 导出”来停止桥接与 SnowLuma；随后由本人退出普通 QQ 并通过提取入口登录。原 QCE 页面、QQBridge/SnowLuma 管理页、微信管理页及原导出 GUI 都保留跳转/启动入口。

路径映射保存在被 Git 忽略的 `.local/installations.json`。在另一台已准备相应插件运行目录的 Windows 电脑上，可运行：

```powershell
.\scripts\initialize-local.ps1 -QQRoot "D:\YourQQWorkspace" -WeChatRoot "D:\YourWeChatWorkspace" -DSHRoot "D:\YourDSHInstallation"
.\scripts\start-control-center.ps1
```

本机已经独立重建三套 Python 虚拟环境，其基础 Python 与 Node 都在 Studio 内。GitHub 仓库不携带这些私有运行区；仅克隆源码不能恢复聊天、账号和模型，也不会自动安装 SnowLuma 的专有发行组件。

## 从 GitHub 获取

```powershell
git clone --recurse-submodules https://github.com/XuRiddle/DSH-Bridge-Studio.git
cd DSH-Bridge-Studio
npm --prefix apps/control-center ci --ignore-scripts
```

风格提炼上游没有附明确许可证，因此以固定提交子模块保留来源，不把它的源码复制进本仓库并改称自有许可。上游的版本与获取方式见 `sources.lock.json`。

## 使用边界

- 好友代聊与本人远程操作 DSH 是不同通道。受限适配可通过 apps/control-center/runtime-adapters/install-chat-only.ps1 安装到既有微信工作区。个人号代聊需安装本项目的受限运行适配，不靠修改人设文本来限制工具。
- 真实账号和目标好友未核对时，微信代聊入口会保持“待配置”。
- 关闭统一控制台不会自动关闭已启动的桥接。一键停止关闭桥接程序，不退出 DSH 或 QQ/微信客户端。
- SnowLuma 原生 WebUI 禁止 iframe；本项目使用自己的管理表单，并保留独立打开原生控制台的入口。
- 聊天导出、账号数据库、API key、Token、Cookie、私人角色、语音库、模型、迁移备份与缓存保留在本机，不进入源码仓库。
- 配置“保存成功”与“运行中已生效”分开显示；修改端口或连接参数后可能需要手动重启对应实例。
- 当前对话中的离线验证不能替代真实登录、收发和权限行为验证。

## 开发与验证

```powershell
npm --prefix apps/control-center test
npm --prefix apps/control-center run check
# 本机已经迁移好的 Python 环境：
.\runtime\wechat\runtime\venv-bot\Scripts\python.exe -B -m unittest discover -s apps/control-center/tests -p test_chat_only_gateway.py
.\runtime\wechat\runtime\venv-export\Scripts\python.exe -B -m unittest discover -s apps/control-center/tests -p test_export_appdata.py
# 只改变模拟状态的前端演示：
npm --prefix apps/control-center run demo
```

## 鸣谢与第三方许可

感谢以下项目及其作者的工作。本项目的整合前端和运行适配不代表这些项目的官方发行，也不改变各上游项目的许可证。

| 项目 | 本项目用途 | 来源与许可 |
|---|---|---|
| DeepSeek Harness | Agent 宿主、插件与会话管理 | [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，MIT，以实际发行许可为准 |
| ChatLab | 聊天交换格式、本地接口设计参考；原始源码位于 third_party/chat-analysis/ChatLab | [ChatLab/ChatLab](https://github.com/ChatLab/ChatLab)，AGPL-3.0 |
| WeLink | 双向主动开场、回复节奏与时间线设计参考；原始源码位于 third_party/chat-analysis/WeLink | [runzhliu/welink](https://github.com/runzhliu/welink)，AGPL-3.0 |
| WeChat Chat Analyzer Skill | Python 双向统计和 Agent 报告流程参考；原始源码位于 third_party/chat-analysis/wechat-chat-analyzer | [UniUni2000/wechat-chat-analyzer](https://github.com/UniUni2000/wechat-chat-analyzer)，MIT |
| qq-bridge / Derpyu520 | QQ 与 DSH 桥接、安全聊天预设、QQ 控制台 | [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge)，保留完整 MIT 及第三方边界说明；归档包含本机的双账号改动 |
| SnowLuma | 本机 QQ 互操作运行环境与 OneBot 接口 | [SnowLuma/SnowLuma](https://github.com/SnowLuma/SnowLuma)，源码可见非商业许可；原生组件另受 EULA 约束，不随本仓库分发 |
| QQChatExporter / shuakami | QQ 实时聊天、媒体提取与离线查看 | [shuakami/qq-chat-exporter](https://github.com/shuakami/qq-chat-exporter)，本机沿用 v6.3.2，GPL-3.0 |
| NapCatQQ / NapNeko | QCE Framework 使用的 QQ 接入组件 | [NapNeko/NapCatQQ](https://github.com/NapNeko/NapCatQQ)，本机组件 v4.18.28，Limited Redistribution License，保留独立许可 |
| dsh-im / xmanrui | 微信 iLink 机器人入口及 IM 管理 | [xmanrui/dsh-im](https://github.com/xmanrui/dsh-im)，MIT，保留第三方声明 |
| dsh-wechat-bot / huaqian695-sudo | Windows 微信个人号消息桥接 | [huaqian695-sudo/dsh-wechat-bot](https://github.com/huaqian695-sudo/dsh-wechat-bot)，MIT |
| wechat-chat-export / zhuzhangxue | 本地聊天导出 | [zhuzhangxue/wechat-chat-export](https://github.com/zhuzhangxue/wechat-chat-export)，Apache-2.0 |
| wechat-skill-distill / xmh1011 | 从导出文件生成风格草稿 | [xmh1011/wechat-skill-distill](https://github.com/xmh1011/wechat-skill-distill)，未找到明确许可证，保留固定提交引用 |
| wechatauto-replica / fanyuantaier | Windows 微信读取与界面操作依赖 | [fanyuantaier/wechatauto-replica](https://github.com/fanyuantaier/wechatauto-replica)，Apache-2.0，由上游依赖清单安装 |
| rust-silk | 语音解码 | [Wangnov/rust-silk](https://github.com/Wangnov/rust-silk)，BSD-3-Clause，以导出工具保留的第三方声明为准 |
| sherpa-onnx / SenseVoice | 本地语音识别 | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice)，各软件与模型分别适用原许可 |

完整许可证保留在各源码目录。自有整合部分与第三方目录分别适用其许可，不能将整个仓库一概重新声明为同一许可证。详见 `THIRD_PARTY_NOTICES.md`。

## 本机适配说明

`scripts/install-runtime-adapters.py` 安装项目内模型路径及安全端口适配，保留修改前文件与哈希。`scripts/migrate-dsh-links.py` 只用于这次已有安装的路径切换，拒绝替换意外的目录；日常启动无需重复执行迁移脚本。需要重新生成 MCP 路径时执行 `node scripts/generate-mcp-config.mjs`，生成文件被 Git 忽略。

本次接管升级验证：控制中心 27 项测试、QQ 真实桥接函数的 5 项接管测试与 14 项既有审计用例、微信机器人通道 196 项测试、微信个人号接管 5 项测试、微信导出器 52 项既有测试及 2 项取消测试通过。已通过离线页面的 QQ/微信导出、取消、跨页面开关及 390 px 窄屏验证；真实本机账号发现与语音资源预检通过。测试未向真实好友发送消息，也未自动导出或重新分析私人聊天。实际导出及模型判断仍由本人在选定账号、会话后触发；微信个人号需先填齐本人信息与目标会话。

## 界面预览

下图是离线模拟状态，不代表实际账号在线或已完成真实收发。

![统一控制台离线演示](docs/screenshots/overview-demo.png)

![聊天工具管理页离线演示](docs/screenshots/tools-demo.png)

![统一接管与页面内导出离线演示](docs/screenshots/unified-controls-desktop.png)

双方互动分析预览使用合成聊天，展示事件分类与校正流程，不代表本人或好友的真实统计。

![双方互动分析合成示例](docs/screenshots/chat-insights-overview.png)

[查看390px窄屏预览](docs/screenshots/chat-insights-mobile.png)
