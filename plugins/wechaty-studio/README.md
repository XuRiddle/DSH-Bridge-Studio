# Wechaty 私聊适配插件

该插件把 Studio 已批准的微信私聊连接到**已有、已获授权、能正常工作的 Wechaty 宿主**。插件自己不操作桌面、不登录微信、不提供 Puppet 或账号，也不安装 Hook。底层是否能脱离微信桌面客户端、支持哪些消息和账号，取决于宿主实际使用的提供方。[Wechaty 消息文档](https://wechaty.js.org/docs/api/message/) 和 [联系人发送文档](https://wechaty.js.org/docs/api/contact/) 描述了使用的接口。

## 接入条件

- 使用项目支持的 Node.js 24，宿主需提供 Wechaty 对象及与该宿主版本匹配的 FileBox。不要在多个宿主中同时使用同一个工作区。
- Studio 中必须先确认微信身份并在“预览与启用”选择 Wechaty。本人微信目录名必须与已导入的本人微信 ID 相符。要求提供方的本人与对方 ID 和记录中的稳定 ID 一致，不接受显示名称匹配。部分提供方采用另一套 ID，这类会话不适合直接接入。
- 停止同工作区的个人号桌面桥，再启动独立宿主。两个通道不能同时代聊。插件未连接时不会自动改走桌面发送。
- 示例从已存在的宿主配置读取身份与明确允许的好友 ID。登录、账号授权和提供方凭据由宿主管理。不要把凭据写入工作区。

```js
import { attachStudio } from './plugins/wechaty-studio/index.mjs'

// 在自己的宿主完成初始化后调用。bot、FileBox 和配置由宿主提供。
const studio = attachStudio({
  bot,
  FileBox,
  root: config.absoluteStudioRoot,
  account: config.wechatAccountDirectory,
  selfId: config.wechatUserId,
  peers: config.allowedPrivateContactIds,
  onError: message => console.warn(message)
})
await studio.ready
// 宿主停止前调用 studio.close()
```

也可使用 `bot.use(studioPlugin(options))` 注册，options 同上，省略 bot。默认只记录获准私聊的互动并处理分享队列。若要处理即时回复，显式提供 `reply: async ({ text, profile, signal }) => ...`。该回调应只把当前消息和该会话的已发布资料作为对话数据，支持取消，返回短文本或 `[STUDIO_NO_REPLY]`。宿主不要同时配置第二个会自动发送的监听器。

在 Studio 的自动回复开关开启、账号匹配且收到当前私聊的新消息后，才可实际投递。每条任务会复核身份、授权、接管版本、资料版本与最新消息序号。图片和配文是两次提交，出现新消息、超时或回执不明确时可能只提交第一部分。切换或停用前应检查已在平台侧提交的消息。

启用[随机忙碌](../../README.md#随机忙碌)后，按联系人、关系、全局的顺序匹配时段。先按自动回复概率判断是否进入回复流程，再按忙碌概率选择是否等待。等待期间的追发按换行拼接，保留最近 4000 个字符。本人回复、切换接管、已发布资料变更或关闭插件会使旧的待处理回复失效。到期和提交前会复核 0% 回复时段。主动分享仍按原计划执行。

测试使用模拟客户端和临时 SQLite，没有连接真实 Puppet。项目不会为使用默认 Windows 通道的人新增 Wechaty 运行时依赖。
