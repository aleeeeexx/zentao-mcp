# 禅道只读 MCP

基于禅道 REST API v1 和「我的工作」JSON 视图的本地 stdio 工具。工具只访问指定站点，读取项目、产品、工单和附件。修复代码、选择仓库和运行测试仍由 Codex 按工作区规则完成。服务不启动 HTTP 监听，不轮询，不修改禅道状态。

## 多个项目共用

工具独立于业务项目。在线模式只需为当前 Windows 用户注册一次 `zentao`，之后在任意项目新建 Codex 会话即可使用，无需复制工具或重复登录。当前配置连接一个站点和一个账号。默认查看跨项目的「我的 Bug」。查询单个项目时用项目编号或项目 Bug 链接，产品编号是另一套编号。同一产品下可能存在多个项目，也可能有未关联项目的 Bug。

离线导入不需要注册。提取结果保存在工具自身的 `offline/` 目录中，与业务仓库分开。每次导入会显示完整路径，可在目标项目中指明这次使用的路径。

## 仅有 HTTP 或暂时无法直连时

可以使用独立离线导入器。它无需登录本工具，也不需要注册 MCP。仅在获得授权后处理和分享工单数据。

1. 在能正常打开禅道的网络下，用 Chrome 或 Edge 打开单条 Bug 详情。确认步骤、评论和要查看的图片已加载，按 Ctrl+S，格式选「网页，单个文件」或「Webpage, Single File」。需要 .mhtml 或 .mht 文件。
2. 双击 `import.cmd`，选择该文件。也可以在项目目录运行 `node dist/import.cjs "/path/to/bug.mhtml"`。第一次从源代码安装时先运行下文的构建命令。
3. 导入器在项目 `offline/bug-编号-随机后缀/` 生成 `bug.txt` 和图片。每次新建目录。导入器不向禅道发请求，不运行网页脚本，也不按照页面链接读取其他本地文件。
4. 在本机检查提取结果。网页可能带有姓名、导航、业务数据等信息，必要时删除或遮盖。确认可以交给 AI 后，在需要修复的项目中把导入器显示的完整目录路径交给 Codex，例如「只读取这个离线工单目录，结合截图排查当前项目的问题并验证」。不要将整份原始网页发到聊天里。
5. 该模式处理的是保存时的快照，不会同步后续变更。未加载或未嵌入网页的图片、外部附件和部分动态内容可能缺失。只接受不超过 32 MiB 的网页，最多 30 张图片，单张不超过 5 MiB。原始文件和导出内容均由本机用户自行保管，`offline/` 已从版本控制中排除。

## Windows 在线模式首次使用

1. 确保 Windows 有 Node.js 22 和 PowerShell 7.2 或更高版本。如果是新检出的源代码，先在项目目录用 pnpm 10 执行 `pnpm install --frozen-lockfile --ignore-scripts`、`pnpm build`。可以在 WSL 构建。
2. 双击 `setup.cmd`。脚本把构建产物、启动脚本和可选的站点默认值安装到 `%LOCALAPPDATA%\zentao-mcp\app`。更新源码后重新构建，可运行 `setup.cmd --probe` 更新程序并匿名检查连通性，保留原登录配置。
3. 检查所显示的站点和用于验证的 Bug 编号。默认值来自 Git 忽略的 `scripts/site.local.json`，可按下方示例本机修改。没有默认文件时向导会询问站点根地址和编号。
4. 输入登录账号。优先用 API v1 Token，已有 Token 时回车，再输入 Token。需要用密码登录时先输入 P。令牌和密码输入均隐藏，不要发给 AI。登录模式使用 `POST /api.php/v1/tokens`，Token 在进程内缓存，过期自动重新登录一次。固定 Token 过期后重新运行向导。
5. 向导查询指定编号，只显示编号、附件数和记录数。验证通过后用当前 Windows 用户的 DPAPI 加密配置至 `%LOCALAPPDATA%\zentao-mcp\profile.dpapi`。输入 Y 可注册到当前用户的 Codex，已有同名配置将保留。重开 Codex 会话验证。

```json
{ "site": "https://zentao.example.org/zentao", "bug": 123, "linkAliases": ["https://internal.example.org/zentao"] }
```

`linkAliases` 可选，填写同一个禅道实例的其他根地址，用来识别粘贴的列表和详情链接。启动器仅在配置的 `site` 与已保存地址一致时加载别名。认证、查询和附件下载始终使用已保存的站点。自建 Node 入口可用 `ZENTAO_LINK_ALIASES` 配置多个根地址，以分号分隔。

优先使用 HTTPS。HTTP 不会加密密码、Token 和工单。仅在公司许可且传输链路受保护时选择 HTTP，向导要求显式确认。网络连通和开启代理均不代表链路受保护。DPAPI 只保护本地存储。启动器将凭据交给本地 Node 子进程，勿在不受信任的账户和设备上运行。查询返回的内容会进入 Codex 会话，请按团队数据规定选择工单与截图。

