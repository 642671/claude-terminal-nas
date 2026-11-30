# Claude Code 终端（TOS 7 Docker 应用）

把 Claude Code CLI 封装成 TOS 应用中心可安装的 Docker 应用。用户只填 **模型地址 / API Key / 模型名**，就能在 NAS 上直接聊天或使用终端；不需要自己开代理，也永远不会进入 Anthropic 官方登录流程。

同时提供 **x86_64** 与 **aarch64** 两个架构的应用包。

## 功能

- **聊天工作台（主界面）**：新建/切换/重命名/删除会话；Markdown、代码高亮与一键复制；流式输出与停止；工具调用可折叠查看命令、输入与结果；输入框上方切换模型与思考强度，从下一条消息生效；每条助手消息记录所用模型与强度；上下文用量条（70% 黄、90% 红并提示接近上限）；窄屏抽屉式侧栏。
- **工作区**：左侧「+ 新建工作区」，填了 git 地址会自动 clone（isomorphic-git，支持带账号密码的 HTTPS 地址），不填则建空目录；数据在 `/data/workspaces/<slug>/`。会话归属工作区，点工作区只看它的历史；工作区可重命名、删除（二次确认，会话先归档到其它工作区）。
- **历史排序**：按最近活动（默认）/ 按工作区分组 / 按创建时间；刷新与重启后保持。
- **Bot（助手档案）**：一个有名字、有指令、有记忆的助手。`/data/bots/<slug>/` 下的 `SOUL.md`（人设）、`AGENTS.md`（规矩）、`MEMORY.md`（记忆）每轮注入。Bot 可在任意工作区新建会话，并跨工作区打开、重命名、移动、归档/删除会话；也能把普通会话指派给 Bot，历史保留、指令立即生效；Bot 可用文件工具改写自己的 MEMORY.md。
- **网页终端（高级）**：带访问密码鉴权的 ttyd 终端，可直接敲 `claude`。
- **SSH 入口**：`docker exec -it claude-code-terminal claude`。
- **立即生效**：设置页保存后，下一条消息/下一次终端启动即使用新配置，无需重启容器。

## 关键设计

| 项目 | 选择 |
| --- | --- |
| Claude Code | `@anthropic-ai/claude-code` **2.1.332**（锁定版本，原生二进制，预置于 `vendor/`，运行时不依赖 npm 联网） |
| 基础镜像 | `node:22-bookworm-slim`（glibc；Node 22，内置 `node:sqlite`） |
| 运行用户 | `1000:1000`；compose 逐 service 写死 `user:`，容器内无 root 服务 |
| Web 服务 | Node 标准库，零第三方运行时依赖 |
| 终端 | ttyd 1.7.7（随包预置），仅监听 `127.0.0.1:7681`，由带登录的 Web 服务反代 |
| 数据库 | `/data/app.db`（SQLite WAL：会话、消息、工作区、Bot） |
| 配置 | `/data/config.json`（600） |
| 访问密码 | `/data/.access_password`（600） |
| Claude 主目录 | `/data/home`（600/700，含会话与 `.claude.json`） |
| 工作区 | `/data/workspaces/<slug>/`（可读写） |
| Bot 档案 | `/data/bots/<slug>/{SOUL,AGENTS,MEMORY}.md`（600） |
| 会话驱动 | 每轮一个 `claude -p` 进程：`--output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions --model <m> [--effort <e>]`；首轮 `--session-id`，续聊 `--resume <sid>`；停止按钮终止进程 |

### 会话怎么驱动

后端直接调用随包预置的 `claude` 二进制，用 `--output-format stream-json` 读取事件流，把文本、工具调用、用量映射成 SSE 推给前端。每轮单独起一个进程，提示词从 stdin 传入；同一会话用 `--resume <claude_session_id>` 续上下文，因此工具能力、事件流和 Orca 里的体验一致。停止按钮向进程发 SIGTERM，并把已生成的部分内容落库。

### Bot 注入

Bot 的 `SOUL.md` / `AGENTS.md` / `MEMORY.md` 会拼成系统提示。首轮用 `--append-system-prompt` 注入；Claude 会把 system prompt 缓存进会话，`--resume` 时不会重新读取，所以续聊时把当前三份文件作为 `<bot-context>…</bot-context>` 前缀随消息一起发送，保证改人设、改记忆后下一轮立即生效。

### 不走官方登录

`claude` 命令始终是 `/usr/local/bin/claude` 包装脚本 → `app/claude-exec.js`。它只从 `/data/config.json` 读取用户配置，注入：

```
ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_MODEL
```

未配置时直接打印明确提示并以 2 退出，**不会启动真实 CLI**，因此没有任何官方登录路径。应用界面只有“模型设置”，没有账号/登录入口。

### openai 协议风格

Claude Code 只讲 Anthropic `/v1/messages`。当用户选择 `openai` 风格时，容器内 `127.0.0.1:8788` 的适配器把请求转换为 `/v1/chat/completions` 并转换回 Anthropic SSE；对用户不可见，也不需要用户启动任何东西。默认 `anthropic` 风格则直接连接用户地址。

