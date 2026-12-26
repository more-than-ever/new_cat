# 猫鼠行迹 · 欢迎信、房间卡与个人行迹点

## 公测赠卡

默认 `observe` 为免费公测。微信登录成功时按用户身份一次性赠送 3 张房间卡。持有旧会话的用户在首次查看账户摘要或卡包时同样补发。发卡记录与房间、会话生命周期分离。禁止靠清理会话、删除旧房或重播动画重领。登录失败、未同意隐私须知时不在前端弹出欢迎信。

公测不扣卡、不充值、不扣点。设为 `off` 可隐藏入口并停发新卡，已发记录仍保留。切至 `enforce` 后，由房主另行确认使用房间卡。15、30、60 人房容量分别需要 1、2、4 张，首次开通含 2 小时，升档只补卡数差额。3 张赠卡不足以直接开 60 人房。不可拆成点数，不支持混付、续时、提现或转赠。用卡记录和权益在同一事务提交。未用卡跟随个人账号，已开通额度跟随房间。

## 账户与房间分开

首页和历史战绩可以进入「我的行迹点」。同一小程序的同一微信账号可跨房间使用未消费的点数。行迹点不提供转赠、提现、兑换码或代扣。充值只影响个人钱包。只有当前房主另行确认扣点后，容量或时长才加到指定房间。准备页与场中控场可进入「房间额度」。手机仅在支持虚拟支付的安卓微信中显示付款和消费操作，苹果端暂时只读。

- 充值档位为 10、20、30、50、100 点。当前只支持 **1 元对应 1 点**。微信实际兑换比例需要在沙箱启用前独立核对。
- 每轮最多 8 名真人且躲藏、追逐和净加时合计最多 15 分钟可免费开启。参赛房主、未离场的已出局成员和中途补入者计入真人席位。场外裁判、旁观者和模拟成员不计入。仅房主与模拟成员的演练免费。
- 房间开通 15、30、60 人容量分别扣 10、20、40 点，各含 2 小时。升档补差，保留时长。付费后同房多轮按实际使用累计，准备、暂停和复盘不计时。
- 续时自选整小时，同房累计每两小时 10 点，单独一小时 6 点。分两次各续一小时分别扣 6 点和 4 点。续时不直接调整当前倒计时。含开通前免费时间在内，全房累计最多使用 12 小时，只出售可完整兑现的整小时。超过 60 人或 12 小时联系技术支持。
- 开局、补入、恢复参赛和增加时长时校验额度。额度限制不打断进行中的活动，不阻挡安全暂停、求助、退出或结算。剩余付费时长和未决房间订单受空闲清理保护。主动删除房间会放弃本房未用时长。转让房主后房间权益留在原房，原用户的个人余额和订单保持不变。

## 测试服准备

1. 默认 `ROOM_BILLING_MODE=observe`。单独测试数据库中先检查人数、时长、上限和清理。此时页面提示公测免费，不阻拦开局，不签发充值或扣点。此模式会记录已用时长。
2. 微信后台确认同一 AppID 和 OfferID 已支持代币、兑换比例匹配、充值档位可用。平台路径用于订阅消息和发现页等入口，本版未接入这些入口。苹果 IAP 暂不启用。用 `node ops/room-products.cjs --csv` 查看充值档位和房间内部扣点表，后者不用逐项上传。旧的商品直购白名单已停用。
3. 使用独立测试域名、测试数据库、真实微信登录和 `NODE_ENV=test`。关闭 `ENABLE_LOCAL_TEST_IDENTITIES`。根据 `.env.example` 填写同一账号的 `WECHAT_APP_ID`、`WECHAT_APP_SECRET`、`WX_XPAY_ENV=sandbox`、`WX_XPAY_SANDBOX_KEY`、`WX_XPAY_OFFER_ID` 和 `WX_XPAY_POINTS_PER_YUAN=1`。密钥仅保存在服务器。当前代码按声明比例校验，无法直接读取控制台比例。
4. 专用 HTTPS 推送的服务路径为 `/api/v2/billing/wechat/notify`。如有网关前缀，保留前缀并转发查询参数。使用 JSON 安全模式，配套 `WX_XPAY_PUSH_TOKEN` 和 43 位 `WX_XPAY_PUSH_AES_KEY`。先核对已有订阅，不要覆盖其他业务推送。验证 GET 回显和 POST 加密推送。反代须正确转发用户 IP，不能将称为客户端 IP 的任意请求头当作真实来源。
5. 只在隔离测试环境切换至 `ROOM_BILLING_MODE=enforce`，检查 `/api/version` 的 `capabilities.roomBilling`。安卓手机确认页面提示沙箱。模拟测试不能证明微信实际开通、签名、汇率、回调、查单或到账成功。
6. 联调先充值，再比对微信余额、实付金额和本地订单，验证取消、断网、重复推送和重启查单。用 30 点开通 15 人房，连续各续 1 小时，余额应为 10。换房主，核对前后两人订单互不可见。原付款人重进后再开另一个 15 人房，余额应为 0。另测超时、退款、两台设备并发、余额变化与账号切换。
7. 现网须另行授权并核对类目、兑换、售后与隐私信息。现网使用独立数据库、`NODE_ENV=production`、`WX_XPAY_ENV=production`、现网 `WX_XPAY_LIVE_KEY` 和显式 `WX_XPAY_LIVE_ENABLED=true`，配齐现网推送。沙箱和生产配置不可混用。暂停售卖时先切回 observe，并保留密钥和回调以完成对账。

