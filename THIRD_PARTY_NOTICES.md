# 第三方来源与许可

- QQ 桥接：保留 plugins/qq-bridge/LICENSE 全文，包括 MIT 后的第三方组件说明。
- dsh-im：保留 plugins/dsh-im/LICENSE 和 THIRD_PARTY_NOTICES.md。其外部 npm 依赖不作为本仓库源码复制。
- 微信个人号桥接：保留 plugins/wechat-personal/LICENSE。
- 聊天导出工具：保留 tools/wechat-chat-export/LICENSE 与 THIRD_PARTY_NOTICES.md（包含语音解码与识别组件说明）。
- wechat-skill-distill：未找到明确项目许可证，仅以固定提交 Git 子模块引用，不替其声明许可。
- SnowLuma：本机沿用用户已有安装并迁入被 Git 忽略的 runtime/qq；Git 源码不携带官方发行包、原生模块或安装压缩包，不自动下载其专有组件。
- QQChatExporter：本机使用 shuakami/qq-chat-exporter v6.3.2 的既有发行文件（GPL-3.0）。框架与查看器共用同一份 Rust 程序和静态网页；运行文件仅保留在 runtime/qq-chat-exporter。移除了内部桥接在端口冲突时结束其他进程的行为，适配过程与原文件备份记录在 scripts/install-runtime-adapters.py 及本机迁移清单中。
- NapCatQQ：QCE Framework 自带的 v4.18.28 组件适用独立的 Limited Redistribution License，不能沿用 QCE 的 GPL 声明。许可原文与来源保存在 runtime/qq-chat-exporter/licenses，不将其二进制或修改后的组件公开发布。

自有代码位于 apps/control-center、scripts 及其中自有运行适配；上游目录仍保留原权利声明。sources.lock.json 记录版本来源。

## 双方互动分析上游

- ChatLab/ChatLab：原始源码位于 third_party/chat-analysis/ChatLab，保留 AGPL-3.0 LICENSE。兼容 ChatLab JSON 0.0.2 交换规范，参考本地查询接口设计。
- runzhliu/welink：原始源码位于 third_party/chat-analysis/WeLink，保留 AGPL-3.0 LICENSE。主动开场、双向回复节奏和时间变化是定制指标的设计参考。
- UniUni2000/wechat-chat-analyzer：原始源码位于 third_party/chat-analysis/wechat-chat-analyzer，保留 MIT LICENSE。双向基础统计与 Agent 辅助报告流程为参考。
- 定制分析模块位于 packages/chat-insights，前后端接入位于 apps/control-center。固定提交及仓库地址见 sources.lock.json；上游文件没有改写为自有许可，也没有执行上游安装脚本。
