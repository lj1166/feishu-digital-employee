// 会话存储：话题键 → Claude 会话 ID。第一版用 JSON 文件，以后换数据库只改这里。
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export function createStore(file) {
  mkdirSync(dirname(file), { recursive: true })
  let data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const save = () => { writeFileSync(file + '.tmp', JSON.stringify(data, null, 1)); renameSync(file + '.tmp', file) }
  return {
    get: key => data[key],
    set(key, value) { data[key] = { ...data[key], ...value, updatedAt: new Date().toISOString() }; save() },
    delete(key) { delete data[key]; save() },
    entries: () => Object.entries(data),
    deleteMany(keys) { for (const k of keys) delete data[k]; if (keys.length) save() },
  }
}