## 接口与账务

以下路径均相对 `/api/v2`，用户调用需要有效登录。充值、查余额和扣点分别使用新的微信登录 code。服务端重新校验同一微信身份，不保存 session_key。客户端只持有当次唤起支付需要的签名参数。

| 接口 | 行为 |
| --- | --- |
| GET /billing/orders?summary=1 | 仅返回有无订单及行迹点入口开关 |
| GET /billing/wallet | 返回环境、档位及本人最近 100 笔订单，未决订单优先 |
| POST /billing/balance | 使用登录 code 查询微信实时余额。查询失败不推算余额 |
| POST /billing/topups | 校验 points、amountFen、commandId 和 code。首次请求签发 short_series_coin 充值参数，重复请求只返回原订单 |
| GET /billing/orders/:orderId | 仅付款人可查。取消支付后 POST 同路径加 /cancel，仍以服务端核对为准 |
| GET /rooms/:id/billing | 仅当前房主可看房间方案 |
| POST /rooms/:id/billing/quote | 按 capacity、addHours 获取应扣点数和权益版本 |
| POST /rooms/:id/billing/spend | 校验 capacity、addHours、revision、points、expectedBalance、commandId、code。每笔新确认使用新的 UUID |

微信代币余额由微信维护。加密推送和服务端查单只确认充值结果，绝不在本地再加一笔余额。实际扣点以服务端重新核价、复核余额并拿到对应订单的扣点响应为准。房间权益和订单状态在同一事务中提交。相同付款人跨房间、跨充值与扣点都使用同一把预留锁，调用微信前先提交待处理订单，避免持数据库锁等待网络。旧房间直购入口已停用，只保留旧单核账。

## 异常处理

- 微信还没确认充值时保持 pending，定时查单。取消提示不直接关单。已支付尚未到账时不代发虚拟币。异常金额、身份、环境、关单后迟到的付款、已交付后的退款进入 review。
- 登录或余额查询在请求扣点前失败，可以重新确认。扣点请求结果不明、扣点后房主变更、房间删除或权益交付失败时，暂停该账户新交易并人工复核。服务重启时超过 5 分钟仍未完成的扣点也按复核处理，绝不自动重扣。
- 用商户单号在平台核对实际支付、余额流水、房间权益和退款，记录处置结果。当前未实现自动退款、自动补发或自动冲正。不要让用户重复付款解决未决单。未完成对账的订单可能保留 OpenID，完成核账后清空。不要记录登录 code、签名、令牌或密钥截图。

```sql
SELECT id, kind, room_id, status, reason, quote->>'points' AS points,
       quote->>'amountFen' AS amount_fen, granted_at, checked_at
FROM room_orders
WHERE status IN ('pending','review') OR (status='fulfilled' AND NOT acknowledged)
ORDER BY created_at;
```

## 协议参考

- [腾讯云开发小程序虚拟支付集成指南](https://docs.cloudbase.net/integration/wechat-virtual-pay)
- [腾讯云开发支付协议参考](https://github.com/TencentCloudBase/CloudBase-AI-Toolkit/blob/main/config/source/skills/cloudbase-wechat-integration/references/virtual-payment.md)
- [微信小程序虚拟支付](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment.html)
