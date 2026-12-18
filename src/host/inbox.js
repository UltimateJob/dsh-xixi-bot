// DSH records inbox mutations before an input appears as user/message.
// Reconstruct both queues from the complete logical history. Removing a
// claimed input is distinct from cancelling it. A returned claim may move
// between queues. Keep only identity metadata, never the full message body.
export function inboxEvidence(events) {
  const queues = new Map([['next-turn', []], ['next-step', []]])
  const latest = new Map()
  const recorded = new Map()
  let valid = true
  for (const { type, data, seq, surfaceOp } of events) {
    if (type === 'user/message' && data?.id && (surfaceOp === undefined || surfaceOp === 'append')) {
      recorded.set(data.id, { source: data.source, seq, state: 'recorded' })
    }
    if (!valid || type !== 'agent/inbox/spliced') continue
    const { target, start, removedCount = 0, inserted, outcome } = data ?? {}
    const queue = queues.get(target)
    if (!queue || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(removedCount)
      || removedCount < 0 || start + removedCount > queue.length || !Array.isArray(inserted)
      || inserted.some(message => typeof message?.id !== 'string')
      || (outcome !== undefined && outcome !== 'canceled')) {
      valid = false
      continue
    }
    const ids = inserted.map(message => message.id)
    const removed = queue.splice(start, removedCount, ...ids)
    for (const id of removed) {
      latest.get(id).state = outcome === 'canceled' ? 'canceled' : 'claimed'
    }
    for (const { id, source } of inserted) {
      if (latest.get(id)?.state === 'pending') valid = false
      latest.set(id, { source, seq, state: 'pending' })
    }
  }
  return (id, kind, sender, baseline) => {
    const entry = recorded.get(id) ?? (valid ? latest.get(id) : null)
    if (!entry) return valid ? null : 'unavailable'
    if (entry.source?.kind !== kind || (sender !== undefined && entry.source.senderSessionId !== sender)
      || (baseline !== undefined && (!Number.isInteger(entry.seq) || entry.seq < baseline))) return null
    return entry.state
  }
}
