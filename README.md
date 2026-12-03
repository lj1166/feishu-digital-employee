# 飞书数字员工 · Feishu Digital Employee

**把 Claude Code 变成飞书群里的同事。** 在群里 @ 它提问、报问题或交代事情，它会自己去翻文档、读代码、查数据、看日志，把事情查实，再带着出处回复你；要改数据时先给你看预览，你回「确认」它才动手。

整个中间层只有约 **500 行 JavaScript、两个依赖**。它不重写 Agent，只负责把「飞书的消息」和「Claude Code 的会话」可靠地接起来。真正干活的是 Claude Code 本身，以及你给它配的 MCP 和 Skill。

> English summary: a ~500-line Node.js middleware that turns Claude Code into a teammate in Feishu/Lark group chats. It maps chat threads to Claude Code sessions, serializes messages per thread, runs threads concurrently, survives crashes without losing messages, keeps human-readable long-term memory, and requires explicit confirmation before any write. Capabilities are configured, not coded: add an MCP server or a skill to the config and the employee can use it.

---

## 1. 它能做什么

| 场景 | 它怎么做 |
|---|---|
| 业务答疑：「这个规则在哪配的？」 | 先翻知识库和代码，找到配置项，再去读实际值，回复里附文档链接、代码行号、记录编号 |
| 问题排查：「这单为什么没生效？」 | 按「把问题说清 → 找逻辑 → 查真实值 → 查日志 → 查变更」五步查到根因，按「现象 → 根因 → 证据 → 影响 → 解决」给结论；没坐实的明确标「疑似」 |
| 交办改数据：「帮我把这条配置改一下」 | 先列「改前 → 改后」等你回复「确认」，执行后立刻读回核对 |
| 接着聊 | 30 分钟内同一个人再 @ 它就接上文；隔久了回复它那条消息也能接上 |

**作者在实际工作群里的试用数据（头三天）**：真实问答 95 次，全部正常回复，回复时间中位数约 13 秒；跨文档、代码、生产日志的排查类问题，一般几分钟内给出带代码行号和日志证据的根因分析。

## 2. 设计亮点

### 2.1 分层解耦，每层都留了扩展口

```mermaid
flowchart LR
  A[飞书<br/>群聊 / 私聊] -->|长连接或中转目录| G[接入层 gateway<br/>解析·去重·只理 @ 我的]
  G --> D[调度层 dispatcher<br/>话题→会话·同话题串行·全局限并发]
  D --> E[执行层 executor<br/>Agent SDK 跑 Claude Code]
  E --> M[(MCP / Skill<br/>文档·数据·日志·代码)]
  E --> V[交付层 deliver<br/>卡片回复并 @ 提问人]
  V --> A
  D -.-> S[(store<br/>会话映射)]
  D -.-> L[(logs<br/>问答流水·耗时·费用)]
  E -.-> R[(memory<br/>经验库·群档案·人档案)]
```

| 层 | 文件 | 现在 | 以后想换，只动这一层 |
|---|---|---|---|
| 接入 | `src/gateway.mjs` | 飞书长连接，或从中转目录收消息 | 企业微信、钉钉、Slack |
| 调度 | `src/dispatcher.mjs` | 话题映射、串行与并发 | 优先级队列、配额 |
| 执行 | `src/executor.mjs` | Agent SDK 直接跑 | 长任务放独立会话、tmux、远端机器 |
| 交付 | `src/deliver.mjs` | 一张卡片，失败退回纯文本 | 进度卡原地更新、文件、图表 |
| 存储 | `src/store.mjs` | JSON 文件，原子写 | 数据库 |

执行层对外只有一个 `run({ prompt, sessionId, onEvent })`，事件流 `onEvent` 已经接好，现在用来记录调了哪些工具，下一步直接拿它做进度卡。

### 2.2 群聊话题怎么对应 Claude 会话

群聊不是一问一答。同一个人会连发几条，不同的人会同时问，有人隔半天回来接着问。调度层按三条规则决定「这条消息接哪段对话」：

1. **私聊**：整个私聊算一段，发「新对话」重来。
2. **回复了某条消息**：接那一串（飞书的 `root_id`）。
3. **直接 @**：同一个人在同一个群里 30 分钟内说过话，就接他最近那段；否则新开一段。

