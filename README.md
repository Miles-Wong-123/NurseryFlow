# NurseryFlow 苗圃工作台

面向自有苗圃的工程供货管理系统。现场登记地块和批次，销售完成配苗、报价和锁苗，苗圃按车出圃，财务按合同节点核销到账。老板可从订单查到供苗地块、合格数量、未收余额和项目毛利。

## 在本机打开

安装 Git、Docker 和 Docker Compose v2，确认 Docker 已启动。在仓库根目录运行：

```sh
./scripts/dev-up
```

打开 [本地工作台](http://127.0.0.1:8086)。账号包括 `admin`（管理员）、`boss`（老板）、`sales`（销售）、`nursery`（苗圃）、`finance`（财务）。首次临时密码在本机 `.runtime/dev.env` 的 `DEV_INITIAL_PASSWORD` 字段，首次登录须换成个人密码。五个账号分别改密。重复启动保留数据和已更换的密码。

从「客户与报价 → 滨河园区春季补植」查看演示询价，从「苗圃库存 → 东圃一号地」核对朴树批次。项目原需求是胸径 12–13 cm、20 株，其中 PC-DEMO-01 在圃 120 株、合格可供 45 株。同数字的地径档不纳入匹配。详见[试点操作步骤](docs/operations/pilot.md)。

```sh
./scripts/compose ps
./scripts/compose logs --tail=100 api
./scripts/compose down
```

## 目录与评审

| 位置                                                                        | 维护内容                                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [apps/web/src/app](apps/web/src/app)                                        | 工作台外壳、权限导航、会话及网络入口                                           |
| [apps/web/src/features](apps/web/src/features)                              | identity、inventory、sales、orders、fulfillment、finance、workbench 各岗位页面 |
| [apps/api/src/modules](apps/api/src/modules)                                | 对应业务接口、事务规则和模块回归测试                                           |
| [apps/api/prisma/migrations](apps/api/prisma/migrations)                    | PostgreSQL 表、约束、视图的版本历史，由 Prisma 顺序执行                        |
| [packages/contracts](packages/contracts)                                    | 跨应用共享的会话、岗位、工作台及对客报价类型                                   |
| [tests/scenarios](tests/scenarios)                                          | 从独立库存快照回放五类客户询价、报价和交付                                     |
| [tests/e2e](tests/e2e)                                                      | 浏览器登录、跨岗订单验收及手机实测                                             |
| [deploy](deploy) / [scripts](scripts)                                       | 镜像、Compose、代理、可重复的运行和恢复入口                                    |
| [docs/architecture](docs/architecture) / [docs/operations](docs/operations) | 工程边界、部署与试点交接                                                       |
| [openspec](openspec)                                                        | 行为规格、设计及逐项验收清单                                                   |

## 开发与验证

源码调试及自动化检查使用 Node.js 24.23.0 和 pnpm 10.28.2。容器启动不依赖宿主机安装 Node。使用 nvm 的开发者可以运行：

```sh
nvm install
npm install -g pnpm@10.28.2
pnpm install --frozen-lockfile
pnpm -r build
./scripts/test-api
./scripts/test-scenarios
./scripts/test-e2e
```

`test-api` 启动独立 PostgreSQL 17 并验证交易及权限。浏览器验收默认使用本机 Chrome，也可运行 `pnpm exec playwright install chromium` 后设置 `CHROME_CHANNEL=chromium`。它会初始化独立数据库和附件卷，默认端口 8087，结束后清理本次环境并把订单核对结果写到 `.runtime/acceptance.json`。部署和恢复演练参见[服务器手册](docs/operations/deployment.md)和[演练记录](docs/operations/rehearsal.md)。

本版采用 React、Vite、Ant Design、NestJS 和 PostgreSQL。公开报价输出使用独立字段契约，库存和核销金额由服务端事务核对。[首版 OpenSpec 方案](openspec/changes/nurseryflow-v1-workbench/proposal.md)

[五类客户场景验收与操作入口](docs/operations/scenario-acceptance.md) · [首版技术验收记录](docs/operations/acceptance.md)
