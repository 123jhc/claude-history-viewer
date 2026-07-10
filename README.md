# Claude History Viewer

一个面向 Claude Code CLI 的本地、只读历史记录查看器。

它直接读取 Claude Code 已保留的 JSONL 会话文件，在浏览器中按原始顺序展示用户消息、助手消息、thinking、工具调用、工具结果、系统记录和未知记录。项目不会复制、归档或上传你的会话内容，也不会创建会话数据库。

## 功能特点

- 按项目浏览本机仍被 Claude Code 保留的会话。
- 使用首条原始用户消息作为会话名称，不调用模型生成标题或摘要。
- 忠实保留消息顺序、thinking、工具调用、工具结果和系统记录。
- 工具调用与结果默认折叠，超大结果只在展开时读取。
- 支持 Claude Code 的 `persistedOutputPath` 和 `<persisted-output>` sidecar 格式。
- 支持无索引、无持久缓存的精确文本搜索。
- 当前会话持续写入时自动增量刷新。
- 源 transcript 被删除后，界面中的会话也会同步消失。
- 仅监听 `127.0.0.1` 或 `::1`，使用每次启动随机生成的访问令牌。
- 无运行时第三方依赖、无 CDN、无遥测、无云服务。

## 环境要求

- Node.js 20 或更高版本。
- Claude Code CLI（使用插件方式安装时需要）。
- macOS、Linux 或 Windows。

## 推荐安装：Claude Code 插件

先添加本仓库提供的插件 Marketplace：

```bash
claude plugin marketplace add 123jhc/claude-history-viewer
```

再安装插件：

```bash
claude plugin install claude-history-viewer@123jhc-plugins
```

重新打开 Claude Code，然后运行：

```text
/claude-history-viewer:history
```

命令会按需启动本地 helper 并打开浏览器。浏览器停止发送心跳后，helper 会自动退出，不会常驻后台。

### 更新插件

```bash
claude plugin marketplace update 123jhc-plugins
claude plugin update claude-history-viewer@123jhc-plugins
```

### 卸载插件

```bash
claude plugin uninstall claude-history-viewer@123jhc-plugins
```

## 从源码运行

```bash
git clone https://github.com/123jhc/claude-history-viewer.git
cd claude-history-viewer
npm start
```

项目没有运行时依赖，因此不需要先执行 `npm install`。

如果只想临时加载插件，也可以运行：

```bash
claude --plugin-dir .
```

然后输入 `/claude-history-viewer:history`。

## 自定义 Claude 数据目录

默认读取 `~/.claude`。如果你使用了自定义配置目录，请在启动前设置：

```bash
export CLAUDE_CONFIG_DIR=/path/to/your/claude-config
npm start
```

查看器只会扫描该目录下的 `projects/**` 会话文件。

## 隐私与安全边界

- 所有 Claude transcript 均以只读方式原地读取。
- 不修改 transcript 的内容、权限和修改时间。
- 不改变 `cleanupPeriodDays` 或其他 Claude Code 设置。
- 不创建 SQLite、IndexedDB、localStorage 会话缓存或搜索索引。
- 不把对话复制到项目目录、归档文件或云端。
- HTTP API 只接受只读请求，并要求本次启动的 Bearer token。
- 浏览器传入的内容不能选择任意本地文件路径。
- transcript 内容始终作为不可信文本通过 DOM 节点渲染，不直接注入 HTML。

历史可用时间完全遵循 Claude Code 自己的保留策略。Claude Code 或用户删除源 transcript 后，本工具无法恢复。

## 搜索行为

搜索使用大小写不敏感的字面子串匹配：

- 不使用语义搜索或向量数据库。
- 不调用任何 LLM。
- 查询最长 200 个字符。
- 最多返回 100 条结果。
- 每条片段最长 240 个字符。
- 搜索过程中逐文件、逐行扫描，不写入持久索引。

## 开发与验证

```bash
npm run validate
npm test
npm run check
```

`npm run check` 会校验项目结构、Claude Code 插件与 Marketplace manifest，并运行全部合约测试。测试只使用仓库内的合成 fixture，不会读取真实的 `~/.claude` 会话。

项目约束与验收标准见：

- [`AGENTS.md`](AGENTS.md)
- [`docs/PRODUCT.md`](docs/PRODUCT.md)
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)
- [`TASKS.md`](TASKS.md)

## 已知限制

- 仅支持 Claude Code CLI transcript，不支持其他编码代理格式。
- 不提供会话编辑、删除、恢复、同步或续接功能。
- 极长会话仍会构建完整浏览器 DOM，可能占用较多内存。
- WebFetch 保存的二进制 sidecar 目前只显示原始文本标记，不读取或预览二进制文件。

## 参与贡献

欢迎提交 Issue 或 Pull Request。修改实现前请先阅读 `AGENTS.md`，保持只读、零拷贝、本地优先和可验证的产品边界。

## 许可证

本项目采用 [MIT License](LICENSE)。
