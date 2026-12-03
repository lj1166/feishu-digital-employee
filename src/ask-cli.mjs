// 本地调试：不经过飞书，直接问数字员工。
//   node src/ask-cli.mjs "问题"                 30 分钟内接着上一段，否则新开
//   node src/ask-cli.mjs --key t1 "追问"        接着话题 t1 问
import { join } from 'node:path'
import { DATA_DIR } from './config.mjs'
import { createStore } from './store.mjs'
import { createDispatcher } from './dispatcher.mjs'
import { run } from './executor.mjs'

const args = process.argv.slice(2)
let key = `cli-${Date.now()}`, rootId = ''
if (args[0] === '--key') { key = rootId = args[1]; args.splice(0, 2) } // 不带 --key 时按 30 分钟窗口接着上一段
const text = args.join(' ')
if (!text) { console.error('用法：node src/ask-cli.mjs [--key 话题名] "问题"'); process.exit(1) }

const dispatcher = createDispatcher({
  store: createStore(join(DATA_DIR, 'cli-sessions.json')),
  run,
  deliver: async (_msg, answer) => console.log(`\n===== 回复（话题 ${key}）=====\n${answer}\n`),
  maxConcurrent: 1,
  logDir: join(DATA_DIR, 'logs'),
})
await dispatcher.dispatch({ key, chatId: 'cli', messageId: 'cli', isGroup: true, rootId, senderId: 'ou_cli', senderName: '本地调试', text })
