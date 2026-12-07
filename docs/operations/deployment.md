# 单服务器运行手册

## 首次上线

维护脚本使用 Bash、Python 3、OpenSSL、shasum 和 Linux mountpoint。核实主机 CPU 架构、Linux 版本、Docker/Compose、可用内存和磁盘、域名 DNS、现有 TLS 代理及 8086 回环端口。确认防火墙、证书续期、数据库与附件增长空间、独立备份挂载及负责恢复的人员。Compose 项目名保持稳定，卷的生命周期独立于发布目录。

将指定 Git 提交检出到 /opt/nurseryflow/releases/<版本>，在 /etc/nurseryflow/production.env 创建只允许运维账户读取的配置。以 deploy/compose/.env.example 为参考，填写真实 HTTPS 来源，POSTGRES_PASSWORD 使用随机十六进制值，APP_VERSION 填不可复用的版本标签。镜像按服务器 CPU 架构构建，在镜像仓或离线库保留本次与上次版本。数据库密码应在首次初始化前确定，已有库轮换密码须同步数据库角色及应用配置。

```sh
export NURSERYFLOW_ENV_FILE=/etc/nurseryflow/production.env
./scripts/compose build api web
./scripts/compose up -d --wait
./scripts/compose exec api node dist/modules/identity/cli.js bootstrap-admin admin 管理员
./scripts/release-images running
```

首次管理员密码通过终端隐藏输入。按 deploy/proxy/https.example.conf 接入现有 HTTPS 入口并检验代理配置再重载。外层代理须覆写 X-Forwarded-For 为直连客户端地址，内部 web 仅绑定回环接口。使用真实域名登录、改密、上传凭证并重启验证。数据库连接只在 Compose 私有网络内开放。

| 配置 | 作用 |
| --- | --- |
| COMPOSE_PROJECT_NAME / APP_VERSION | 稳定的部署标识、不可变版本标签 |
| APP_ENV / PUBLIC_ORIGIN | 生产填 production 和完整 HTTPS 来源（不带路径或尾斜线） |
| HTTP_PORT | 内层 web 的主机回环端口 |
| POSTGRES_PASSWORD | 数据库私有凭据，不提交 Git |
| DATABASE_URL / ATTACHMENT_DIR | Compose 为 API 配置的数据库连接和私有卷路径 |
| DEV_INITIAL_PASSWORD | 仅用于本地演示初始化，已改密账号不会被种子覆盖 |

## 检查和排障

`/api/v1/health/live` 检查进程，`/api/v1/health/ready` 检查业务迁移和数据库。浏览器响应头中的 x-request-id 可与 `./scripts/compose logs api` 对应。用 `./scripts/compose ps -a`、`./scripts/compose logs migrate` 定位启动问题。页面提示来源无效时核对 PUBLIC_ORIGIN 与浏览器地址是否完全一致。证书、备份位置、恢复密钥和私有 env 配置保存在企业受控的位置。

## 备份与恢复

配置每日维护窗口，在异机存储挂载目录执行 `NURSERYFLOW_ENV_FILE=/etc/nurseryflow/production.env ./scripts/scheduled-backup /mnt/nurseryflow-backups`。例如在 Linux 维护账户定时表中添加 `15 2 * * * NURSERYFLOW_ENV_FILE=/etc/nurseryflow/production.env /opt/nurseryflow/current/scripts/scheduled-backup /mnt/nurseryflow-backups`。将 current 指向已验证版本，给调度账户 Docker、挂载点及私有配置的必要权限。

备份入口先停止 API 并等待连接结束，再生成数据库 dump、附件归档、运行镜像标识及 SHA-256 校验清单。成功后恢复 API；失败的临时目录不会作为完整备份。定时入口核对异机挂载，并在成功备份后保留最近 30 天的完整备份集。企业凭据、证书、配置和镜像另行加密归档，指定恢复人员和定期验证频率。

恢复时使用新的 COMPOSE_PROJECT_NAME、独立端口、空卷以及备份对应的镜像标签和内容摘要。执行 `NURSERYFLOW_ENV_FILE=/etc/nurseryflow/restore.env ./scripts/restore /mnt/nurseryflow-backups/<备份集>`。核对指定订单、批次流水、应收余额和附件内容后再切流。实测步骤见 [rehearsal.md](rehearsal.md)。

## 升级与回滚

1. 保留当前镜像，记录内容摘要和恢复点。先在隔离环境用上一版本备份试跑新迁移和业务验收。
2. 生产进入维护窗口，停止 API 写入并保全完整备份。在升级环境配置新版本。执行单次 migrate，确认退出码和迁移记录，再启动并检查就绪。
3. 核对真实域名的登录、私有附件及订单查询后开放写入。兼容性升级可回切保留的旧镜像。迁移失败时保留失败记录和现场，核对实际表状态后修复或选择旧版本。
4. 不兼容迁移须使用同一备份集恢复到新卷。升级后若已产生交易，先导出并核对新增订单、库存及到账，由负责人确认恢复点和补录方案。旧库保留至复核完成。
