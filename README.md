# dsh-delete-history

适用于 DeepSeek Harness（DSH）`0.3.0-rc.4` 的社区插件：在界面中**永久删除本地历史对话**。

> **第三方社区插件**：本项目由 [Shirohazju](https://github.com/Shirohazju) 维护，**非 DeepSeek 官方**项目，也不代表 DeepSeek 官方立场。
>
> **删除不可恢复**：不进入回收站，也不会先备份。插件只清理 DSH 自身的本地数据，不修改项目文件、其他会话、第三方费用统计账本或云端数据。

- 源码仓库：<https://github.com/Shirohazju/dsh-delete-history>
- 问题反馈：<https://github.com/Shirohazju/dsh-delete-history/issues>
- 当前版本：`1.0.0` · 许可证：[MIT](LICENSE)

## English Summary

`dsh-delete-history` is a community, MIT-licensed plugin for DeepSeek Harness (DSH) `0.3.0-rc.4`. It permanently deletes selected local conversations—and their subagent descendants—from the sidebar context menu or **Settings → 历史对话管理**. It removes workspace references, projection-cache records, and attachment artifacts that are no longer referenced by any surviving conversation. Project files, other conversations (including manual fork/side/rewind), third-party cost ledgers, and cloud data are left untouched. Deletion is irreversible; the current main-view session is protected, and running sessions are stopped before deletion.

## 兼容性

| 项目 | 要求 |
| --- | --- |
| DSH | `>=0.3.0-rc.4 <0.4.0-0`（当前针对 `0.3.0-rc.4` 的本地 JSONL 布局） |
| Node.js | `>=22.12.0` |
| 会话存储 | 仅支持 DSH 本地 JSONL 会话布局（`DSH_HOME/sessions/<工作区编码>/<sessionId>/session.v4.jsonl.zstd` 及同目录旧版本文件） |

DSH 后续版本可能调整会话存储布局或内部服务接口；升级 DSH 前请先确认兼容性。

## 安装

### 推荐：通过 DSH 插件命令安装

```powershell
dsh plugin add dsh-delete-history
```

也可以在 DSH 的 **Plugins** 界面中搜索并安装 `dsh-delete-history`。

> 新版本发布后的 24 小时内，pnpm 或 registry 缓存可能尚未刷新。如果安装时提示找不到最新版，请显式指定版本：
>
> ```powershell
> dsh plugin add dsh-delete-history@1.0.0
> ```

安装后按 DSH 提示重新加载或重启客户端。

### 从源码本地安装（开发者）

普通用户不需要运行本地安装脚本；仅在直接使用本仓库源码时需要：

```powershell
git clone https://github.com/Shirohazju/dsh-delete-history.git
cd dsh-delete-history

# 默认 dry-run：只打印将要执行的操作，不修改任何文件
node scripts/install.mjs --dry-run

# 确认后写入
node scripts/install.mjs --apply
```

本地脚本行为：

1. 检查目标 profile 的 `package.json`、`dsh.profile.bundles` 和现有 `node_modules/dsh-delete-history`。
2. 备份 profile 的 `package.json`；若存在 `pnpm-lock.yaml` 也一并备份为 `*.bak-<时间戳>`。
3. 若现有 `node_modules/dsh-delete-history` 是合法的本包安装条目（目录/链接、`package.json` 名称为 `dsh-delete-history`、真实目录位于 profile 的 `node_modules` 包槽位），`--apply` 会先只移除这一个已安装包目录，再执行 pnpm add，以刷新 hoisted profile 中可能陈旧的本地副本。dry-run 只打印 `would refresh existing installed package copy`，不删除；验证失败则拒绝删除并退出。
4. 在 profile 目录运行随附 pnpm：
   ```powershell
   node "<pnpm.mjs 路径>" add "file:<本仓库目录>"
   ```
5. 将 `dsh-delete-history` 追加到 `dsh.profile.bundles`，不删除已有 `dependencies` 或 `bundles`。
6. 不启动、不重启 DSH；完成后请自行重启 DSH。

默认目标为 `C:\Users\<user>\.dsh\profiles\desktop`；可用 `--profile <dir>`、`--pnpm <file>`、`--dry-run`、`--apply`、`--help` 调整。脚本不会删除其他依赖、缓存或清单。

## 使用

### 侧栏会话右键菜单

在侧栏任意会话上右键，选择 **彻底删除历史对话**，在确认弹窗中点击 **永久删除**。

### 设置页「历史对话管理」

打开 **设置 → 历史对话管理**：

- 列出所有顶层、非空会话（包含已归档、已置顶会话）。
- 当前主视图正在查看的会话显示「当前会话」，禁用勾选。
- 支持逐条勾选、**全选**、**清空** 和批量删除。
- 批量确认时必须输入精确短语 `彻底删除`，才可点击 **彻底删除所选（N）**。
- 会话超过 500 条时只渲染最近更新的 500 条并给出提示；Host API 单次最多接受 200 个会话，客户端每批最多发送 50 个。

确认弹窗通过 DSH 的 Modal 叠层渲染，可以从设置对话框之上正常操作；Esc/点击遮罩可关闭非提交中的弹窗，关闭后恢复焦点。提交中显示「正在停止并删除…」且不可关闭。

### 保护与提示

- **当前会话禁止删除**：前端禁用并由 Host 再次拒绝，请先切换到其他对话。
- **不可恢复**：弹窗明确警告「此操作不可恢复，不进入回收站，也不会先备份」。
- **部分失败如实报告**：失败项在弹窗内逐条展示标题/ID 与错误；共享附件、其他会话不会被误删。
- **运行中会话**：自动归档停止活动并释放 AgentHandle 后删除；若停止失败，保留该会话文件并如实报告失败，同时尽力恢复本次新加的归档状态。

## 删除范围

### 会删除

仅针对目标会话及其 subagent 后代：

- `DSH_HOME/sessions/<工作区编码>/<sessionId>/` 整个会话目录（包括同目录旧版本会话文件）。
- 工作区实体中的 `sessionIds` 引用、置顶引用、归档引用。
- `session_projcache` 投影缓存记录：先调用 `storageDomain` 的 `table('sessions').delete(id)`，再强制删除 `storages/session_projcache/sessions/<id>.json` 兜底。
- 仅被已删除会话引用、且任何保留会话都未引用的附件正本：
  - 图片对象：`attachments/v1/objects/<sha前2>/<sha>`
  - 文件正本：`attachments/v1/file-objects/<sha前2>/<sha>`
- 文件别名：按「目标会话引用且保留会话未引用的文件名」删除，即使同一 sha 的正本仍被保留；保留会话的别名不受影响。图片引用的显示 `name` 不视为 `files/` 文件别名。
- 可重建派生缓存：`cache/attachments/request-images/`（整个递归删除，确保不残留已删附件的派生图）。

响应中的 `removed` 统计：`sessions` 为删除的普通会话数，`subagents` 为删除的 subagent 数，`attachments` 为实际删除的附件对象/别名文件数，`workspaceRefs` 为解除的置顶/归档/工作区会话引用数，`cacheRecords` 为投影缓存记录数。

### 不会删除或修改

- 项目文件、工作区目录本身、`sessions` 根目录或工作区编码目录。
- 其他会话（包括手动 fork、side、rewind）。
- 与保留会话共享的附件正本和别名。
- 第三方费用统计账本（例如 `dsh-cost-meter` 的数据）：本插件不会读取或修改它们。
- 云端数据、账号数据。

## 安全设计与技术说明

- **Host 侧二次保护**：当前会话由 Host 再次检查；请求必须带 `confirmText: "彻底删除"`。
- **本机请求限制**：删除路由仅接受 loopback socket（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`），依赖 DSH 默认 `auth: 'required'`，并额外要求 `Content-Type: application/json` 与 `X-DSH-Delete-History: 1`。
- **请求限制**：JSON 请求体最大 64 KiB；`sessionIds` 去重后 1..200 条；单条 ID 必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`。
- **路径安全**：只删除 realpath 位于 `DSH_HOME/sessions` 内、基名严格等于会话 ID、且层级为 `sessions/<workspace>/<sessionId>` 的真实目录；拒绝符号链接越界、异常布局和非法快照 location。
- **预检无副作用**：当前会话冲突、缺失 AgentHandle、路径布局异常、日志读取失败等 blocker 会在任何删除动作之前返回 `409`。
- **先停后删**：未归档目标根会话先 `archiveSession(root, { stopActivity: true })`；再按子先父后调用 `handle.dispose()`；任一步失败都不会继续删除该目标的会话文件。dispose 失败时，本次新加的归档状态会 best-effort 通过 `unarchiveSession(root)` 恢复；恢复失败写入 `warnings` 并在 failed error 中说明。
- **AgentHandle 捕获**：Host 在加载时包装 `ctx.agents` 真实实例的 `create` / `createFromData` / `resume`，把 `{ agent, handle }` 存入 `globalThis[Symbol.for('dsh-delete-history.agentHandles')]`；插件卸载时仅恢复仍是自己 wrapper 的方法。
- **重启要求**：若 `ctx.agents.get(id)` 存在但全局 map 中没有同一 `agent` 的已捕获 `handle`，预检返回 `409 restart-required`，不会冒险删除文件。这通常意味着该会话在插件加载前已经打开。
- **日志脱敏**：Host 日志只包含计数、错误码和会话 ID，不打印对话正文。
- **客户端同源请求**：浏览器只向同源 `POST /plugins/dsh-delete-history/delete` 发送请求，每批最多 50 条，顺序发送；确认弹窗使用 DSH 提供的 `Modal`。
- **路由注册**：仅以 exact 方式注册 `/plugins/dsh-delete-history/delete` 与 `/plugins/dsh-delete-history/health`。DSH 的 `client-modules` 用 `/plugins` 前缀资源提供 `/plugins/<包名>/client.js`；注册更长的 `/plugins/dsh-delete-history` 前缀会遮蔽客户端 bundle。

### Host API 摘要

- `GET /plugins/dsh-delete-history/health` → `{ "ok": true, "name": "dsh-delete-history", "version": "1.0.0" }`
- `POST /plugins/dsh-delete-history/delete`
  - 请求头：`Content-Type: application/json`、`X-DSH-Delete-History: 1`
  - 请求体：`{ "sessionIds": string[], "currentSessionId": string | null, "confirmText": "彻底删除" }`
  - 响应 `200`：`{ ok, results: [{ id, status: "deleted" | "skipped" | "failed", title?, error? }], removed, warnings }`；`ok` 仅在无 `failed` 时为 `true`；重复删除或不存在返回 `skipped`。
  - 预检失败返回 `409` 且不删除数据：`current-session-protected`、`restart-required`、`unsupported-layout`、`precondition-failed`。
  - 参数错误返回 `400`：`bad-request`、`confirmation-required`、`too-many`；非本机/缺自定义头/非 JSON 返回 `403 forbidden`。
  - 所有响应带 `Cache-Control: no-store`。
- 删除成功后，Host 对每个被删除会话调用 `ctx.emit('api-session/removed', id)` 通知在线客户端刷新。

## 限制与已知问题

- 当前正在查看的会话禁止删除；请先切换到其他对话。
- 插件加载前已经打开的 live 会话需要重启 DSH 后才能删除。
- 仅支持 DSH `0.3.0-rc.4` 的本地 JSONL 会话布局；其他存储后端或自定义布局会返回 `unsupported-layout` 或 `precondition-failed`。
- 一次 API 请求最多 200 个会话；设置页最多渲染最近更新的 500 条；客户端每批最多发送 50 条。
- 界面入口仅列出顶层非空会话（`!blank && origin !== 'subagent'`）；Host API 若直接收到 subagent ID，会按同一闭包规则处理。
- 删除不可恢复；本插件不提供回收站、备份或撤销。
- 本插件不会清理、读取或修改第三方费用统计账本，也不会触碰云端数据。
- 与保留会话共享的附件正本不会被删除；目标会话独有的文件别名会被清理。

## 测试

```powershell
npm test
# 或
node --test test/*.test.mjs
```

在禁止 Node 测试运行器创建子进程的受限环境中，若出现 `spawn EPERM`，可改用进程内隔离运行：

```powershell
node --test --experimental-test-isolation=none test/*.test.mjs
# 或
npm run test:in-process
```

测试只使用系统临时目录中的夹具，不读取、不写入、不删除真实 `.dsh` 数据，也不会安装到真实 profile。

## 卸载

在 DSH 的 **Plugins** 界面中卸载 `dsh-delete-history`，或按 DSH 的插件管理方式移除该包及其 bundle 配置，然后重启 DSH。卸载不会恢复已永久删除的历史对话。

## 许可证

[MIT License](LICENSE) © 2026 Shirohazju

## 目录结构

```text
dsh-delete-history/
├── package.json
├── cordis.patch.yml
├── LICENSE
├── README.md
├── .gitignore
├── lib/
│   ├── index.js          # Host 插件入口（name / inject / apply）
│   ├── core.js           # 删除引擎、路径/附件安全逻辑、路由 handler
│   └── client.js         # 浏览器模块（无构建、无 JSX）
├── scripts/
│   └── install.mjs       # 可选本地源码安装脚本（默认 dry-run）
└── test/
    ├── helpers.mjs
    ├── core.test.mjs
    ├── route.test.mjs
    ├── client.test.mjs
    └── manifest.test.mjs
```
