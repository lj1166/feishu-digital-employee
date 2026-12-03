// 交付：把结果发回飞书。一律直接回复并 @ 提问人。
// 以后要发进度卡、文件、图表，从这里扩展。
import { toElements } from './gateway.mjs'

const MAX = 15000          // 卡片有大小上限，超长截断
export const THREAD_MARK = '【话题】' // 旧约定，Claude 万一写了就去掉

/**
 * 一律直接回复（引用原消息），不开话题：话题多了群里反而乱。
 * 提问人本来就在话题里问的，飞书会把回复留在那个话题里。
 */
export function placeOf(msg, text) {
  const t = text.trimStart()
  const body = t.startsWith(THREAD_MARK) ? t.slice(THREAD_MARK.length).trimStart() : text
  return { inThread: false, text: body, why: msg.isGroup ? (msg.inThread ? '话题内' : '直接回复') : '私聊' }
}

export function createDeliver(gateway) {
  return async function deliver(msg, text) {
    const place = placeOf(msg, text)
    const body = place.text.length > MAX ? place.text.slice(0, MAX) + '\n\n…（内容太长，后面截掉了，可以让我分段发或写成飞书文档）' : place.text
    const at = msg.isGroup ? `<at id=${msg.senderId}></at> ` : ''
    const card = { schema: '2.0', body: { elements: toElements(at + body) } }
    try {
      await gateway.reply(msg.messageId, { msgType: 'interactive', content: card, inThread: place.inThread })
    } catch (e) {
      // 卡片格式出问题时退回纯文本，保证用户一定收到答复
      console.warn('[deliver] 卡片发送失败，改发文本', e.message)
      const atText = msg.isGroup ? `<at user_id="${msg.senderId}"></at> ` : ''
      await gateway.reply(msg.messageId, { msgType: 'text', content: { text: atText + body }, inThread: place.inThread })
    }
    return place.why
  }
}
