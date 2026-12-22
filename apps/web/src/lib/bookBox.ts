/**
 * Locking the private book, for its backup.
 *
 * Everything hangs off a recovery code: 128 random bits made on the phone,
 * written as 28 letters and digits, the last few a check against typos. It's
 * never chosen by a person, so it can't be guessed. From it come three
 * unrelated values: the key that locks the book, the name of the box it's
 * kept in on the server, and the token that opens that box. The server sees
 * the last two, and can't work back from them to the code or the key.
 *
 * Changes travel in batches padded to a few fixed sizes, so their length says
 * little about how much is inside.
 */
import { decryptJson, encryptJson, toB64url } from './crypto.ts'
import { isOp, type BookOp } from './book.ts'

/** Crockford's base 32: no I, L, O or U, so nothing looks like anything else. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const SECRET_BYTES = 16
const CODE_LENGTH = 28
const enc = new TextEncoder()

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))

/** 128 bits of secret, then 12 bits of check. */
async function toCode(secret: Uint8Array<ArrayBuffer>): Promise<string> {
  const check = await sha256(secret)
  let n = 0n
  for (const b of secret) n = (n << 8n) | BigInt(b)
  n = (n << 12n) | BigInt((check[0]! << 4) | (check[1]! >> 4))
  let out = ''
  for (let i = 0; i < CODE_LENGTH; i++) {
    out = ALPHABET[Number(n & 31n)]! + out
    n >>= 5n
  }
  return out.match(/.{4}/g)!.join('-')
}

export function newRecoveryCode(): Promise<string> {
  return toCode(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)))
}

/** Tidies a code as someone typed it. Null if it's not one, or has a typo. */
export async function readRecoveryCode(text: string): Promise<string | null> {
  const clean = text.normalize('NFKC').toUpperCase().replace(/[\s\p{Pd}]/gu, '').replaceAll('O', '0').replace(/[IL]/g, '1')
  if (clean.length !== CODE_LENGTH) return null
  let n = 0n
  for (const c of clean) {
    const v = ALPHABET.indexOf(c)
    if (v < 0) return null
    n = (n << 5n) | BigInt(v)
  }
  n >>= 12n
  const secret = new Uint8Array(SECRET_BYTES)
  for (let i = SECRET_BYTES - 1; i >= 0; i--) {
    secret[i] = Number(n & 255n)
    n >>= 8n
  }
  const code = await toCode(secret)
  return code.replaceAll('-', '') === clean ? code : null
}

export interface BookKeys {
  /** Locks and unlocks the book. Never leaves the phone. */
  key: string
  /** Names its box on the server. */
  box: string
  /** Opens that box. */
  token: string
}

/** `code` must be one that `readRecoveryCode` or `newRecoveryCode` returned. */
export async function keysFor(code: string): Promise<BookKeys> {
  const derive = async (label: string) => toB64url(await sha256(enc.encode(`waroo-book-${label}-v1:${code}`)))
  return { key: await derive('key'), box: await derive('box'), token: await derive('token') }
}

/** Batch sizes, in bytes before locking. The largest stays under the server's 64 KB once locked. */
export const SIZES = [4096, 8192, 16384, 32768]
const LARGEST = SIZES.at(-1)!

interface Batch {
  v: 1
  ops: BookOp[]
  /** Padding. */
  p: string
}

const sizeOf = (ops: BookOp[]) => enc.encode(JSON.stringify({ v: 1, ops, p: '' } satisfies Batch)).length

/** Splits changes into batches that fit, each locked and padded. No changes gives one batch of nothing. */
export async function lockBatches(ops: BookOp[], key: string): Promise<{ data: string; ids: string[] }[]> {
  const groups: BookOp[][] = [[]]
  let size = sizeOf([])
  for (const op of ops) {
    const extra = enc.encode(JSON.stringify(op)).length + 1
    if (size + extra > LARGEST && groups.at(-1)!.length > 0) {
      groups.push([])
      size = sizeOf([])
    }
    groups.at(-1)!.push(op)
    size += extra
  }
  return Promise.all(
    groups.map(async (group) => {
      const bare = sizeOf(group)
      const target = SIZES.find((s) => s >= bare) ?? bare
      const batch: Batch = { v: 1, ops: group, p: '0'.repeat(target - bare) }
      return { data: await encryptJson(key, batch), ids: group.map((o) => o.id) }
    }),
  )
}

/** Opens a batch. Null if it isn't locked with this key; anything odd inside is dropped. */
export async function openBatch(data: string, key: string): Promise<BookOp[] | null> {
  const batch = await decryptJson<Batch>(key, data)
  if (!batch || typeof batch !== 'object' || !Array.isArray(batch.ops)) return null
  return batch.ops.filter(isOp)
}
