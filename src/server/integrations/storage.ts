import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FieldCrypto } from '../security/crypto';

/** Local file store; files are encrypted at rest with the field key. Replace with S3/GCS + KMS in production. */
export class EncryptedFileStore {
  constructor(private dir: string, private crypto: FieldCrypto) {
    mkdirSync(dir, { recursive: true });
  }
  put(orgId: string, data: Buffer): string {
    const key = `${orgId}/${randomUUID()}`;
    mkdirSync(join(this.dir, orgId), { recursive: true });
    writeFileSync(join(this.dir, key), this.crypto.encrypt(data.toString('base64'))!);
    return key;
  }
  get(key: string): Buffer {
    return Buffer.from(this.crypto.decrypt(readFileSync(join(this.dir, key), 'utf8'))!, 'base64');
  }
  delete(key: string) {
    rmSync(join(this.dir, key), { force: true });
  }
}

/** Plain-text extraction. PDF/DOCX parsing is not bundled; candidates are asked to paste text if extraction fails. */
export function extractText(mime: string, data: Buffer): string | null {
  if (mime.startsWith('text/') || mime === 'application/json') return data.toString('utf8');
  return null;
}
