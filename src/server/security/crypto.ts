import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Field-level encryption (AES-256-GCM). Ciphertext format: "v1:<base64(iv[12] | tag[16] | ct)>".
 * The version prefix allows key rotation: add v2 with a new key and re-encrypt lazily.
 * In production the key should come from a KMS; see docs/DEPLOYMENT.md.
 */
export class FieldCrypto {
  private key: Buffer;
  private hmacKey: Buffer;
  constructor(base64Key: string, hmacKey: string) {
    this.key = Buffer.from(base64Key, 'base64');
    if (this.key.length !== 32) throw new Error('encryption key must be 32 bytes');
    this.hmacKey = Buffer.from(hmacKey, 'utf8');
  }
  encrypt(plain: string | null | undefined): string | null {
    if (plain === null || plain === undefined) return null;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  decrypt(enc: string | null | undefined): string | null {
    if (!enc) return null;
    if (!enc.startsWith('v1:')) throw new Error('unknown ciphertext version');
    const raw = Buffer.from(enc.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }
  encryptJson(v: unknown) {
    return this.encrypt(JSON.stringify(v));
  }
  decryptJson<T = unknown>(enc: string | null | undefined): T | null {
    const s = this.decrypt(enc);
    return s === null ? null : (JSON.parse(s) as T);
  }
  /** Deterministic keyed hash for equality lookups (email/phone/name) without storing plaintext. */
  lookupHash(value: string | null | undefined, kind: 'email' | 'phone' | 'name'): string | null {
    if (!value) return null;
    let norm = value.trim().toLowerCase();
    if (kind === 'phone') norm = norm.replace(/[^\d]/g, '').slice(-10);
    if (kind === 'name') norm = norm.replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ');
    if (!norm) return null;
    return createHmac('sha256', this.hmacKey).update(`${kind}:${norm}`).digest('hex');
  }
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 24) => randomBytes(bytes).toString('base64url');
export function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Deterministic JSON for hashing (sorted keys). */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
}
