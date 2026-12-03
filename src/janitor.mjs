// 会话清理：闲置超过 sessionTtlDays 天的对话关掉，删掉它的会话记录；过期的「最近指针」一并清掉。
// 问答流水（data/logs）不删，它是长期留存的记录。
import { readdirSync, statSync, rmSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EMPLOYEE_DIR } from './config.mjs'

/** Claude Code 存会话记录的目录：~/.claude/projects/【工作目录里非字母数字换成 -】 */
export const TRANSCRIPT_DIR = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', EMPLOYEE_DIR.replace(/[^A-Za-z0-9]/g, '-'))

export function sweep({ stores, ttlDays, windowMin, log = console.log }) {
  const now = Date.now(), ttl = ttlDays * 86400_000
  const alive = new Set()
  let closed = 0, pointers = 0, files = 0
  for (const store of stores) {
    const drop = []
    for (const [k, v] of store.entries()) {
      const age = now - Date.parse(v.updatedAt || 0)
      if (k.startsWith('last:')) { if (age > windowMin * 60_000) { drop.push(k); pointers++ } continue }
      if (age > ttl) { drop.push(k); closed++ } else if (v.sessionId) alive.add(v.sessionId)
    }
    store.deleteMany(drop)
  }
  // 会话记录：仍在用的留着；其余超过保留期才删（含本地调试留下的）
  if (existsSync(TRANSCRIPT_DIR)) {
    for (const name of readdirSync(TRANSCRIPT_DIR)) {
      const sid = name.replace(/\.jsonl$/, '')
      if (alive.has(sid)) continue
      const p = join(TRANSCRIPT_DIR, name)
      try { if (now - statSync(p).mtimeMs > ttl) { rmSync(p, { recursive: true, force: true }); files++ } } catch {}
    }
  }
  if (closed || pointers || files) log(`[janitor] 关闭闲置对话 ${closed} 段，清过期指针 ${pointers} 个，删会话记录 ${files} 份`)
}
