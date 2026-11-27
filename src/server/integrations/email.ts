import type { Db } from '../db/client';
import type { FieldCrypto } from '../security/crypto';

export interface EmailMessage { to: string; subject: string; body: string }
export interface EmailProvider {
  name: string;
  send(msg: EmailMessage): Promise<{ providerMessageId: string }>;
}

/** Mock provider: delivers nowhere. Messages are visible in the outbox (Admin → Integrations). */
export class MockEmailProvider implements EmailProvider {
  name = 'mock';
  failNext = 0; // tests: simulate transient failures
  async send(_msg: EmailMessage) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('simulated transient email failure');
    }
    return { providerMessageId: `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
  }
}

/** SMTP adapter stub. Wire a real transport (e.g. nodemailer) here; configuration in docs/CONFIGURATION.md. */
export class SmtpEmailProvider implements EmailProvider {
  name = 'smtp';
  constructor(private url: string, private from: string) {}
  async send(_msg: EmailMessage): Promise<{ providerMessageId: string }> {
    throw new Error('SMTP adapter not implemented in this build. Set EMAIL_PROVIDER=mock or implement SmtpEmailProvider.send.');
  }
}

/**
 * Durable send: write to outbox first (idempotency key unique), then attempt delivery with retries.
 * A repeated call with the same key never sends twice.
 */
export async function sendEmail(
  db: Db, crypto: FieldCrypto, provider: EmailProvider,
  args: { orgId: string; messageId?: string | null; to: string; subject: string; body: string; idempotencyKey: string; maxAttempts?: number },
): Promise<{ outboxId: string; status: 'sent' | 'failed' | 'duplicate' }> {
  const existing = await db.maybeOne(`select id, status from outbox where idempotency_key=$1`, [args.idempotencyKey]);
  if (existing && existing.status === 'sent') return { outboxId: existing.id, status: 'duplicate' };
  const row = existing ?? (await db.one(
    `insert into outbox(org_id, message_id, to_enc, subject, body, provider, idempotency_key) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [args.orgId, args.messageId ?? null, crypto.encrypt(args.to), args.subject, args.body, provider.name, args.idempotencyKey],
  ));
  const max = args.maxAttempts ?? 3;
  let lastError = '';
  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      await provider.send({ to: args.to, subject: args.subject, body: args.body });
      await db.query(`update outbox set status='sent', attempts=attempts+1, sent_at=now(), last_error=null where id=$1`, [row.id]);
      return { outboxId: row.id, status: 'sent' };
    } catch (e: any) {
      lastError = String(e?.message ?? e);
      await db.query(`update outbox set attempts=attempts+1, last_error=$2 where id=$1`, [row.id, lastError]);
      if (attempt < max) await new Promise((r) => setTimeout(r, 50 * 2 ** attempt));
    }
  }
  await db.query(`update outbox set status='failed' where id=$1`, [row.id]);
  return { outboxId: row.id, status: 'failed' };
}
