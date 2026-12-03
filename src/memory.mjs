// 长期记忆：群档案、人档案。新开对话时把档案带进提问，让它一开始就知道「这是哪个群、对方是谁」。
// 经验库索引由 employee/CLAUDE.md 用 @memory/INDEX.md 引入，每次都在上下文里。
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { EMPLOYEE_DIR } from './config.mjs'

export const MEMORY_DIR = join(EMPLOYEE_DIR, 'memory')
for (const d of ['experience', 'groups', 'people']) mkdirSync(join(MEMORY_DIR, d), { recursive: true })

const safe = id => String(id || '').replace(/[^\w-]/g, '_')
export const groupFile = chatId => `memory/groups/${safe(chatId)}.md`
export const personFile = openId => `memory/people/${safe(openId)}.md`
const read = rel => { const p = join(EMPLOYEE_DIR, rel); return existsSync(p) ? readFileSync(p, 'utf8').trim().slice(0, 3000) : '' }

/** 新对话开头附带的档案块；没有档案也写明文件位置，方便它新建 */
export function profileBlock(msg) {
  const lines = ['', '【档案】（新对话自动带上；了解到新情况时按守则第 4 节更新）']
  if (msg.isGroup) {
    const g = read(groupFile(msg.chatId))
    lines.push(`群档案 ${groupFile(msg.chatId)}：${g ? '\n' + g : '（还没有）'}`)
  }
  const p = read(personFile(msg.senderId))
  lines.push(`提问人档案 ${personFile(msg.senderId)}：${p ? '\n' + p : '（还没有）'}`)
  return lines.join('\n')
}
