// 入口：飞书 → 调度 → Claude Code → 飞书
import { join } from 'node:path'
import { config, feishuReady, feishuSettings, DATA_DIR } from './config.mjs'
import { createStore } from './store.mjs'
import { createGateway } from './gateway.mjs'
import { createDeliver } from './deliver.mjs'
import { createDispatcher } from './dispatcher.mjs'
import { run } from './executor.mjs'
import { sweep } from './janitor.mjs'

if (!feishuReady()) {
  console.error('拿不到飞书机器人的 app_id / app_secret：在 config.json 的 feishu 段填写（relay 方式也可用 relayConfig 指向中转程序的配置），见 README')
  process.exit(1)
}

const gateway = createGateway(feishuSettings())
const store = createStore(join(DATA_DIR, 'sessions.json'))
const dispatcher = createDispatcher({
  store,
  run,
  deliver: createDeliver(gateway),
  maxConcurrent: config.maxConcurrent,
  continueWindowMin: config.continueWindowMin,
  logDir: join(DATA_DIR, 'logs'),
})

await gateway.start(msg => {
  console.log(`[in] ${msg.senderName || msg.senderId} @ ${msg.key}: ${msg.text.slice(0, 80)}`)
  gateway.react(msg.messageId) // 先贴「处理中」表情
  return dispatcher.dispatch(msg) // 返回处理完成的 Promise：回复发出后网关才删消息文件
})
// 每 6 小时清一次闲置对话
const clean = () => sweep({ stores: [store], ttlDays: config.sessionTtlDays, windowMin: config.continueWindowMin })
clean(); setInterval(clean, 6 * 3600_000)

console.log(`数字员工已启动：最多同时处理 ${config.maxConcurrent} 个话题`)
