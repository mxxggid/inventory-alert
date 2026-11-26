# 库存预警服务

本项目独立运行。每轮读取飞书「库存提醒重点商品」，按商品编码查询乐檬管理中心（99），低于警戒值时向企业微信告警群发送文本消息。默认每 10 分钟开始一轮检查。

## 填写重点商品

| 商品编码 | 商品名称 | 警戒库存 | 单位 | 提醒成员 | 是否启用 |
| --- | --- | ---: | --- | --- | --- |
| 27822 | B级-翡翠红心柚 | 500 | 公斤 | 填负责人企微 userid | 是 |

- 商品编码用文本字段，保留前导零。警戒库存可用数字或文本字段。
- 警戒单位可以使用乐檬基本单位。填「件」时，乐檬规格明确且一致地写有「一件 6 盒」「一件 20 袋」这类换算关系，程序会把警戒值换成基本单位比较。消息会显示折合件数和基本数量。
- 提醒成员选填。留空时发送普通群消息。填写企业微信 userid 时会 @ 对应成员，多人用逗号隔开，成员需在告警群内。
- 将「是否启用」填成「是」或勾选复选框。空白行不参与告警。
- 读取整张数据表，是否监控由「是否启用」决定。
- 添加单选字段「状态」，选项为「报警」和「正常」。已启用且库存查询成功的行会同步状态。库存低于警戒值时显示「报警」，达到或超过警戒值时显示「正常」。
- 首次部署时执行 `node monitor.mjs --setup-fields` 创建「最近成功检查时间」和「通知状态」。飞书应用需要有查看和新增字段的权限。

## 在本地预览

需要 Node.js 24 或更新版本。打开 PowerShell，切换到本项目目录。先复制并填写配置中的飞书 App ID 和数据表链接，再输入密钥运行预览。

```powershell
Copy-Item settings.example.json settings.json
```

```powershell
$env:FEISHU_APP_SECRET = Read-Host '飞书应用 Secret' -MaskInput
$env:LEMON_AGI_TOKEN = Read-Host '乐檬库存查询令牌' -MaskInput
node monitor.mjs --preview
```

预览查询真实数据，打印库存、阈值和发送方式。预览不发送消息，也不改告警记录。请使用轮换后的飞书密钥。应用需要能读取目标表格和对应的知识库节点。

执行 `node monitor.mjs --sync-status` 可单独同步飞书状态。该命令不发群消息，不改告警去重记录。飞书应用还需要有编辑记录的权限。

## 在测试群验证

在企业微信测试群添加群机器人。如果表里指定了要 @ 的人，请确认他们已加入群。用上一步的 PowerShell 窗口执行：

```powershell
$env:WECOM_ALERT_WEBHOOK = Read-Host '测试群机器人 Webhook' -MaskInput
node monitor.mjs --send-once
```

保持低库存再跑一次，应显示跳过重复提醒。测试时可以把该行警戒值暂时调到当前库存或以下并再跑一轮，确认状态恢复，然后把阈值调回高于当前库存并再跑一轮，应收到新预警。

要在本地连续运行，执行 `node monitor.mjs --watch`，用 Ctrl+C 停止。预览和试发使用当时查询到的库存，早先读到的库存仅供参考。

## 告警状态

- 首次低于警戒值时推送。库存达到警戒值或以上会解除告警状态。下次跌破时再次推送。
- 查库失败、无准确匹配、单位无法换算或库存值无效时，保留之前的告警状态和检查时间。检查时间表示最后一次成功查库并判断状态的时间。
- 库存检查失败或商品未启用时，保留飞书原状态。已发过提醒的低库存商品仍显示「报警」。飞书状态同步与群提醒去重分别处理。
- 企业微信明确拒绝或连接未建立时，通知状态为「待重试」，下轮继续尝试。无法确认送达时标为「待确认」，请到群里核对。为避免重复提醒，程序会保留该标记直至库存恢复。
- 测试群与正式群应各用一份状态库。迁移同一正式服务时，先停本地，再把其状态库随配置迁移到服务器。服务器上运行单个预警实例，并将状态库放在更新代码时会保留的位置。

## Linux 服务器部署

1. 用有读取权限的身份从 GitHub 拉取仓库到 `/opt/inventory-alert`，确认 `/usr/bin/node` 是 Node.js 24 或更新版本。若 Node 安装在别处，把服务的 `ExecStart` 改为实际路径。
2. 在 `/etc/inventory-alert/` 下从 `deploy/` 的模板创建 `settings.json` 和 `credentials.env`。让配置文件可供服务读取，密钥文件设为 root 所有、权限 600。系统服务会读取密钥文件并为状态库管理 `/var/lib/inventory-alert/` 目录。
3. 先用预览模式验证飞书、乐檬和预警规则，确认要使用的企业微信群。如果沿用同一个群，迁移告警状态后再启动，避免重复提醒。如果改用新群，首次检查会向新群报告当前的低库存。
4. 安装服务，确认就绪后启用并启动：

```sh
sudo install -m 644 deploy/inventory-alert.service /etc/systemd/system/inventory-alert.service
sudo systemctl daemon-reload
sudo systemctl enable --now inventory-alert
sudo journalctl -u inventory-alert -n 50 --no-pager
```

参考：[飞书应用令牌](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token) · [飞书 Wiki 节点](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node) · [飞书批量更新记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_update) · [企业微信群机器人](https://developer.work.weixin.qq.com/document/path/91770)
