# 初始版本验证记录

自动回归、浏览器演示与真实系统临时夹具验证如下。真实账号登录、好友消息送达及多人并发没有在本次验收中执行。

```json
{
  "automated_node_tests": 11,
  "chat_only_gateway_tests": 2,
  "windows_os_smoke": {
    "acl_preserved": true,
    "credentials_preserved": true,
    "pid_mismatch_refused": true,
    "owned_fixture_stopped": true,
    "real_bridges_touched": false
  },
  "browser_demo": {
    "persona_roundtrip": true,
    "qr_cancel": true,
    "masked_snow_config": true,
    "start_all_simulated": true,
    "mobile_sessions": true,
    "horizontal_overflow": false,
    "page_errors": []
  },
  "production_read_only_status_seconds": 0.59,
  "real_messages_sent_during_acceptance": false
}
```
