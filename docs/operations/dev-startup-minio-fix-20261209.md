# 开发启动 MinIO 镜像修复（2026-12-09）

## 问题与边界

在无 MinIO 镜像缓存的机器执行 `npm run dev`，`predev → dev:prepare` 拉取 `minio/minio:latest` 失败：

```text
pull access denied for minio/minio, repository does not exist or may require 'docker login': denied: requested access to the resource is denied
```

当次 Docker Hub 仓库 API 查询返回 404，Redis/PostgreSQL 仓库查询返回 200；Quay 的 MinIO manifest 请求返回 401。旧的 [2026-10-25 启动记录](dev-startup-fix-20261025.md) 使用本机已有镜像，不能证明首次下载可用。

本次只修复本地开发启动的镜像默认值、示例配置和文档，不修改 API、页面、数据模型、凭证、现有卷映射或生产 Compose。验收目标是首次拉取镜像后，原有 `npm run dev` 完成依赖启动和数据库迁移，并启动 API、Worker 与 Web。

## 修复

开发 Compose 默认使用：

```text
ghcr.io/tsouza/cerberus-mirror/minio/minio@sha256:14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e
```

这是标记为 MinIO `RELEASE.2025-09-07T16-13-09Z` 的历史镜像副本，远程清单包含 Linux ARM64、AMD64、PPC64LE。保留 `OBJECT_STORAGE_IMAGE`，可指定内部镜像源；空值仍使用默认镜像。

副本由第三方仓库保存，固定摘要锁定所下载的内容，不保证托管方长期可用，也不替代官方签名或可信上游的独立来源证明。未独立验证其与已不可访问的官方镜像逐字节一致。它是历史版本，本修复不代表生产镜像维护或安全升级完成。镜像维护背景可参考[副本仓库的问题记录](https://github.com/tsouza/cerberus/issues/3767)。

## 本次验证

环境：macOS ARM64，Node `v24.22.2`、npm `11.19.1`，Docker Engine `20.10.17`、Compose `v2.6.1`。Rex 新标签页的登录环境会选择 npm `8.13.2`；验证标签页显式继承当前终端 PATH，使用符合项目 engines 的 Node/npm。

- 修复前：更新默认镜像断言后，`npm run test:dev-compose` 为 1 通过、2 失败，实际默认值仍为 `minio/minio:latest`。
- 修复后：`npm run test:dev-compose` 3/3 通过，覆盖默认值、显式覆盖及空字符串回退；Compose 配置检查和 `git diff --check` 通过。
- 真实镜像下载：本机此前无该镜像，`docker pull` 成功；返回摘要与默认配置一致，本机选中 ARM64。
- `npm ci`、`npm run typecheck`、`npm run build` 通过；`npm run test:dev-lifecycle` 12/12 通过。
- 独立 worktree 实际执行 `npm run dev`：PostgreSQL、Redis、MinIO 启动，迁移执行至 `076_password_device_aliases.sql`，API、Worker、Vite 启动。
- API `/healthz`、`/readyz` 返回 200，确认 storage 为 `postgres`，数据库与 Redis 正常；前端 `5173` 返回正式 `/src/main.tsx` 入口，其 `/api/v1/auth/session` 代理返回 200。
- MinIO `/minio/health/ready` 返回 200；使用项目现有 `S3CompatibleObjectStorage` 实际创建测试 bucket、写入、读取并比对内容，删除对象后确认读取不存在。
- 独立只读审核未发现阻塞问题，明确保留第三方托管和来源证明的证据边界。

验证服务、Rex 标签页和隔离 Compose 资源在检查后清理。未执行全量业务测试、真实浏览器 E2E、视觉回归、真实闲鱼操作或生产部署；本次证据仅证明开发启动及对象存储基本读写，不替代业务验收。依赖未变更，未处理 `npm ci` 提示的既有依赖审计告警。

## 合并后复核

修复经 [PR #1](https://github.com/oyzecheng/FishAgent/pull/1) 合入，GitHub 返回 merge commit `5852b7418e53ececc6e5544b0acac463259f37a9`。在干净的原始 `main` 工作区执行 `git fetch origin` 和 `git pull --ff-only origin main` 后，Compose 3/3、配置检查和差异检查通过。再次从原项目目录执行 `npm run dev`，确认 API、Worker、Web 成功启动，API `/healthz`、`/readyz`、前端入口和 MinIO 就绪请求均返回 200。随后停止本次启动的服务并关闭验证标签页，主开发环境数据卷保留。

## 回滚

通过 revert PR 回滚本次配置和文档变更，保留业务数据卷及原凭证。回滚后无镜像缓存的机器会重新遇到原下载阻塞；也可在 `.env` 设置组织内部保存的、已验证的 MinIO 镜像引用，无需更改代码或迁移数据。
