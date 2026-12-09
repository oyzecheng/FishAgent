# 自动回复的新消息与买家身份边界

## 用户行为与范围

AI 只回复本次服务启动后产生的新买家消息，且当前闲鱼账号必须是会话商品的卖家。服务启动前的消息、无有效平台时间的消息、对方是卖家或无法确认买卖关系的消息均不得触发 AI。历史记录继续同步、展示和人工回复；不删除聊天记录，不限制人工外发。重新登录、连接重建和历史补拉不重置启动边界。API 与 Worker 的消息入口、延迟发送和 outbox 恢复均须遵守边界。关闭账号自动回复后，未发送的任务不得继续外发。

## 实现与证据

切片位于正式 API 的 IM 导入、AutoReplyService 与可靠发送器；消息列表与人工发送沿用现有接口及账号授权。身份只使用平台结构化卖家信息和账号范围内的精确商品归属，不根据消息正文、昵称、用户 ID 字段名称或商品标题判断。缺少归属证据时拒绝自动回复。历史和已成功外发保留原始事实，未发送的旧任务终止后不因配置切换复活。

验证采用隔离 Memory/PostgreSQL 数据、捕获式外部发送器和正式 API 回归；禁止向真实用户发送验证消息。测试覆盖：启动前/后、边界时间、缺失时间、重连回补、旧队列恢复、已成功外发恢复、买家/卖家/未知身份、账号和商品隔离、等待期间关闭开关与人工回复。受影响的类型检查、构建和独立审核须通过。

浏览器 E2E 和真实闲鱼外发未执行时，必须单独列明，不能以单元测试代替真实外部验收。回滚通过 revert PR；回滚可能恢复旧版历史自动回复行为，应保持账号自动回复关闭，保留数据库消息和运行数据。

## 本次实现

- 启动边界取 IM owner 所在进程的启动时间；Worker 通过现有认证 RPC 取同一边界，重连和扫码不会刷新边界。逐条消息必须有可信的平台创建时间；会话修改时间、顶层 envelope 时间和接收时的时间不能授权 AI。
- 消息保存 `sender_ref` 和逐条商品 `product_ref`。可信归属单独存于 `products.xianyu_item_owners`，只由当前凭证的自有商品列表或实时平台详情写入，不从可编辑商品属性、账号资料或会话当前商品推断。账号自身身份取有效凭证 Cookie 的 `unb`。
- 正式 `XianyuImService` 三条导入路径区分 `buyer / seller / unknown / agent / system`。模型入口、初始等待窗口、多段回复、旧 run/outbox 恢复及最终 socket 写入前使用同一准入。最终异步准入完成后再次同步检查最新系统用户池。
- 配置新增 `last_disabled_at`，关闭 AI 或切到模拟模式时记录边界；再次开启保留边界，旧消息和未发送任务不复活。成功外发仍可补记真实历史，不再次发送。
- 历史消息列表、人工发送接口及页面布局不变。前端类型支持 seller/unknown，仍按消息方向显示；浏览器回归新增这两种角色的正常列表展示断言。
- 迁移 `077_auto_reply_message_identity.sql` 可重复执行；不删除消息，不修改既有商品属性。回滚保留新增列和归属表，先关闭 AI，再通过 revert PR 回滚应用。

## 2026-12-09 本地验证结果

验证环境为 Node 24.22.2 / npm 11.19.1。数据库使用单独创建的 `fishagent_reply_scope_30956`；未用运营数据库做测试，未向真实闲鱼用户外发。