在这之上：**同一话题的消息串行处理**，追问一定接在上一轮后面；**不同话题并行**，由信号量限住全局并发，不会因为一个人问了个大问题，就把整个群卡住。

### 2.3 消息一条都不丢

收到的消息先挪进 `processing/`，**回复真正发出去以后才删**。进程中途崩了、被杀了、机器重启了，启动时会把 `processing/` 里剩下的重新处理一遍。配合 systemd 的 `Restart=always`，被杀后几秒内自动拉起。

取舍是**宁重勿丢**：只有崩在「已回复、未删除」之间的那一条会重复回复一次。

### 2.4 能力是配出来的，不是写出来的

数字员工能做什么，完全由配置决定：

- `config.json` 的 `mcpServers`：从你本机 `~/.claude.json` 按名字挑出要给它用的 MCP；
- `skills`：要给它的 Skill；
- `extraDirs`：允许它读的代码仓和资料目录；
- `employee/CLAUDE.md`：人设、负责范围、常用入口、排查方法、做事规矩。

给它加一个新能力，**改配置、改守则，一行代码都不用动**。

### 2.5 和主人的环境隔离

数字员工跑在自己的工作目录 `employee/` 里，`settingSources: ['project']` 只读它自己的守则，**不读主人的全局规则和记忆**；`strictMcpConfig` 只给它配置里点名的 MCP。主人终端里的 Claude Code 怎么折腾，都不会影响它。

### 2.6 看得见、改得动的长期记忆

记忆全是普通 Markdown 文件，主人随时翻看、随时改：

| 记忆 | 放哪 | 怎么用上 |
|---|---|---|
| 经验库：某类问题怎么查最快、踩过的坑 | `employee/memory/experience/` | 索引 `INDEX.md` 每次对话都带上，用到哪条再读全文 |
| 群档案：这个群属于哪块业务、常聊什么 | `employee/memory/groups/` | 新对话开头自动注入 |
| 人档案：对方的角色、回答偏好 | `employee/memory/people/` | 新对话开头自动注入 |

守则里定了规矩：只记验证过的经验；会变的业务数据不记，每次现查；不记隐私和对人的评价。

### 2.7 写操作两步确认，排查全程只读

动数据之前，它必须先列出「改什么、改前 → 改后」，等提问人回复「确认」才执行，执行完立刻读回核对，汇报读回的实际值。排查过程全程只读。要改代码的问题，它整理好根因和建议改法 @ 主人，自己不改代码。

### 2.8 每一次问答都有账

每次问答都追加一行到 `data/logs/日期.jsonl`：问题、答案、调了哪些工具、几轮、多少秒、多少钱。哪类问题贵、哪类问题慢、它在哪里绕了路，一目了然，也是调守则的依据。闲置超过 7 天的对话由 `janitor` 每 6 小时清一次，问答流水长期保留。

## 3. 快速开始

需要 Node.js 20+、已登录的 Claude Code，以及一个飞书企业自建应用。

### 3.1 建飞书机器人

1. 在飞书开放平台建一个企业自建应用，添加「机器人」能力。
2. 开权限：
   - `im:message`、`im:message:send_as_bot`
   - `im:message.group_at_msg:readonly`（收群里 @ 它的消息）
   - `im:message.p2p_msg:readonly`（收私聊）
   - `im:message.reactions:write_only`（收到消息先贴一个「处理中」表情）
   - `contact:user.base:readonly`（读提问人姓名，可选）
3. 事件与回调 → 订阅方式选「使用长连接接收事件」→ 添加事件 `im.message.receive_v1`。
4. 发布版本，等管理员审批通过。

### 3.2 装好跑起来

```bash
git clone https://github.com/lj1166/feishu-digital-employee.git && cd feishu-digital-employee
npm install
cp config.example.json config.json   # 填 owner、app_id、app_secret、mcpServers、skills、extraDirs
# 编辑 employee/CLAUDE.md，把【】占位换成你自己的业务
npm start
```

把机器人拉进群，@ 它问一句试试。

### 3.3 不经过飞书，本地调试

```bash
npm run ask -- "问题"                 # 30 分钟内接着上一段，否则新开
npm run ask -- --key t1 "追问"        # 接着话题 t1
```

### 3.4 常驻运行

