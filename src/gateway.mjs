// 接入层：飞书长连接收消息、解析、去重；提供回复、加表情、读消息的方法。
import * as Lark from '@larksuiteoapi/node-sdk'
import { homedir } from 'node:os'
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, watch } from 'node:fs'
import { join } from 'node:path'

/**
 * relay 方式：中转把消息事件写成「时间-message_id.json」放进目录。
 * 取到先挪进 processing/，回复发出去以后才删；服务中途崩了，重启时把 processing/ 里剩下的重新处理一遍，消息不丢。
 * （崩在「已回复、未删除」之间的那一条会重复回复一次，宁重勿丢。）
 */
export function watchInbox(dir, handle) {
  const doing = join(dir, 'processing')
  mkdirSync(doing, { recursive: true, mode: 0o700 })
  const take = (p, f) => {
    let ev = null
    try { ev = JSON.parse(readFileSync(p, 'utf8')) } catch (e) { console.warn('[gateway] 读不了', f, e.message) }
    const done = () => { try { unlinkSync(p) } catch {} }
    if (!ev) return done()
    Promise.resolve(handle(ev)).catch(e => console.error('[gateway] 处理失败', f, e)).finally(done)
  }
  const jsonFiles = d => readdirSync(d).filter(n => n.endsWith('.json') && !n.startsWith('.')).sort()
  // 上次没处理完的
  const left = jsonFiles(doing)
  if (left.length) console.log(`[gateway] 上次有 ${left.length} 条没处理完，重新处理`)
  for (const f of left) take(join(doing, f), f)
  let busy = false
  const scan = () => {
    if (busy) return; busy = true
    try {
      for (const f of jsonFiles(dir)) {
        const p = join(doing, f)
        try { renameSync(join(dir, f), p) } catch { continue } // 挪不动＝别的扫描已经拿走
        take(p, f)
      }
    } finally { busy = false }
  }
  scan()
  try { watch(dir, scan) } catch {}
  setInterval(scan, 2000) // watch 偶尔漏事件，定时兜一次
  console.log('[gateway] 从中转转发目录收消息：', dir)
}

