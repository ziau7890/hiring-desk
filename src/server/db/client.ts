import type { Config } from '../config';

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T>;
  maybeOne<T = any>(sql: string, params?: unknown[]): Promise<T | null>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Serialize a value for a jsonb parameter. Always use this; drivers differ on objects/arrays. */
export const j = (v: unknown) => JSON.stringify(v ?? null);

function wrap(
  run: (sql: string, params?: unknown[]) => Promise<any[]>,
  exec: (sql: string) => Promise<void>,
  tx: <T>(fn: (db: Db) => Promise<T>) => Promise<T>,
  close: () => Promise<void>,
): Db {
  const db: Db = {
    query: run,
    async one(sql, params) {
      const rows = await run(sql, params);
      if (rows.length !== 1) throw new Error(`Expected one row, got ${rows.length}`);
      return rows[0];
    },
    async maybeOne(sql, params) {
      const rows = await run(sql, params);
      return rows[0] ?? null;
    },
    exec,
    tx,
    close,
  };
  return db;
}

export async function createDb(config: Pick<Config, 'DATABASE_URL' | 'PGLITE_DATA_DIR'>): Promise<Db> {
  if (config.DATABASE_URL) {
    const pg = await import('pg');
    const pool = new pg.default.Pool({ connectionString: config.DATABASE_URL, max: 10 });
    const fromClient = (client: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }): Db =>
      wrap(
        async (s, p) => (await client.query(s, p)).rows,
        async (s) => void (await client.query(s)),
        async (fn) => fn(fromClient(client)), // nested: reuse transaction
        async () => {},
      );
    return wrap(
      async (s, p) => (await pool.query(s, p as any[])).rows,
      async (s) => void (await pool.query(s)),
      async (fn) => {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const out = await fn(fromClient(client));
          await client.query('commit');
          return out;
        } catch (e) {
          await client.query('rollback');
          throw e;
        } finally {
          client.release();
        }
      },
      () => pool.end(),
    );
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const pglite = config.PGLITE_DATA_DIR ? new PGlite(config.PGLITE_DATA_DIR) : new PGlite();
  await pglite.waitReady;
  // PGlite is single-connection: serialize transactions so concurrent requests cannot interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const fromTx = (t: any): Db =>
    wrap(
      async (s, p) => (await t.query(s, p)).rows,
      async (s) => void (await t.exec(s)),
      async (fn) => fn(fromTx(t)),
      async () => {},
    );
  const guarded = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
  return wrap(
    (s, p) => guarded(async () => (await pglite.query(s, p)).rows as any[]),
    (s) => guarded(async () => void (await pglite.exec(s))),
    (fn) => guarded(() => pglite.transaction((t) => fn(fromTx(t)))) as any,
    () => pglite.close(),
  );
}