| 检查 | 结果与边界 |
| --- | --- |
| API / Web typecheck、build | 通过 |
| IM / 自动回复 / outbox / 系统池 / 商品详情范围回归 | 366 项中 365 通过，1 项明确排除下述已复现的 main 基线失败；包含真实 PostgreSQL 新准入测试 |
| 最终 socket / 系统池热更新 / RPC / admission 集中回归 | 50/50 通过；包含异步准入期间将接收人加入系统池，实际外发次数为零 |
| PostgreSQL | sender/product 持久化与 reconcile、seller/unknown 约束、首次 simulate→live、关闭→开启、旧 outbox 终止通过；全部迁移空库连续两遍及写入数据后第三遍均通过 |
| Web 消息域 | 10 个测试文件、50/50 通过 |
| Web 全量 | 首次 593/595 通过，NativeVerificationPanel 两项时序用例失败；该文件在 main 和本分支分别独立重跑均为 19/19 通过，不宣称全量首次通过 |
| Chrome + CDP / 正式前端 / 真实 API / 隔离 PostgreSQL | 已通过历史 205 条分页、实时消息、seller/unknown 正常列表展示；完整脚本在既有布局样式断言处中断，见下述基线问题 |
| Compose 配置、git diff --check | 通过 |
| 独立只读审核 | 已复核时间、凭证身份、RPC 参数、迁移幂等、配置关闭和系统池异步等待边界；最终未发现本次源码实质阻塞 |

可复现的范围回归命令（`TEST_DATABASE_URL` 必须指向调用者准备的隔离、已迁移数据库）：

```bash
TEST_DATABASE_URL="$ISOLATED_DATABASE_URL" node --import tsx --test --test-timeout=15000 \
  --test-skip-pattern='real push handles a GitHub skill question' \
  apps/api/scripts/auto-reply*.test.ts apps/api/scripts/xianyu-im*.test.ts \
  apps/api/scripts/xianyu-system*.test.ts apps/api/scripts/xianyu-chat-refresh-integration.test.ts \
  apps/api/scripts/xianyu-item-detail*.test.ts
npm --workspace apps/web run test -- --run src/features/messages
npm run typecheck
npm run build
npm run compose:config
git diff --check
```

## 已知验证限制

1. `auto-reply-e2e.test.ts` 的 GitHub 搜索工具数量断言得到 `4 !== 5`；未修改的 main 单独执行同一用例也失败。本次不修改无关工具选择逻辑，范围回归显式排除这一个用例，原断言保留。
2. 完整 Chrome 消息脚本在 `justifyContent: flow-start` 与旧断言 `flex-start` 不一致处失败；main 使用相同本机 Chrome、独立数据库和配置复跑同样失败。本次新增角色展示和历史分页断言在此前均通过，不将整条脚本标记为通过，不修改页面样式或放宽布局断言。
3. 未执行完整根目录 `npm run verify`、生产发布、真实闲鱼自动外发和高保真视觉回归。没有本次固定 viewport 的视觉交付证据；本次仅改消息身份契约，无视觉设计改动。整体交付为“已实现，范围内验证通过；完整验证部分阻塞”，不能据此宣称生产平台外发已验收。
4. 本切片未修改 Planner、Plan contract、strict Runtime、Agent/Skill prompt 或 Provider wire；新增 RPC 白名单与 MTOP 分派仅用于业务适配器，不生成或判断 Plan steps。真实平台身份仍依赖平台数据，缺少证据一律转为人工处理。

## 本地启用与回滚

合入后重新运行 `npm run dev`，predev 会执行迁移 077 并重启 API/Worker。首次需要成功同步当前账号的商品，或重新从平台获取商品详情，建立可信归属；命中旧详情缓存、仅存在本地商品属性，以及没有逐条商品 ID 的消息都不会授权 AI。AI 的原有开启开关和 live 环境限制继续生效，不新增设置入口。

本次不启动携带运营凭证的 dev 服务来做外发验证。临时浏览器、验证服务及验证终端已关闭，隔离数据库已删除；运营数据卷和运行配置保留。

## Git 交付记录

- 修复提交：`6eb630dee1032abd0226753022e39c22a6fb1ac9`。
- [PR #3](https://github.com/oyzecheng/FishAgent/pull/3) 已通过 GitHub 合入，合并提交 `5f5fa06314c73cea16883e4beaaa6ee336bcd7d9`；原 main 工作区已以 `--ff-only` 同步。
- 合后在 main 执行 admission、真实隔离 PostgreSQL、系统池、owner RPC 和 IM gateway 共 51/51 通过，API/Web typecheck 和 diff 检查通过。
- 本记录经后续文档 PR 回写；记录 PR 合入后清理功能 worktree、本地/远程功能分支及自己持有的 merge lock。
