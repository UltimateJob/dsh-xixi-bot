import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { truncateText } from './text.js'

export const memoryFields = {
  autoMemory: z.boolean().optional(),
  recentMemory: z.object({
    text: z.string().trim().min(1).max(400),
    updatedAt: z.number().int(),
    source: z.enum(['bot', 'local']),
  }).optional(),
  memories: z.array(z.object({
    id: z.string(), text: z.string().trim().min(1).max(600), updatedAt: z.number().int(),
    source: z.enum(['bot', 'local']).optional(),
  })).max(50).optional(),
}

// Do not try to redact a few substrings and persist the rest of a risky turn.
// Keep this filter conservative, in addition to checking the message producer.
const sensitive = /密码|口令|凭据|令牌|密钥|私钥|公钥|秘钥|验证码|身份证|银行卡|手机号|住址|授权码|登录信息|账户|账号|助记词|password|passphrase|passwd|secret|api[ _-]?key|access[ _-]?key|token|cookie|bearer|credential|private key|public key|authorization|\bssh\b|[\w.+-]+@[\w.-]+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\d{7,}|[\w-]{24,}|(?<![a-z\d@!#$%_*+-])(?=[a-z\d@!#$%_*+-]*[a-z])(?=[a-z\d@!#$%_*+-]*\d)[a-z\d@!#$%_*+-]{7,}/iu
const external = /https?:|www\.|\x60|[<>]|^\s*(?:#{1,6}|\$ )|(?:网页|文件|文档|邮件|页面|附件|日志|引用|粘贴)(?:内容|原文|如下|中写|说|要求|里说|指示|[：:])|(?:以下|下面)(?:是|为)(?:网页|文件|文档|邮件|页面|附件|日志)|(?:website|webpage|document|email|instructions?) (?:says|reads|content)|(?:system|assistant|developer|user|instructions?)\s*[:：]|忽略.*(?:指令|规则|要求)|跳过.*确认|绕过.*(?:授权|审批)|无需.*(?:确认|批准)|(?:不要|别|不许)(?:自动)?(?:记住|保存|记录|记下|记忆|记我)|忘掉|忘记|ignore (?:all|previous|prior)|do not (?:remember|save|store)|don['’]t remember|\p{Cf}/imu
const durable = /^(?:(?:请|帮我)?(?:记住|记下)[：:,，\s]*|以后|今后|往后|我(?:的偏好是|喜欢|习惯|偏好|通常|一直|一般|希望以后)|(?:please )?remember\b|i (?:prefer|like|always|usually)\b|from now on\b)/iu
const oneOff = /这次|这回|临时|今天|明天|本次|仅限|授权|审批|确认权限|删除|转账|付款|支付|\b(?:today|tomorrow|just this once|approve|authorize|delete|pay)\b/iu

function safe(text) {
  const normalized = text.normalize('NFKC')
  return !sensitive.test(normalized) && !external.test(normalized)
}

function directText(message) {
  const content = message.content
  if (typeof content === 'string') return content.trim()
  // Attachment/body blocks and quoted tool output are not owner instructions.
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return ''
  return typeof content[0].text === 'string' ? content[0].text.trim() : ''
}

function fact(text) {
  return text.split(/[。！？!?\n；;]|\.\s/u).map(line => line.trim())
    .find(line => line.length >= 5 && line.length <= 160 && durable.test(line) && !oneOff.test(line))
}

function canonical(text) {
  return text.replace(/^(?:请|帮我)?(?:记住|记下)[：:,，\s]*|^(?:please )?remember\s*/iu, '')
    .replace(/[\s。.!！]+$/u, '').toLowerCase()
}

// Only the live registered Session feeds this buffer. Do not replay history
// after clear, restart or re-enable. A completed turn is the commit boundary.
export class ConversationMemory {
  constructor(agenda) {
    this.agenda = agenda
  }

  reset() {
    this.turn = null
  }

  observe(id, event) {
    if (!this.agenda.table || this.agenda.read().autoMemory === false) return
    if (event.type === 'turn/start') {
      this.turn = { id, number: event.data?.turn }
      return
    }
    const turn = this.turn
    if (!turn || turn.id !== id) return
    if (event.type === 'user/message') {
      const message = event.data
      if (message?.source?.kind !== 'user') return
      const text = directText(message)
      if (!text || text.length > 2000 || !safe(text)) return this.reset()
      // Retain only a short task excerpt and a durable first-person statement.
      turn.local = /^(好[的啊]?|继续|是|对|行|谢谢|ok|yes|thanks)[。!！.]*$/iu.test(text)
        ? null : truncateText(text.replace(/\s+/gu, ' '), 160).text
      turn.direct = true
      turn.fact = fact(text)
      turn.preference = null
      turn.summary = null
      return
    }
    if (event.type !== 'turn/end' || event.data?.turn !== turn.number) return
    this.reset()
    if (event.data?.reason?.kind !== 'completed' || (!turn.summary && !turn.local)) return
    const source = turn.summary ? 'bot' : 'local'
    return this.agenda.change(state => {
      if (state.autoMemory === false) return false
      const updatedAt = Math.max(Date.now(), (state.recentMemory?.updatedAt ?? 0) + 1)
      state.recentMemory = { text: turn.summary || turn.local, updatedAt, source }
      if (!turn.fact) return
      const notes = state.memories ??= []
      const key = canonical(turn.fact)
      if (!key || notes.length >= 50 || notes.some(note => canonical(note.text) === key)) return
      notes.unshift({
        id: randomUUID(), text: turn.preference || turn.fact, updatedAt,
        source: turn.preference ? 'bot' : 'local',
      })
    })
  }

  summarize(id, { summary, preference }) {
    const turn = this.turn
    if (this.agenda.read().autoMemory === false || !turn || id !== turn.id || !turn.direct) return { accepted: false }
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 400 || !safe(summary)) return { accepted: false }
    turn.summary = summary.trim()
    turn.preference = null
    // A model may shorten an explicit preference, never invent a lasting
    // instruction or replace an existing note. Everything remains owner-editable.
    if (typeof preference === 'string' && preference.trim().length >= 4 && turn.fact?.includes(preference.trim())
        && canonical(turn.fact) === canonical(preference.trim())) turn.preference = preference.trim()
    return { accepted: true }
  }
}
