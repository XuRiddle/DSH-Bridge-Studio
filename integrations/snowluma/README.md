# SnowLuma 本机接入

本目录仅保存接入说明，不包含 SnowLuma 发行包或原生组件。请使用你已有并接受其条款的本机安装。

- 上游：https://github.com/SnowLuma/SnowLuma
- 当前已验证的本机版本：2.0.2
- WebUI 端口动态发现，不能固定依赖一次运行时的端口。
- WebUI 登录态由控制台后端内存持有；OneBot accessToken 不能替代 WebUI 登录令牌。
- 修改 OneBot 配置时区分 saved / applied / reloaded；首次协议确认和密码修改保留原生引导。
- 本目录不新增自动下载、打包或部署 SnowLuma 专有发行组件的脚本。
