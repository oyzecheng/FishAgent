# FishAgent

**面向闲鱼卖家的自托管运营平台，集成 AI 客服、商品管理与自动发货。**

[快速开始](#快速开始) · [部署与文档](#部署与文档) · [Star 趋势](#star-趋势)

## 核心能力

| 能力 | 使用场景 |
| --- | --- |
| AI 客服 | 按需查询买家对话、商品知识库与订单后生成回复，支持人工接管、运行记录和主备模型切换。 |
| Workspace | 用自然语言查询经营数据，准备商品发布、卡密导入或规则调整，按权限和策略确认后执行。 |
| 商品与订单 | 同步商品和订单，维护商品资料与知识库，集中查看订单状态和交付结果。 |
| 自动发货 | 按商品规则在付款后交付文本、卡密、图片或 API 返回的内容，支持库存预留和交付去重。 |
| 账号与协作 | 支持扫码、账号密码和 Cookie 登录。管理员可通过邀请码开放使用，业务数据按用户和授权账号隔离。 |

## 快速开始

需要 Node.js `>=24.12.0 <25`、npm `>=11.6.0 <12` 和 Docker Compose。真实账号登录与验证需要正式版 Google Chrome。

在仓库根目录执行以下命令，已有的 `.env` 会保留。

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm run deps:ci
```

在 `.env` 中配置长期保存的 `CREDENTIAL_ENCRYPTION_KEY`。已有加密数据的实例需继续使用原密钥。启动 Docker 后运行以下命令。

```powershell
npm run dev
```

开发命令会准备 PostgreSQL、Redis 和 MinIO，执行迁移并启动 API、Worker 和 Web。打开终端输出的 Web 地址，首次访问时初始化管理员，再在「账号管理」绑定闲鱼账号，在「设置」配置模型与自动回复。

自动回复只处理本次服务启动后、能确认当前账号为卖家且对方为买家的新消息。首次需成功同步该账号的商品，或重新从平台获取商品详情，建立可信归属；无法确认身份或缺少可信消息时间时不自动回复。历史消息仍可查看和人工回复；关闭自动回复或切换模拟模式会终止未发送任务，再次开启不补发旧消息。边界、迁移及验证记录见[新消息与买家身份准入](docs/operations/auto-reply-buyer-session-scope-20261209.md)。

默认使用真实闲鱼模式，回复发送模式为 `live`。模拟发送可将 `AUTO_REPLY_SEND_MODE` 设为 `simulate`。停止开发服务可运行 `npm run dev:stop`。

## 部署与文档

自托管部署使用 `compose.prod.yml`。环境配置、数据库迁移、备份与回滚见 [生产部署指南](docs/operations/production-deployment.md)。

- [自动回复 Agent](docs/agent/auto-reply/design.md) · [模型主备切换](docs/model-provider-failover-v2.md)
- [Workspace 能力与权限](docs/agent/workspace/WS-VS-05-platform-takeover.md) · [邀请码与用户隔离](docs/invite-registration/PLAN.md)
- [密码登录与授权恢复](docs/operations/password-login-investigation-20261105.md) · [自动化交付运维](docs/automation/delivery-cutover-runbook.md)

### 系统用户 ID 池

系统按发送方 ID 识别平台通知，命中的消息保留在会话中并跳过 AI 回复。运行配置保存后自动生效。初始化、格式和故障处理见 [系统用户 ID 池运维说明](docs/operations/xianyu-system-users.md)。

## 开发

`apps/web/` 是 React + Vite 前端，`apps/api/` 包含 TypeScript API、Worker 和数据库迁移。项目协作流程见 [AGENTS.md](AGENTS.md)。

```powershell
npm run typecheck
npm test
npm run build
```

## 许可证

FishAgent 采用 AGPL-3.0-only 发布。详见 [许可证](LICENSE) 和 [第三方声明](apps/api/THIRD_PARTY_NOTICES.md)。

[友情链接 · Linux Do](https://linux.do/)

## Star 趋势

[![XianYuAgent 的 GitHub Star 累计趋势](https://api.star-history.com/svg?repos=chemmhi/XianYuAgent&type=Date)](https://www.star-history.com/#chemmhi/XianYuAgent&type=date)
