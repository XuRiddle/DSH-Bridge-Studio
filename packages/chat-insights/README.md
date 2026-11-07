# Chat Insights

DSH Bridge Studio 的双方互动分析模块。按账号归属统计（包含 DSH 代发），以程序统计、结构化语义事件与可回看的原文为输出。使用与实现边界见 [docs/chat-insights.md](../../docs/chat-insights.md)。

参考和兼容的上游：
- [ChatLab](https://github.com/ChatLab/ChatLab)，AGPL-3.0，ChatLab JSON 0.0.2 交换规范与本地查询设计。
- [WeLink](https://github.com/runzhliu/welink)，AGPL-3.0，主动开场、双向间隔与按时间观察的设计参考。
- [wechat-chat-analyzer](https://github.com/UniUni2000/wechat-chat-analyzer)，MIT，双向基础统计的实现参考；本模块明确处理导出边界、普通中位数和语义证据校正。

上游原始源码保存在 `third_party/chat-analysis/`，固定提交记录在 `sources.lock.json`；各自 LICENSE 全文均保留。自有文件适用根 LICENSE-NOTE.md，不能替换上游许可。统计思想和格式适配的参考不代表上游认可本定制模块。
