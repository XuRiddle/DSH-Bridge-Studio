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

## 目录

```text
apps/control-center/          自有本地前端与管理后端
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

旧 DSH-QQ、DSH-WeChat 的相关入口以及 C 盘旧语音目录保留为兼容目录链接，实际文件在 Studio。QCE 当前版本的部分用户状态路径固定在用户目录，所以其 C 盘旧入口也通过链接落到项目内 `user-data`。新启动脚本与 DSH 的插件/MCP 加载路径使用 Studio 路径。保留这些几乎不占数据空间的兼容入口，可继续支持旧快捷方式和已载入模块；请勿把它们误当作重复文件而递归清理。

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

本机验证已覆盖 QQ 查看器原生 HTTP、微信 GUI 的空闲关闭、合成音频的本地模型推理及已登录 QQ 的只读身份核对。QQ 实时提取器的重新登录流程仍需本人通过专用入口完成；微信个人号自动回复需先填齐本人信息与目标会话。

## 界面预览

下图是离线模拟状态，不代表实际账号在线或已完成真实收发。

![统一控制台离线演示](docs/screenshots/overview-demo.png)

![聊天工具管理页离线演示](docs/screenshots/tools-demo.png)
