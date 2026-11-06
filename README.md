# DSH Bridge Studio

一个用于 Windows 本机的 DSH、QQ 和微信桥接整合项目。它把现有插件源码、版本记录和自己的管理前端集中保存，并提供一键启动、逐项停止、参数编辑和人物卡管理。

当前仓库按 **Private** 使用；没有发布公开网站或开放公网管理接口。控制台默认只监听 `127.0.0.1:3190`。

## 功能

- 总览 DSH、SnowLuma、QQ 大号、QQ 小号与微信个人号代聊的状态。
- 按依赖顺序启动，复用已有进程；逐项记录需要登录、配置或处理的情况。
- 修改 QQ 私聊白名单、模型参数、二代仿真设置和人物卡正文。
- 修改 SnowLuma 运行参数、两套账号的 OneBot 配置，并连接其管理 API。
- 修改微信账号、接收好友、群聊、人设与规则；管理 dsh-im 微信机器人扫码、重连及工作区/模型/预设。
- 通过已有安装打开聊天导出工具、导出目录和个人 Prompt 目录。
- 配置保存前检查版本并保留备份；凭据不发送到网页参数编辑器，掩码不会替换原值。

## 目录

```text
apps/control-center/          自有本地前端与管理后端
plugins/qq-bridge/             QQ 桥接及 qq-agent-presets / qq-mode-console
plugins/dsh-im/                dsh-im 源码快照
plugins/wechat-personal/       Windows 微信个人号桥接源码快照
plugins/local-dsh-mcp/         本机 MCP 配置模板与生成器
tools/wechat-chat-export/      聊天导出工具源码快照
tools/wechat-local/            本机导出与个人 Prompt 辅助脚本
integrations/qq-launchers/     双账号启动与进程检查适配
tools/wechat-skill-distill/    固定提交的上游子模块
integrations/snowluma/         既有本机安装的接入说明，不含发行包
scripts/                      本机启动、路径初始化与辅助脚本
sources.lock.json             上游地址、固定提交和许可记录
.local/                       仅本机的路径与运行信息，不进入 Git
```

## 本机使用

1. 保留已有的 DSH、QQ、微信与 SnowLuma 安装和登录状态。源码归档本身不会迁移账号和聊天数据。
2. 双击根目录 `Start-Bridge-Studio.cmd`，或执行 `scripts/start-control-center.ps1`。
3. 控制台在 `http://127.0.0.1:3190` 打开。勾选需要的服务后点击“一键启动”。
4. 第一次 QQ 接入、微信机器人扫码、SnowLuma 协议/初始密码等步骤仍需本人在对应界面确认。

路径映射保存在被 Git 忽略的 `.local/installations.json`。在另一台已有安装的 Windows 电脑上，可运行：

```powershell
.\scripts\initialize-local.ps1 -QQRoot "D:\YourQQWorkspace" -WeChatRoot "D:\YourWeChatWorkspace" -DSHRoot "D:\YourDSHInstallation"
.\scripts\start-control-center.ps1
```

本项目当前优先接管已有安装，不是 DSH、QQ、微信或 SnowLuma 的重新打包安装器。首次使用前端需 Node.js 24+；前端本身只有一个配置解析依赖。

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
- 聊天导出、账号数据库、API key、Token、Cookie、角色中的私人背景、语音库、模型与缓存不进入源码仓库。SenseVoice 与 rust-silk 的原有安装位置保持不变。
- 配置“保存成功”与“运行中已生效”分开显示；修改端口或连接参数后可能需要手动重启对应实例。
- 当前对话中的离线验证不能替代真实登录、收发和权限行为验证。

## 开发与验证

```powershell
npm --prefix apps/control-center test
npm --prefix apps/control-center run check
# 使用已安装的 Python + PyYAML：
python -m unittest discover -s apps/control-center/tests -p test_chat_only_gateway.py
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
| dsh-im / xmanrui | 微信 iLink 机器人入口及 IM 管理 | [xmanrui/dsh-im](https://github.com/xmanrui/dsh-im)，MIT，保留第三方声明 |
| dsh-wechat-bot / huaqian695-sudo | Windows 微信个人号消息桥接 | [huaqian695-sudo/dsh-wechat-bot](https://github.com/huaqian695-sudo/dsh-wechat-bot)，MIT |
| wechat-chat-export / zhuzhangxue | 本地聊天导出 | [zhuzhangxue/wechat-chat-export](https://github.com/zhuzhangxue/wechat-chat-export)，Apache-2.0 |
| wechat-skill-distill / xmh1011 | 从导出文件生成风格草稿 | [xmh1011/wechat-skill-distill](https://github.com/xmh1011/wechat-skill-distill)，未找到明确许可证，保留固定提交引用 |
| wechatauto-replica / fanyuantaier | Windows 微信读取与界面操作依赖 | [fanyuantaier/wechatauto-replica](https://github.com/fanyuantaier/wechatauto-replica)，Apache-2.0，由上游依赖清单安装 |
| rust-silk | 语音解码 | [nfe-w/rust-silk](https://github.com/Wangnov/rust-silk)，BSD-3-Clause，以导出工具保留的第三方声明为准 |
| sherpa-onnx / SenseVoice | 本地语音识别 | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice)，各软件与模型分别适用原许可 |

完整许可证保留在各源码目录。自有整合部分与第三方目录分别适用其许可，不能将整个仓库一概重新声明为同一许可证。详见 `THIRD_PARTY_NOTICES.md`。

## 本机适配说明

当前前端复用已有安装与账号状态；新的源码目录不是账号数据备份，原 DSH-QQ 与 DSH-WeChat 运行目录仍需保留。需要重新生成 MCP 路径时执行 node scripts/generate-mcp-config.mjs，生成文件被 Git 忽略，审核后再注册到 DSH。

## 界面预览

下图是离线模拟状态，不代表实际账号在线或已完成真实收发。

![统一控制台离线演示](docs/screenshots/overview-demo.png)
