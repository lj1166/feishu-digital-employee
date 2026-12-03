// 调度层：话题 → 会话、同一话题按顺序处理、全局限并发、交付、记流水。
import { config } from './config.mjs'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { profileBlock } from './memory.mjs'

const RESET_WORDS = ['/new', '新对话', '重新开始']
const bjTime = (d = new Date()) => new Date(d.getTime() + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16)

/** 简单信号量：最多 n 个同时跑，其余排队 */
function semaphore(n) {
  let active = 0; const waiters = []
  const release = () => { active--; waiters.shift()?.() }
  return {
    get waiting() { return waiters.length },
    async acquire() { if (active >= n) await new Promise(r => waiters.push(r)); active++; return release },
  }
}

export function buildPrompt(msg, owner = config.owner || {}) {
  const lines = [
    '【飞书消息】',
    msg.senderId === owner.open_id
      ? `提问人：${owner.name}（你的主人，open_id：${msg.senderId}）`
      : `提问人：${msg.senderName || '（未知姓名）'}（open_id：${msg.senderId}）`,
    `主人：${owner.name}（回复里要 @ 主人就写 <at id=${owner.open_id}></at>）`,
    `场景：${msg.isGroup ? `群聊（群号 ${msg.chatId}）` : '私聊'}`,
    `时间：${bjTime()}（北京时间）`,
  ]
  if (msg.quoted) lines.push(`引用的消息：${msg.quoted}`)
  if (msg.inThread) lines.push('位置：提问人在话题里说话')
  lines.push('', msg.text)
  return lines.join('\n')
}

/**
 * @param {{ store, run, deliver: (msg, text) => Promise<void>, maxConcurrent: number, logDir: string }} deps
 */
export function createDispatcher({ store, run, deliver, maxConcurrent, logDir, continueWindowMin = 30 }) {
  const lastKey = msg => `last:${msg.chatId}:${msg.senderId}`
  /**
   * 这条消息接哪段对话：
   * 1. 私聊：整个私聊一段（发「新对话」重来）
   * 2. 回复了某条消息：接那一串（root_id）
   * 3. 直接 @：同一个人在同一个群里 continueWindowMin 分钟内说过话，接着他最近那段；否则新开一段
   */
  function resolveKey(msg) {
    if (!msg.isGroup || msg.rootId) return msg.key
    const last = store.get(lastKey(msg))
    if (last && Date.now() - Date.parse(last.updatedAt) < continueWindowMin * 60_000) return last.key
    return msg.key
  }

  const sem = semaphore(maxConcurrent)
  const chains = new Map() // 话题键 → 正在排队的最后一个任务
  mkdirSync(logDir, { recursive: true })
  const record = row => appendFileSync(join(logDir, `${bjTime().slice(0, 10)}.jsonl`), JSON.stringify(row) + '\n')

  async function handle(msg) {
    if (RESET_WORDS.includes(msg.text.trim())) {
      store.delete(msg.key); store.delete(lastKey(msg))
      return deliver(msg, '好的，这个对话从头开始，之前聊的我不再带着。')
    }
    const release = await sem.acquire()
    const started = Date.now(), tools = []
    try {
      const sessionId = store.get(msg.key)?.sessionId
      const res = await run({
        prompt: buildPrompt(msg) + (sessionId ? '' : profileBlock(msg)), // 新对话才带档案，接着聊的已在上下文里
        sessionId,
        onEvent: m => { // 事件流：第一版只记用了哪些工具，第二版拿它做进度卡
          if (m.type === 'assistant') for (const c of m.message?.content || []) if (c.type === 'tool_use') tools.push(c.name)
        },
      })
      if (res.sessionId) store.set(msg.key, { sessionId: res.sessionId, chatId: msg.chatId })
      const place = await deliver(msg, res.text)
      record({ ts: bjTime(), key: msg.key, place, sender: msg.senderName || msg.senderId, question: msg.text, answer: res.text.slice(0, 2000), ok: !res.isError, turns: res.turns, costUsd: res.costUsd, ms: Date.now() - started, tools })
    } catch (e) {
      console.error('[dispatcher]', msg.key, e)
      record({ ts: bjTime(), key: msg.key, sender: msg.senderName || msg.senderId, question: msg.text, error: e.message, ms: Date.now() - started, tools })
      await deliver(msg, `处理时出错了：${e.message}\n可以稍后再 @ 我试一次。`).catch(() => {})
    } finally {
      release()
    }
  }

  return {
    get waiting() { return sem.waiting },
    /** 同一话题的消息串行处理（追问要接在上一轮后面），不同话题并行 */
    dispatch(msg) {
      msg = { ...msg, key: resolveKey(msg) }
      if (msg.isGroup) store.set(lastKey(msg), { key: msg.key }) // 派单时就记，连发两条也落到同一段
      const prev = chains.get(msg.key) || Promise.resolve()
      const next = prev.then(() => handle(msg))
      chains.set(msg.key, next)
      next.finally(() => { if (chains.get(msg.key) === next) chains.delete(msg.key) })
      return next
    },
  }
}
