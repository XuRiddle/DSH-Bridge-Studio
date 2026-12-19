# DSH Bridge Studio

在 Windows 上用一个本地网页管理 DeepSeek Harness（DSH）、QQ 和微信。你可以只做聊天导出和双方互动分析，也可以从自己的历史私聊中提取口头禅、长期记忆和回复习惯，逐个联系人决定哪些资料能用于代聊。

同一位朋友在 QQ 上和你聊游戏，在微信上和你约打球。你可以让两个会话都记住“周六打球”，同时保留各自的称呼、语气、常聊话题和回复节奏。

[快速体验](#快速体验) · [接入真实账号](#接入真实账号) · [随机忙碌](#随机忙碌) · [从聊天记录建立个人资料](#从聊天记录建立个人资料) · [图片与主动分享](#图片与主动分享) · [数据与隐私](#数据与隐私) · [开发与验证](#开发与验证)

![离线演示中的服务总览，可查看各桥接的运行状态、选择启停服务和切换本人接管](docs/screenshots/studio-overview.jpg)

[查看聊天导出](docs/screenshots/studio-exports.jpg) · [查看行为模型](docs/screenshots/studio-behavior.jpg) · [查看跨平台记忆](docs/screenshots/studio-linked-memory.jpg) · [查看窄屏界面](docs/screenshots/studio-mobile.jpg)

## 快速体验

准备 **Git、Node.js 24 和 npm**。以下命令在 PowerShell 中执行，已用 Node.js 24.22.1 验证。演示无需登录 QQ、微信或配置模型密钥。

```powershell
git clone https://github.com/XuRiddle/DSH-Bridge-Studio.git
Set-Location DSH-Bridge-Studio
npm --prefix apps/control-center ci --ignore-scripts
npm --prefix apps/control-center run demo
```

打开 [演示控制台](http://127.0.0.1:3191/)，确认顶部显示 **离线演示**。演示使用临时数据库和合成对话，模拟服务控制、模型提取和投递。建议只用示例数据，结束时在终端按 `Ctrl+C`。

- 在 [个人记忆](http://127.0.0.1:3191/#persona) 选择“课程伙伴（行为演示）”，进入“行为模型”，点击“在本机建模”。完成后可以查看常用联系时段、回复间隔、连发分布和历史回放误差。
- 换到“示例好友”，试用“DSH 提取”，点开证据核对原话。再到“跨平台记忆”关联“示例好友（微信）”，查看哪些记忆可供另一端参考。
- 也可以给“示例好友”选“好朋友”，确认几项模拟提取的资料，再切到“课程伙伴（行为演示）”。在“预览与启用”把 Prompt 来源改成“示例好友”，比较只换语气和点击“知识库跟随 Prompt”后的效果。[查看离线演示截图](docs/screenshots/studio-persona-routing.jpg)

> **下载范围**　GitHub 提供控制台、插件源码、适配脚本、测试和文档。真实账号使用的桌面客户端、插件运行环境、模型、登录状态和私人数据库需在本机另行准备。已配置的电脑可以直接双击 `Start-Bridge-Studio.cmd` 打开 [正式控制台](http://127.0.0.1:3190/)。

## 接入真实账号

### 选择需要的通道

| 通道 | 可以做什么 | 接入条件与限制 |
| --- | --- | --- |
| QQ 大号与小号 | 分别管理白名单、人物卡、模型和 OneBot 参数。在获准私聊中使用个人资料、发送文字和图片 | 已配置的 [SnowLuma](integrations/snowluma/README.md) 和 QQ 桥接。群聊及 `closed-agent` 模式不读取个人资料 |
| 微信个人号 | 在 DSH 私聊中使用记忆、回复节奏和图片分享 | Windows 微信、个人号桥接及[受限运行适配](apps/control-center/runtime-adapters/)。发图依赖可核对的聊天窗口和系统剪贴板 |
| Wechaty 可选插件 | 由已有宿主通过接口投递文字和图片，可接入自己的回复回调 | 需自行提供已授权的宿主、Puppet 和匹配的稳定 ID。与同工作区的桌面桥二选一，详见[接入示例](plugins/wechaty-studio/README.md) |
| 微信机器人 | 通过 `dsh-im` 扫码连接、重连，管理工作区、模型和预设 | 随 DSH 加载，独立于微信个人号的私聊资料和分享计划 |

### 插件来源与桌面版兼容

Bridge Studio 管理网页和接管、人格、记忆、时段逻辑在本项目维护。微信机器人基于社区插件 [@xmanrui/dsh-im](https://github.com/xmanrui/dsh-im)，QQ 使用 [qq-bridge](https://github.com/Derpyu520/qq-bridge) 和 SnowLuma，微信个人号使用 [dsh-wechat-bot](https://github.com/huaqian695-sudo/dsh-wechat-bot) 的本地适配。上游版本记录在 [sources.lock.json](sources.lock.json)。

本项目的桌面安装使用本地链接加载 `@xmanrui/dsh-im`、`qq-agent-presets` 和 `qq-mode-console`。其中 IM 运行副本还包含 Studio 接管保护。插件市场的同名包可能没有本地改动。升级前核对 Desktop 配置所指向的实际目录并备份。控制台通过只读 `studio.guard` 对比已加载的 IM 代码与本机包的 SHA-256，无法核对时仍可读取状态，但禁止从控制台发起扫码、重连和修改机器人配置。

已适配 DSH Desktop `0.3.0-rc.3` 的 Cordis 根上下文和 `models/catalog` 模型目录。人格提取和微信个人号从桌面安装目录定位 ASAR 版 CLI，兼容旧版未打包入口。PATH 中另装的 `dsh` 可能与桌面版本不同。更新控制台代码后，若新页面模块或接口仍返回 404，先确认没有运行中的导出和分析任务，再单独重启控制台并刷新网页。若桌面端已热重载插件，可重新打开 IM 设置页并在管理网页点击“重新检查”。

### 连接已有安装

首次在一台电脑上接入时，先准备好运行目录。下面的路径仅作示例，替换为本机已有的目录，在仓库根目录执行。

```powershell
.\scripts\initialize-local.ps1 -QQRoot "D:\Bridge\QQ" -WeChatRoot "D:\Bridge\WeChat" -DSHRoot "C:\Program Files\DeepSeek Harness"
.\Start-Bridge-Studio.cmd
```

初始化脚本会检查三个目录并写入 `.local/installations.json`。它只登记路径，插件、依赖和账号仍需自行配置。控制台按[运行目录约定](apps/control-center/server/integrations.mjs)查找 QQ 根目录下的 `dsh-qq-bridge`、`SnowLuma-v2.0.2-win-x64` 及微信根目录下的 `runtime` 和 `projects` 等目录。

如果沿用旧安装，请先备份并核对 `plugins/` 与实际运行副本的差异，按[个人记忆的运行时说明](docs/personal-memory.md#身份与运行时)合并适配并保留工作区映射。更新仓库源码后，独立安装的桥接副本仍需同步更新并重启。

1. 在 [正式控制台](http://127.0.0.1:3190/) 的“服务总览”选择所需服务，点击“启动所选”。首次登录或扫码在对应客户端完成。
2. 核对实际登录账号、允许联系的好友和私聊权限。管理页能连接、桥接在运行、账号已登录、允许自动回复是四个独立状态。
3. 初次使用时保持 **本人接管**。确认目标联系人和回复设置后，再打开页顶的“自动回复”。启动服务不会替你开启这个开关。

关闭自动回复后，受管桥接继续监听获准会话，待发的旧回复失效。重新开启时会结合最新上下文判断是否需要回复。已提交给平台的内容无法通过这个开关撤回。

## 随机忙碌

在“服务总览”展开“随机忙碌”，设置全局默认概率和最短、最长等待分钟数。例如填 **35%、2 分钟、8 分钟**，使用这条规则的私聊每轮有 35% 的概率从 2 到 8 分钟之间均匀随机选一个时长，等到时间再交给原来的回复流程。其余轮次按原节奏处理。不会给对方发“我在忙”之类的提示。

在[全局设置面板](docs/screenshots/studio-busy.png)点击“按关系或联系人设置”，或打开 **个人记忆 → 随机忙碌**。先选联系人，页面顶部会显示这个私聊实际使用的规则及其来源。每轮只应用一套规则。

### 按星期和时间段调整

在“服务总览 → 随机忙碌 → 全局时段”添加日程，或在“个人记忆 → 随机忙碌”打开“关系时段”“联系人时段”设置例外。可以从上课、晚间、睡眠三个示例开始修改，保存后才生效。新安装和旧版升级都不会预设不回复时段。

![离线演示中的全局时段编辑器，包含工作日上午上课、每天晚间和跨午夜睡眠](docs/screenshots/studio-busy-schedule.png)

**自动回复概率**决定这一轮是否交给原有回复流程。设为 **0%** 表示不自动回复，时段结束时不补发。**忙碌概率**决定进入回复流程后是否额外等待。若希望及时回复，设自动回复概率 **100%**、忙碌概率 **0%**。实际是否发出仍受接管、权限、模型判断和客户端状态约束。

**匹配顺序**为联系人时段 → 关系时段 → 全局时段。没有时段命中才使用联系人常规 → 关系常规 → 全局常规。各层概率不会相乘。例如，全局睡眠为每天 23:00–次日 07:00，想在睡前继续回复恋人，可在“恋人 / 伴侣”的关系时段添加每天 23:00–次日 00:30 的例外。只修改常规设置无法覆盖睡眠时段。

按北京时间计算，开始时生效，结束时失效。跨午夜按开始日归属，周日 23:00–07:00 包括下一周周一的凌晨。每层最多 32 个时段。同一层可首尾相接，不能重叠。删除最后一项并保存可清空该层时段，常规设置仍会保留。

### 设置其他时间的常规规则

| 希望的效果 | 如何设置 |
| --- | --- |
| 恋人的消息不额外等待 | 选中一位“恋人 / 伴侣”，在关系卡片点“设为 0%”，再点“保存关系设置” |
| 普通同学有时晚点回复 | 选中一位“同学”，在关系卡片填 65%、2.5 分钟、15 分钟并保存，同账号下的其他同学自动沿用 |
| 某个同学优先回复 | 选中这位同学，在联系人卡片设为 0% 并保存。其他同学不受影响 |
| 取消例外 | 点联系人卡片的“恢复继承”即可重新跟随关系。关系卡片的“恢复继承”让该组重新跟随全局 |

![离线演示中，在同学组的时段内为一位联系人优先回复](docs/screenshots/studio-busy-rules.png)

- **概率**可设 0–100%，全局初始值为 0%。显式保存 0% 会跳过随机等待，100% 每轮触发。设为 0% 与恢复继承的效果不同。已有的关系或联系人规则仍会覆盖全局 0%。**时间**可设 0–1440 分钟，支持小数，0.5 分钟为 30 秒。最短和最长相同时固定等待。原有消息合并、模型生成和发送排队仍需时间，实际送达可能晚于所设上限。
- **各个私聊分别计时**。同一人追发时合并处理，沿用首次抽到的截止时间。等待时本人回复或切回本人接管会取消待处理的这一轮。桥接关闭后不续计时。收到大量追发时，QQ 最多暂存最近 50 条供后续处理，微信按输入长度保留最近正文。
- **适用范围**为受管 QQ 大号和小号的聊天模式私聊、微信个人号私聊及已配置回复回调的 Wechaty。自动回复概率为 0% 时也拦截自动触发表情。其他时段的表情触发仍按原独立规则执行。群聊、QQ 全权限管理模式、桥接控制命令、手动发送及 Studio 主动分享计划沿用原有设置。需要完全暂停受管代聊时请切回本人接管。
- **实际收件人**决定等待规则。给 B 借用 A 的 Prompt 和知识库仍按 B 的设置计时。关系规则限同平台、同一本人账号和本人发送者 ID。改组后会继承新组规则，单独设置过的联系人仍保留自己的例外。未分组可只设置联系人规则。详见[身份核对与继承](docs/personal-memory.md#随机忙碌与私聊身份)。
- **动态调整**从下一轮起生效。普通等待不会因为跨时段而重新抽签。追发、到期处理或发送前若遇到自动回复概率为 0% 的时段，会取消本次自动回复。已经提交给平台的内容无法撤回。保存设置无需发布人格，也不会切换接管或修改分享授权。全局常规设置保存在 `.local/reply-control/busy.json`，各层时段及关系、联系人常规设置保存在 `.local/chat-insights/insights.sqlite`。演示使用隔离的临时数据。

从旧版升级时，请核对 QQ 桥接的 `src/bridge.js`、微信个人号的 `app/pipeline/private.py`、`infra/wechat/listener.py` 以及工作区的 `packages/reply-control/`。更新后首次使用需重启已在运行的控制台和相应桥接，以后调整参数无需重启。

## 从聊天记录建立个人资料

### 1. 导出或导入一段私聊

已有导出文件时，直接进入“双方互动分析 → 导入聊天”。优先使用 QCE 完整 JSON、带清单的 JSONL 分片目录或 ZIP、微信 `chat_full_parsed.json` 或 ChatLab JSON。核对本人和对方的稳定 ID，可选朋友、好朋友、同学、恋人 / 伴侣等关系，再点“仅导入”。留空会保留原分组。已有记录可在“个人记忆”顶部直接分组。仅有昵称的记录可用于分析和预览，不能据此绑定真实发送目标。

还没有文件时，在“聊天导出”选择账号、会话、时间范围和媒体选项。进度和结果可在“导出任务”查看。

- **QQ** 实时提取器和 SnowLuma 不能同时接入同一个 QQ。“准备 QQ 导出”会暂停自动回复并停止两条 QQ 桥接和 SnowLuma。按提示退出普通 QQ，再用提取器启动并登录。浏览已有导出可直接打开查看器。
- **微信** 导出前先核对当前连接的账号。已配好 rust-silk 和 SenseVoice 时可以在本机转写语音，导入时会区分转写与键入文本。

### 2. 了解双方的聊天习惯

基础统计在本机完成，无需模型密钥。可以对比双方的开场次数、回复间隔、连发和追发、常用时段及月度变化。账号统计可能包含 AI 代发，时间间隔也无法证明对方已读或当时的态度。

需要了解一段对话聊了什么，可以在“模型设置”选择 DSH 或 OpenAI 兼容 API，生成带原文证据的 AI 报告。复核话题、近况、约定和待回应问题后，可导出 Markdown、HTML 或 JSON。详见[输入格式和统计口径](docs/chat-insights.md)与[多维分析和报告](docs/chat-insights-v2.md)。

### 3. 决定让代聊参考什么

在“个人记忆”选中联系人。下面几种资料可以分开使用，先从自己能核对的少量样本开始即可。

| 页面 | 操作 | 对回复的影响 |
| --- | --- | --- |
| 记忆库 | 手动补记、选取本人原话，或指定日期与条数让 DSH 提取。逐条查看证据、编辑、确认或排除 | 长期记忆默认会话私有，可逐条改为同关系共享或账号通用 |
| Personal Prompt | 编写关系共用 Prompt 和联系人基础 Prompt，也可为联系人载入 `.txt`、`.md`、`.skill` 草稿 | 结合已确认的表达习惯、口头禅和原话，生成回复风格参考 |
| 行为模型 | 选择本人手写记录的范围并在本机建模，比较不同版本的样本量和回放误差 | 参考句长、回复时机、连发条数、表情使用和主动联系习惯 |
| 跨平台记忆 | 手动关联同一人的 QQ 和微信私聊，逐条选择允许单向共享的已确认记忆 | 目标会话可引用选中的事实。语气、原话、行为参数、素材和发送授权各自独立 |

行为模型使用历史统计，无需训练大语言模型。默认排除已标记的代发消息及来源不明的本人消息。如果平台导出缺少作者标记，只选你能确认是手写的时间段。开启自动学习后，后续导入新增记录会生成候选版本，原先启用的资料保持不变，新口头禅仍需审核。

![行为模型演示，显示个人回复间隔、主动开场比例和按小时统计的联系习惯](docs/screenshots/studio-behavior.jpg)

### 4. 预览并启用

在“预览与启用”输入一条模拟来信，查看会带入哪些资料。确认双方账号、联系人及发送通道后，再为这段私聊启用。新增的共享资料需要到目标会话重新预览并启用。

**想用和 A 聊天时的语气回复 B**，先选 B，把“Prompt 来源”改为 A，知识库保留“本会话”。要连 A 的话题和私有记忆一起用，点击“知识库跟随 Prompt”。展开“核对全部可检索记忆”，检查称呼和私密经历，勾选确认后启用。点“恢复本会话”并重新启用可切回 B 的资料。没有本会话资料时，可直接停用。

关系共用、账号通用和借用限同平台、同一本人账号及本人发送者 ID。借用不改变 B 的收件人、行为模型或权限，也不会转借 A 从另一平台收到的记忆。[了解分组、借用和撤回规则](docs/personal-memory.md#关系与记忆范围)

资料启用、自动回复和主动分享分别控制。完整流程见[个人记忆与 Personal Prompt](docs/personal-memory.md)和[行为模型、回放与共享规则](docs/behavior-learning.md)。

## 图片与主动分享

在“个人记忆 → 主动分享”为当前好友添加图片或表情包。可以手动写下含义、语气和避用场景，也可以逐张确认后交给本机 Ollama 或兼容视觉 API 标注。输入情境或匹配最近来信可获得候选图片，推荐本身不会发送。

| 方式 | 何时会发出消息 |
| --- | --- |
| 手动分享 | 自己写或让 DSH 起草，核对收件人、文字和配图后提交。桥接离线时也能先写草稿 |
| 表情触发 | 单独授权后，新的私聊来信整句命中触发语才可能补发图片。同一联系人共用 30 分钟冷却 |
| 主动分享计划 | 选择已审核的话题或记忆、可选配图和最短间隔。开启后满足条件会**直接发送，无需逐条确认** |

自动规则默认关闭。计划要求控制台和对应桥接在线、全局自动回复开启、私聊已授权且分析未暂停。计划最短间隔为 24 小时，还会检查联系时段、最近互动和未回复情况。上次主动分享后对方没有再发言，计划会继续等待。QQ 插件原有的主动唤醒另行配置。

**发送结果以客户端记录为准。** QQ 通过 OneBot 私聊消息段发图。微信桌面桥先发图再发配文，期间请勿切换窗口或占用剪贴板，原生收藏表情和 GIF 动画效果取决于客户端。“已提交”仅表示网关或客户端接受操作，结果不明确时先核对平台记录，避免重复发送。

## 常用操作

以下脚本都在仓库根目录。已有本机安装时，可从资源管理器双击运行。

| 用途 | 启动或检查 | 停止 |
| --- | --- | --- |
| 控制台 | `Start-Bridge-Studio.cmd` · `Check-Bridge-Studio.cmd` | `Stop-Bridge-Studio.cmd` |
| 全部桥接 | `Start-All.cmd` | `Stop-All.cmd` |
| SnowLuma | `Start-SnowLuma.cmd` | `Stop-SnowLuma.cmd` |
| 两条 QQ 桥接 | `Start-QQ-Bridge.cmd` | `Stop-QQ-Bridge.cmd` |
| 微信个人号 | `Start-WeChat-Bridge.cmd` | `Stop-WeChat-Bridge.cmd` |
| 双方互动分析 | `Start-Chat-Insights.cmd` | `Stop-Chat-Insights.cmd` |

`Stop-All.cmd` 保留控制台、DSH、QQ 和微信客户端以及导出任务。只关闭控制台也会保留已运行的桥接。要暂停自动发送，先切回“本人接管”。停止互动分析会暂停分析及自动任务，保留已有报告。

<details>
<summary>单账号、导出和离线处理脚本</summary>

| 用途 | 启动或打开 | 停止 |
| --- | --- | --- |
| QQ 大号 | `Start-QQ-Main.cmd` | `Stop-QQ-Main.cmd` |
| QQ 小号 | `Start-QQ-Small.cmd` | `Stop-QQ-Small.cmd` |
| QQ 实时提取 | `Start-QQ-Chat-Exporter.cmd` | `Stop-QQ-Chat-Exporter.cmd` |
| QQ 聊天查看器 | `Start-QQ-Chat-Viewer.cmd` | `Stop-QQ-Chat-Viewer.cmd` |
| 微信导出窗口 | `Start-WeChat-Chat-Exporter.cmd` | `Stop-WeChat-Chat-Exporter.cmd` |
| 微信风格草稿、QQ 表达分析 | `Build-WeChat-Prompt.cmd` · `Process-QQ-Records.cmd` | `Stop-Record-Processing.cmd` |
| 导出目录 | `Open-QQ-Exports.cmd` · `Open-WeChat-Exports.cmd` | 关闭文件夹窗口 |

微信离线脚本从已核实身份的本人文本生成风格草稿，可在 Personal Prompt 中载入。它不会自动把历史记录写成长期记忆。QQ 离线分析沿用已有的 `chat-exports/raw` 输入结构。

</details>

## 数据与隐私

正式控制台默认监听 `127.0.0.1:3190`，请保留本机访问范围。只处理有权使用的账号和聊天记录。**模型可能运行在云端**，使用 DSH 提取、AI 报告、草稿生成或图片识别前，请检查服务提供方、所选数据和费用。

| 本机路径 | 内容 |
| --- | --- |
| `.local/installations.json` | 各运行目录的路径映射 |
| `.local/chat-insights/insights.sqlite` | 导入的消息、分析、证据、个人记忆、行为版本、素材和分享记录 |
| `.local/chat-insights/settings.json`、`.local/chat-insights/uploads/` | 模型配置、可能包含的 API Key 及导入副本 |
| `.local/reply-control/`、`apps/control-center/data/` | 接管状态、会话记录和配置备份等本机数据 |
| `runtime/` | 本机插件、账号配置、聊天导出、模型和配套工具，实际位置以安装映射为准 |

这些目录由 [.gitignore](.gitignore) 排除。需要换机时请另外保护并备份私人数据、账号配置和运行环境。仅靠 Git 仓库无法恢复这些内容。分享问题截图或日志前，检查其中的好友 ID、对话、路径和密钥。

## 开发与验证

| 目录 | 主要职责 |
| --- | --- |
| [apps/control-center](apps/control-center/) | 网页、管理 API、服务编排、导出任务和测试 |
| [packages/chat-insights](packages/chat-insights/) | 格式导入、SQLite 存储、互动分析、个人资料与行为建模 |
| [packages/reply-control](packages/reply-control/) | Node.js 和 Python 共用的接管状态与发送前检查 |
| [plugins](plugins/) · [integrations](integrations/) | QQ、微信、Wechaty 等桥接源码与启动适配 |
| [tools](tools/) · [scripts](scripts/) | 导出、离线处理、路径配置与源码检查 |

安装控制台依赖后，在仓库根目录执行以下命令。

```powershell
npm --prefix apps/control-center run check
npm --prefix apps/control-center test
```

控制台测试覆盖模拟接口、临时数据库和主要业务流程。QQ 和微信插件测试还需要各自的运行依赖，命令见[插件测试说明](docs/personal-memory.md#验证)。离线测试无法确认真实账号登录、客户端兼容性或好友端送达。

提交前可以用 `python scripts/scan-sensitive.py . --staged` 检查 Git 暂存区。仍需人工核对文件清单和图片。

<details>
<summary>常见问题</summary>

- **能打开网页，但找不到真实服务。** 先确认当前端口。`3191` 是演示，`3190` 是正式控制台。检查 `.local/installations.json` 的目录和“运行日志”。`/health` 返回的 `demo` 字段也可用于辨别实例。
- **QQ 显示端口占用。** 在“服务总览”点击“检查端口”，核对相应账号的 OneBot HTTP 和 WebSocket 配置。修改后按提示重启对应实例。
- **导入后没有可用的建模样本。** 检查是否为双人私聊、双方 ID 是否明确，以及作者标记和手写日期是否覆盖消息。普通导出经常没有作者来源标记。
- **微信图片投递未确认。** 先核对聊天窗口、收件人和输入框，再查看“最近投递”及客户端记录。使用 Wechaty 时检查宿主提供的 ID 和本机绑定是否一致。

</details>

## 鸣谢与许可

感谢以下项目及其作者。各上游组件保留原有许可和权利声明。整合代码的说明见 [LICENSE-NOTE.md](LICENSE-NOTE.md)，依赖来源和分发范围见 [sources.lock.json](sources.lock.json) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

- **宿主与消息桥接**　[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、[qq-bridge](https://github.com/Derpyu520/qq-bridge)、[SnowLuma](https://github.com/SnowLuma/SnowLuma)、[dsh-im](https://github.com/xmanrui/dsh-im)、[dsh-wechat-bot](https://github.com/huaqian695-sudo/dsh-wechat-bot)、[wechatauto-replica](https://github.com/fanyuantaier/wechatauto-replica)、[Wechaty](https://github.com/wechaty/wechaty)
- **导出与语音**　[QQChatExporter](https://github.com/shuakami/qq-chat-exporter)、[NapCatQQ](https://github.com/NapNeko/NapCatQQ)、[wechat-chat-export](https://github.com/zhuzhangxue/wechat-chat-export)、[rust-silk](https://github.com/Wangnov/rust-silk)、[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[SenseVoice](https://github.com/FunAudioLLM/SenseVoice)
- **聊天分析与风格提炼**　[ChatLab](https://github.com/ChatLab/ChatLab)、[WeLink](https://github.com/runzhliu/welink)、[WeChat Chat Analyzer](https://github.com/UniUni2000/wechat-chat-analyzer)、[wechat-skill-distill](https://github.com/xmh1011/wechat-skill-distill)
- **界面图标**　[Lucide](https://lucide.dev/)，许可声明保留在 [icons.svg](apps/control-center/public/icons.svg) 中。

`tools/wechat-skill-distill` 以固定提交的 Git 子模块引用。需要该工具时可运行 `git submodule update --init --recursive`。控制台演示无需拉取此子模块。
