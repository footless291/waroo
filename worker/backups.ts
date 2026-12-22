/**
 * Locked backups of people's private books (the Money tab).
 *
 * A box is named by a hash of the owner's recovery code and opened with a
 * token that's another hash of it, so there's no account and nothing says
 * whose it is. What's inside was locked on the phone; nothing here can read
 * it. The first write sets the token, and only its hash is kept.
 *
 * Unlike a group's room, a box belongs to one person, so they can delete it.
 */
import { DurableObject } from 'cloudflare:workers'
import { readCapped } from './invites.ts'

const ITEM_ID = /^[A-Za-z0-9_-]{8,64}$/
const ITEM_DATA = /^[A-Za-z0-9_-]+$/
const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/
const MAX_ITEM = 64 * 1024
const MAX_ITEMS = 20
const MAX_BOX = 25 * 1024 * 1024
const PAGE_BYTES = 1024 * 1024

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class BackupBox extends DurableObject {
  override async fetch(request: Request): Promise<Response> {
    const token = TOKEN.exec(request.headers.get('Authorization') ?? '')?.[1]
    if (!token) return json({ error: 'No token' }, 401)
    const hash = await sha256(token)
    if (request.method === 'POST') return this.add(request, hash)

    // Asking about a box that isn't there must not create one.
    const owner = await this.ctx.storage.get<string>('owner')
    if (!owner) return json({ error: 'No backup' }, 404)
    if (owner !== hash) return json({ error: 'Not yours' }, 403)

    if (request.method === 'GET') {
      const since = Number(new URL(request.url).searchParams.get('since') ?? 0)
      return this.page(Number.isSafeInteger(since) && since >= 0 ? since : 0, await this.ctx.storage.get<string>('born'))
    }
    if (request.method === 'DELETE') {
      await this.ctx.storage.deleteAll()
      return json({ ok: true })
    }
    return json({ error: 'Method not allowed' }, 405)
  }

  private async add(request: Request, hash: string): Promise<Response> {
    let items: { id: string; data: string }[]
    try {
      const text = await readCapped(request, MAX_ITEMS * (MAX_ITEM + 200))
      if (text === null) return json({ error: 'Too large' }, 413)
      items = (JSON.parse(text) as { items: typeof items }).items
    } catch {
      return json({ error: 'Not JSON' }, 400)
    }
    const good =
      Array.isArray(items) && items.length > 0 && items.length <= MAX_ITEMS &&
      items.every(
        (i) => typeof i?.id === 'string' && ITEM_ID.test(i.id) &&
          typeof i.data === 'string' && i.data.length <= MAX_ITEM && ITEM_DATA.test(i.data),
      )
    if (!good) return json({ error: 'Bad items' }, 400)

    const owner = await this.ctx.storage.get<string>('owner')
    if (owner && owner !== hash) return json({ error: 'Not yours' }, 403)
    const incoming = items.reduce((n, i) => n + i.data.length + i.id.length, 0)
    if (this.ctx.storage.sql.databaseSize + incoming > MAX_BOX) return json({ error: 'Backup is full' }, 507)

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS items (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, data TEXT NOT NULL)',
      )
      for (const i of items) {
        this.ctx.storage.sql.exec('INSERT INTO items (id, data) VALUES (?, ?) ON CONFLICT(id) DO NOTHING', i.id, i.data)
      }
    })
    let born = await this.ctx.storage.get<string>('born')
    if (!owner || !born) {
      born = crypto.randomUUID()
      await this.ctx.storage.put({ owner: hash, born })
    }
    return json({ last: this.last(), born }, owner ? 200 : 201)
  }

  private last(): number {
    return this.ctx.storage.sql.exec<{ n: number | null }>('SELECT MAX(seq) AS n FROM items').one().n ?? 0
  }

  private page(since: number, born: string | undefined): Response {
    const items: { seq: number; data: string }[] = []
    let bytes = 0
    for (const row of this.ctx.storage.sql.exec<{ seq: number; data: string }>(
      'SELECT seq, data FROM items WHERE seq > ? ORDER BY seq', since,
    )) {
      bytes += row.data.length
      if (items.length > 0 && bytes > PAGE_BYTES) break
      items.push({ seq: row.seq, data: row.data })
    }
    const last = this.last()
    const upTo = items.at(-1)?.seq ?? Math.min(since, last)
    return json({ items, upTo, last, born, done: upTo >= last })
  }
}