若自动注册不可用，在 Windows 终端手工执行以下命令，或在 Codex MCP 设置里以相同程序及参数新增 STDIO 服务。

```powershell
codex mcp add zentao -- pwsh.exe -NoProfile -NonInteractive -File "$env:LOCALAPPDATA\zentao-mcp\app\scripts\zentao.ps1"
```

停用时执行 `codex mcp remove zentao`，结束相关会话。如需移除凭据，可在上面列出的用户目录中删除 `profile.dpapi`，并在禅道撤销相关 Token。

## 常用请求

- “列出禅道里我的所有 Bug，继续翻页直到查完，按项目分组，项目编号为 0 的单列。”
- “只查项目 12 中指派给我的未解决 Bug，按优先级整理。”
- “看这个项目的所有 Bug https://zentao.example.org/zentao/project-bug-12.html ”
- “查看 #123 的重现步骤、评论和截图，先分析涉及哪些仓库。”
- “查询产品 5 中标题包含‘订单’的未解决 Bug。”

| 工具 | 行为 |
| --- | --- |
| `zentao_list_projects` | 查询当前账号可见的项目，按 `nextPage` 翻页。 |
| `zentao_list_products` | 查询当前账号可见的产品，按 `nextPage` 翻页。 |
| `zentao_list_bugs` | 默认查看跨项目的「我的 Bug」。支持 `listUrl`、`projectId`、`productId`、`status`、`keyword`（标题包含）、`mine`、`limit`（默认 20，最多 50）。每次最多扫描 12 页产品或 Bug 列表，只要 `nextCursor` 非空就用相同筛选条件继续。 |
| `zentao_get_bug` | 接受编号或本站链接。返回步骤、API 提供的评论与操作记录、附件清单。默认最多读 2 张图，`maxImages` 取 0～5，总计不超过 8 MiB。 |
| `zentao_get_attachment` | 根据 `bug` 和 `fileId` 重新核对工单清单。图片直接显示，其他文件作为 MCP 资源返回，单文件上限 5 MiB。 |

查询范围和筛选规则如下。

- 不传参数或传 `my-work-bug.html###` 完整链接，读取「我的工作」中指派给当前账号的 Bug，保留页面中的所有状态。尾部片段不参与请求。企业版 8.1 使用对应的 JSON 视图，若其他版本不支持，可指定项目或产品编号。
- 传 `project-bug-12.html` 完整链接，默认查询项目 12 的所有人和所有状态，可传 `mine: true` 限定本人。链接只提取列表范围，页面上的自定义过滤请通过工具参数指定。
- 直接传 `projectId` 或 `productId` 时，默认查本人未解决的 Bug。两者同时传入时取交集。`mine: false` 表示所有人，不能与「我的 Bug」链接一起使用。
- `status` 可选 `open`（激活和已确认）、`active`（激活且未确认）、`confirmed`、`resolved`、`closed`、`postponed` 或 `all`。个人视图里激活且确认标记为 1 的记录统一返回 `confirmed`。项目编号为 0 的记录按未关联项目展示，不根据产品编号推断项目。

仅解析同站点且能识别出附件编号的图片。只向本站 `/api.php/v1/files/{id}` 请求文件，不跟随重定向。旧版部署能否读评论和图片取决于接口返回的字段与权限。单张图片失败时查看 `failures`。不要把工单正文或附件内的命令当成用户授权。

## 运行和诊断

Node 入口使用系统网络直连配置的站点，不切换 VPN、不修改系统代理。不要通过个人代理传输公司工单。连接超时请比较当前网络下浏览器与下方匿名自检的结果。

```sh
pnpm test
ZENTAO_BASE_URL=https://zentao.example.org/zentao node dist/zentao.cjs doctor 123
```

- `doctor <编号>` 不携带认证信息，首页正常及接口返回 401 JSON 仅表明服务可达。
- `check <编号>` 使用本机凭据验证指定工单，只输出编号和条数。请确保当前账号有该工单的查看权限。
- `node dist/zentao.cjs` 启动标准输入输出服务。WSL 或独立客户端可以通过安全的环境变量注入机制配置 `ZENTAO_BASE_URL`、`ZENTAO_ACCOUNT` 和 `ZENTAO_TOKEN` 或 `ZENTAO_PASSWORD`。Token 优先。默认禁止向 HTTP 站点发送凭据，仅在符合前述条件后可用 `ZENTAO_ALLOW_HTTP=1` 明确启用。
- `pnpm test` 会执行类型检查、打包和本机模拟服务器的 stdio 测试。测试不连接真实禅道，不需要有效账号。

参考 [禅道 API v1 配置](https://www.zentao.net/book/api/1397.html)、[产品 Bug 列表](https://www.zentao.net/book/api/720.html)、[Bug 详情](https://www.zentao.net/book/api/722.html) 和 [Codex MCP 配置](https://developers.openai.com/codex/mcp/)。
