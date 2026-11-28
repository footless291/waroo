/**
 * Scheduled wake-ups, for payment reminders. A phone says "wake me at these
 * times"; at each one this sends it an empty push, and the phone works out
 * what's due and writes the notification itself. Stored here: the push
 * address and the times. Nothing about what's due, or to whom.
 */
import { DurableObject } from 'cloudflare:workers'
import { isPushEndpoint, sendPush, type PushEnv } from './push.ts'

const MAX_TIMES = 20
const MAX_AHEAD = 400 * 24 * 60 * 60 * 1000

export class Wakes extends DurableObject<PushEnv> {
  override async fetch(request: Request): Promise<Response> {
    let body: { endpoint?: unknown; times?: unknown }
    try {
      body = await request.json()
    } catch {
      return Response.json({ error: 'Not JSON' }, { status: 400 })
    }
    const { endpoint, times } = body
    if (typeof endpoint !== 'string' || !isPushEndpoint(endpoint, this.env)) return Response.json({ error: 'Not a push service' }, { status: 400 })
    if (!Array.isArray(times) || times.length > MAX_TIMES) return Response.json({ error: 'Bad times' }, { status: 400 })
    const now = Date.now()
    const clean = [...new Set(times.filter((t): t is number => Number.isSafeInteger(t) && t > now && t < now + MAX_AHEAD))].sort((a, b) => a - b)
    await this.ctx.storage.put({ endpoint, times: clean })
    if (clean.length) await this.ctx.storage.setAlarm(clean[0]!)
    else await this.ctx.storage.deleteAll()
    return Response.json({ ok: true, scheduled: clean.length })
  }

  override async alarm(): Promise<void> {
    const endpoint = await this.ctx.storage.get<string>('endpoint')
    const times = ((await this.ctx.storage.get<number[]>('times')) ?? []).filter((t) => t > Date.now() + 1000)
    if (endpoint) {
      const result = await sendPush(endpoint, this.env)
      if (result === 'gone') return void (await this.ctx.storage.deleteAll())
    }
    await this.ctx.storage.put('times', times)
    if (times.length) await this.ctx.storage.setAlarm(times[0]!)
  }
}