## 视觉（P4）

安静的深色工具风格，单强调色，自包含静态文件（原生 JS + 一份 CSS），不引 UI 框架。

- 背景三层 `#0E1116` / `#151A21` / `#1C222B`；文字 `#E6EAF0` / `#9AA4B2` / `#8B95A5` / `#828C9D`（比规格的 `#6B7686` 更亮，以保证对比度）；强调色 `#5B8CFF`；成功 `#3DD68C`；警告 `#E6B455`；错误 `#F0616D`。
- 侧栏 264px，历史按「今天 / 昨天 / 更早」分组；正文 15px / 1.65，对话列最大 760px；8px 栅格，卡片圆角 12px，输入框圆角 14px。
- 对比度（相对面板 `#151A21`）：正文 14.47:1，次要文字 6.93:1，弱化文字 5.78 / 5.15:1，强调色 5.53:1，错误 5.52:1，成功 9.32:1；浮层菜单上最弱的弱化文字 4.71:1，均 ≥ 4.5:1。支持系统「减少动态效果」，窄屏侧栏为抽屉。
- 浅色主题未实现（样式已按 token 组织，后续可换值扩展）。

## 目录

```
app/                 Node 服务、Claude 启动器、前端静态文件、lib/（db/workspaces/bots/runner）
packaging/           config.ini / docker-compose.yml / .lang / .svg
scripts/             拉取二进制、构建镜像、打包
tests/               单元测试、mock 上游、验收脚本、截图脚本
vendor/              fetch-vendor.sh 生成（不入库）
dist/                构建产物
```

## 构建

需要 Docker、npm、curl（构建机，非 NAS 也可以）。

```bash
scripts/fetch-vendor.sh
cd app && npm ci --omit=dev && cd ..
scripts/build-image.sh x86_64
scripts/build-image.sh aarch64
scripts/make-package.sh x86_64 1.0.0
scripts/make-package.sh aarch64 1.0.0
```

仓库内 `.github/workflows/build-and-push.yml` 会在手动触发或推送 `v*` 标签时，用 Actions 的 `GITHUB_TOKEN` 构建并推送两个架构的镜像到 GHCR，同时把两个应用包作为构建产物上传。镜像用 `docker manifest` 合成 `1.0.0` 多架构标签。

基础镜像必须保持 glibc（`bookworm-slim` / Debian），`vendor/` 里的 `claude` 与 ttyd 都是 glibc 二进制，不要换成 Alpine。aarch64 镜像在 x86 构建机上用“拉取 arm64 基础镜像 + 复制产物 + commit”的方式组装，不需要 qemu 构建；运行 arm64 容器验证时仍需 NAS 具备 binfmt/qemu（或在一台真实 arm64 设备上验证）。

## 测试

```bash
node --experimental-sqlite --test tests/unit.test.js
node tests/mock-upstream.js     # 监听 0.0.0.0:19190，供验收使用
node tests/accept-chat.js       # 聊天、模型/强度切换、停止、持久化
node tests/accept-p23.js        # 工作区、排序、Bot、移动/指派/删除
```

验收脚本面向 `http://10.18.15.157:19180` 的测试部署，密码从环境变量 `CC_PASS` 读取，不要写进脚本或日志。

## 安装与镜像

应用包内严格只有 4 个文件（config.ini / .lang / .svg / docker-compose.yml）。包内 compose 直接引用 GitHub Container Registry 的多架构镜像：

```yaml
image: ghcr.io/642671/claude-terminal-nas:1.0.0
```

镜像包 `ghcr.io/642671/claude-terminal-nas` 已设为公开，安装时 Docker 会按 NAS 架构自动拉取 amd64 或 arm64 层，不需要先 `docker load`，也不需要登录。网络能访问 `ghcr.io` 即可；如果不能直连，可先手动拉一次：

```bash
docker pull ghcr.io/642671/claude-terminal-nas:1.0.0
```

源码仓库是私有的；需要源码、镜像或重新发布时联系仓库所有者。重新发布可在 Actions 中手动运行 `build-and-push`，也可按上面的构建步骤在本地构建；推送到 GHCR 需要带 `write:packages` / `read:packages` 权限的 token（`gh auth refresh -s write:packages,read:packages` 后用 `gh auth token` 管道给 `docker login`）。

## 安全说明

- Key 只写 `/data/config.json`（600）；API 返回 `sk-****abcd`；日志统一脱敏；测试与文档不包含真实 Key。
- 容器 `read_only: true`、`cap_drop: ALL`、`no-new-privileges`，仅 `/data` 与 `/tmp` 可写。
- 网页终端和所有写操作都需要访问密码；密码首次显示在设置页，也可 `docker exec claude-code-terminal cat /data/.access_password` 查看。
- 默认 HTTP。暴露到公网前请套 HTTPS 反向代理。
- 聊天中的 Claude 以 `--permission-mode bypassPermissions` 运行，以便工具调用可用；容器已做非 root、只读根文件系统和 capability 收敛，工作区文件可读写。若需要更严格隔离，请把 `/data/workspaces` 挂到独立目录并只放允许访问的文件。