export function createGateway({ app_id, app_secret, source = 'ws', inboxDir = '' }) {
  const base = { appId: app_id, appSecret: app_secret, domain: Lark.Domain.Feishu }
  const client = new Lark.Client(base)
  let botOpenId = ''
  const seen = new Set(), names = new Map()

  async function senderName(openId) {
    if (names.has(openId)) return names.get(openId)
    let name = ''
    try { name = (await client.contact.user.get({ path: { user_id: openId }, params: { user_id_type: 'open_id' } })).data?.user?.name || '' } catch {}
    names.set(openId, name)
    return name
  }

  async function messageText(messageId) {
    try {
      const item = (await client.im.message.get({ path: { message_id: messageId } })).data?.items?.[0]
      return item ? parseContent(item.msg_type, item.body?.content, item.mentions) : ''
    } catch { return '' }
  }

  /** 把飞书原始事件转成调度层要的消息；不该处理的返回 null */
  async function toMessage(ev) {
    const m = ev.message, senderId = ev.sender?.sender_id?.open_id
    if (!m || ev.sender?.sender_type !== 'user' || seen.has(m.message_id)) return null
    seen.add(m.message_id); if (seen.size > 5000) seen.delete(seen.values().next().value)
    const isGroup = m.chat_type !== 'p2p'
    const mentions = m.mentions || []
    if (isGroup && !mentions.some(x => (botOpenId ? x.id?.open_id === botOpenId : true))) return null // 群里只理 @ 我的
    const text = parseContent(m.message_type, m.content, mentions, botOpenId)
    if (!text.trim()) return null
    const root = m.root_id || m.message_id
    return {
      key: isGroup ? `${m.chat_id}:${root}` : (m.root_id ? `${m.chat_id}:${m.root_id}` : m.chat_id),
      chatId: m.chat_id,
      messageId: m.message_id,
      isGroup,
      inThread: !!m.thread_id, // 提问人本身就在话题里说话
      rootId: m.root_id || '', // 有值＝回复了某条消息，接那一串对话
      senderId,
      senderName: await senderName(senderId),
      text,
      quoted: m.parent_id ? (await messageText(m.parent_id)).slice(0, 1000) : '',
    }
  }

  return {
    client,
    /** 连上飞书，收到消息交给 onMessage（不等它处理完，飞书要求尽快应答） */
    async start(onMessage) {
      try { botOpenId = (await client.request({ method: 'GET', url: '/open-apis/bot/v3/info' })).bot?.open_id || '' } catch (e) { console.warn('[gateway] 读机器人信息失败', e.message) }
      console.log('[gateway] bot open_id =', botOpenId || '（未知，群里凡带 @ 的消息都会处理）')
      const handle = ev => toMessage(ev).then(msg => msg && onMessage(msg)).catch(e => console.error('[gateway] 解析消息失败', e))
      if (source === 'relay') return watchInbox(inboxDir, handle)
      const dispatcher = new Lark.EventDispatcher({}).register({ 'im.message.receive_v1': async ev => { handle(ev) } })
      new Lark.WSClient({ ...base, loggerLevel: Lark.LoggerLevel.warn }).start({ eventDispatcher: dispatcher })
    },
    async react(messageId, emoji = 'OnIt') {
      try { await client.im.messageReaction.create({ path: { message_id: messageId }, data: { reaction_type: { emoji_type: emoji } } }) } catch (e) { console.warn('[gateway] 加表情失败', e.message) }
    },
    async reply(messageId, { msgType, content, inThread }) {
      const r = await client.im.message.reply({ path: { message_id: messageId }, data: { msg_type: msgType, content: JSON.stringify(content), reply_in_thread: inThread } })
      if (r.code) throw new Error(`飞书回复失败 code=${r.code} ${r.msg}`)
      return r
    },
  }
}

/** 文本 / 富文本 → 纯文字；@ 占位符换成 @名字，去掉 @机器人 本身 */
export function parseContent(type, raw, mentions = [], botOpenId = '') {
  let body; try { body = JSON.parse(raw || '{}') } catch { return '' }
  let text = ''
  if (type === 'text') text = body.text || ''
  else if (type === 'post') {
    const post = body.content ? body : (body.zh_cn || body.en_us || Object.values(body)[0] || {})
    const parts = []
    if (post.title) parts.push(post.title)
    for (const para of post.content || []) {
      parts.push(para.map(n => n.tag === 'text' || n.tag === 'md' ? n.text
        : n.tag === 'a' ? `${n.text}(${n.href})`
        : n.tag === 'at' ? (n.user_id || '')
        : n.tag === 'code_block' ? '```\n' + n.text + '\n```'
        : n.tag === 'img' ? '[图片]' : '').join(''))
    }
    text = parts.join('\n')
  } else if (type === 'image') text = '[图片]'
  else if (type === 'file') text = `[文件 ${body.file_name || ''}]`
  else return ''
  for (const x of mentions) {
    const isBot = botOpenId && x.id?.open_id === botOpenId
    text = text.split(x.key).join(isBot ? '' : `@${x.name}`)
  }
  return text.trim()
}

/**
 * 卡片里 markdown 表格转表格组件：可选插件。环境变量 CARD_MD_MODULE 指向一个导出 mdElems(md, mdEl) 的模块
 * （作者本机复用的是 CC传声筒 的 cardmd.mjs，未随本仓库开源）；没配就整段 markdown 发出。
 */
let mdElems = null
const cardMdModule = process.env.CARD_MD_MODULE?.replace(/^~\//, homedir() + '/')
if (cardMdModule) try { ({ mdElems } = await import(cardMdModule)) } catch (e) { console.warn('[gateway] CARD_MD_MODULE 加载失败', e.message) }
const mdEl = content => ({ tag: 'markdown', content })
export const toElements = md => (mdElems ? mdElems(md, mdEl) : [mdEl(md)])
