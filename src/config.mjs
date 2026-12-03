// 读配置：config.json 覆盖 config.example.json 的默认值。
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA_DIR = join(ROOT, 'data')
export const EMPLOYEE_DIR = join(ROOT, 'employee')

export const expand = p => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
const readJson = f => JSON.parse(readFileSync(f, 'utf8'))

const defaults = readJson(join(ROOT, 'config.example.json'))
const local = existsSync(join(ROOT, 'config.json')) ? readJson(join(ROOT, 'config.json')) : {}
export const config = { ...defaults, ...local, feishu: { ...defaults.feishu, ...(local.feishu || {}) } }

/**
 * 飞书接入两种方式：
 * - ws（默认）：数字员工自己有一个飞书机器人，自己连长连接收事件。
 * - relay：机器人的长连接已被别的程序占着（同一个应用开两条长连接，飞书会把消息随机分给其中一条），
 *   由那个程序把「@机器人」的原始事件写成 JSON 文件放进 inboxDir，这边取文件处理；回复用同一个应用的身份调接口发。
 *   app_id / app_secret 可直接写在 config.json，也可用 relayConfig 指向那个程序的配置文件去读。
 */
export function feishuSettings() {
  const f = config.feishu
  const inboxDir = resolve(ROOT, expand(f.inboxDir || 'data/inbox'))
  if (f.source === 'relay') {
    const rc = f.relayConfig ? readJson(expand(f.relayConfig)) : f
    return { source: 'relay', app_id: rc.app_id, app_secret: rc.app_secret, inboxDir }
  }
  return { source: 'ws', app_id: f.app_id, app_secret: f.app_secret, inboxDir }
}

export const feishuReady = () => {
  const { app_id, app_secret } = feishuSettings()
  return !!(app_id && app_secret && !/【/.test(app_id + app_secret))
}

/** 从 ~/.claude.json 按名字挑出要给数字员工用的 MCP 配置 */
export function loadMcpServers() {
  const all = readJson(expand(config.mcpFrom)).mcpServers || {}
  const out = {}
  for (const name of config.mcpServers) {
    if (all[name]) out[name] = all[name]
    else console.warn(`[config] MCP「${name}」在 ${config.mcpFrom} 里没找到，跳过`)
  }
  return out
}