`deploy/digital-employee.service` 是 systemd 用户服务样例：开机自启，任何原因退出都在 5 秒后拉起。

```bash
cp deploy/digital-employee.service ~/.config/systemd/user/   # 改里面的路径
systemctl --user daemon-reload && systemctl --user enable --now digital-employee
```

## 4. 配置说明

| 键 | 默认 | 说明 |
|---|---|---|
| `owner.name` / `owner.open_id` | — | 主人。主人发的消息会标「你的主人」；拿不准的事它会 @ 主人 |
| `feishu.source` | `ws` | `ws`：自己连长连接；`relay`：从中转目录收消息（见第 5 节） |
| `feishu.app_id` / `app_secret` | — | 飞书应用凭证，只放在 `config.json`（已在 `.gitignore`） |
| `maxConcurrent` | 3 | 全局最多同时处理几个话题 |
| `continueWindowMin` | 30 | 同一个人多少分钟内再 @ 算接着聊 |
| `sessionTtlDays` | 7 | 对话闲置多少天后清掉 |
| `turnTimeoutMin` | 20 | 单轮处理超时 |
| `model` / `claudePath` | 空 | 指定模型、Claude Code 可执行文件路径，空就用默认 |
| `mcpFrom` / `mcpServers` | `~/.claude.json` / `[]` | 从哪读 MCP 配置、挑哪几个给它 |
| `skills` | `[]` | 给它的 Skill 名 |
| `extraDirs` | `[]` | 允许它读的额外目录 |

可选环境变量 `CARD_MD_MODULE`：指向一个导出 `mdElems(md, mdEl)` 的模块，用于把 markdown 表格转成飞书卡片的表格组件；不配就整段 markdown 发出。

## 5. relay 模式：和已有的飞书机器人共存

飞书的同一个应用开两条长连接，消息会被随机分给其中一条。如果你的机器人长连接已经被别的程序占着（比如一个把飞书消息转进 Claude Code 终端会话的工具），可以让那个程序把「@机器人」的原始事件（`im.message.receive_v1` 的 `event` 对象）写成 `时间戳-message_id.json` 放进 `feishu.inboxDir`，数字员工从目录取件、用同一个应用的身份回复。

作者本机就是这样，和同事开发的飞书 ↔ Claude Code 中转工具「CC传声筒」共用一个机器人：CC传声筒管终端会话群，数字员工管其他群里的 @。CC传声筒不属于本仓库，也没有随本仓库开源。

## 6. 安全须知

- 执行层以 `bypassPermissions` 运行，它能用到的一切都由 `mcpServers`、`skills`、`extraDirs` 决定。**只给它你愿意让群里任何人间接使用的能力**，建议用单独的系统账号跑。
- 写操作的两步确认是守则层面的约束，不是代码层面的硬拦截。高风险的写能力，建议干脆不配给它。
- `config.json`、`data/`（会话、问答流水、消息文件）、`employee/memory/groups|people/` 都已在 `.gitignore` 里，不要提交。

## 7. 目录

```
src/gateway.mjs     接入层：飞书长连接或中转目录收消息、解析、去重、回复、加表情
src/dispatcher.mjs  调度层：话题→会话、同话题串行、全局限并发、记流水
src/executor.mjs    执行层：Agent SDK 跑 Claude Code（工作目录 employee/）
src/deliver.mjs     交付层：直接回复（引用原消息）并 @ 提问人，卡片失败退回纯文本
src/store.mjs       会话存储（data/sessions.json，原子写）
src/memory.mjs      长期记忆：新对话自动带上群档案、人档案
src/janitor.mjs     定时清理闲置对话和过期会话记录
src/ask-cli.mjs     本地调试，不经过飞书
employee/CLAUDE.md  守则模板：人设、负责范围、能力、排查方法、做事规矩、记忆、回复写法
employee/memory/    长期记忆（经验库索引 INDEX.md 每次带上）
deploy/             systemd 服务样例
```

## 8. 路线图

- 进度卡：长排查中途在原卡片上更新「正在查什么」，不让提问人干等。
- 调度器自带 MCP：`spawn_task`（长任务转后台）、`ask_user`（中途向提问人要信息）、`report_progress`。
- 存储换数据库，支持多实例。

## License

MIT
