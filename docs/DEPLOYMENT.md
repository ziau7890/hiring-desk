# Deployment

> **Status:** this build is suitable for local demos, staging with fictional data, and pilots after the gaps below are closed. It is **not ready for real candidate data** until single sign-on, a real email adapter, and counsel review are in place (see FINAL_REPORT.md).

## What the server refuses

With `NODE_ENV=production` the server will not start if any of these is true: dev encryption/HMAC/session keys, `AUTH_MODE=dev`, missing `DATABASE_URL`, `SEED_DEMO_DATA=true`, `AI_PROVIDER=anthropic` without a key, `EMAIL_PROVIDER=smtp` without `SMTP_URL`, or a non-mock calendar provider. Because the OIDC adapter is a stub in this build, a production-mode deployment cannot sign staff in yet; implement `src/server/routes/auth.ts` `/oidc/*` first.

## Staging demo (fictional data)

```bash
docker build -t hiring-desk .
docker run -p 3000:3000 \
  -e NODE_ENV=development -e SEED_DEMO_DATA=true \
  -e DATA_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  -e LOOKUP_HMAC_KEY="$(openssl rand -hex 32)" -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e PUBLIC_BASE_URL=https://staging.example.com \
  hiring-desk
```

Put it behind HTTPS (the session cookie is `Secure` only in production mode, so terminate TLS at the proxy and restrict access to staging, for example with an IP allow-list or basic auth, because dev sign-in lets anyone pick a demo user).

## Production checklist

1. **Database.** Postgres 15+. Create two roles: an owner that runs migrations, and an application role without ownership or `BYPASSRLS`, so the row-level security policies in `0003_rls.sql` apply. Run `npm run db:migrate` as the owner; run the app as the application role. Enable encrypted storage and backups; decide backup retention consistent with your deletion policy (erased data persists in backups until they expire).
2. **Secrets.** Generate `DATA_ENCRYPTION_KEY` (32 bytes base64), `LOOKUP_HMAC_KEY`, `SESSION_SECRET` and store them in a secret manager. Rotating `DATA_ENCRYPTION_KEY` needs a re-encryption job (not included). Losing it makes encrypted data unrecoverable.
3. **Identity.** Implement the OIDC adapter, set `AUTH_MODE=oidc`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and map IdP groups to roles.
4. **Email.** Implement `SmtpEmailProvider.send` (or a provider API) and set `EMAIL_PROVIDER`. Configure SPF/DKIM/DMARC. The outbox retries failed sends.
5. **Calendar / job boards.** Implement Google or Microsoft free/busy and event creation, and your job-board feeds, behind the existing interfaces in `src/server/integrations/`.
6. **AI.** Keep `AI_PROVIDER=mock` until you have run `npm run eval` with `AI_PROVIDER=anthropic`, reviewed the results, registered the model in Admin → AI register, and reviewed the provider's data terms. `AI_MODEL` defaults to `claude-opus-5-5`.
7. **Storage.** `STORAGE_DIR` must be a persistent, encrypted, backed-up volume (or replace `EncryptedFileStore` with object storage).
8. **Jobs.** `ENABLE_JOBS=true` on exactly one instance (reminders, retention sweep, outbox). With several instances, move jobs to a single worker or add leader election.
9. **Policies.** Replace every example jurisdiction policy, notice text and retention period with counsel-approved versions (Admin → Jurisdictions and notices, Retention). Example items are labelled.
10. **Monitoring.** Ship logs (Fastify JSON logs include `requestId`); alert on 5xx, AI fallback rate, outbox failures, overdue data requests, and audit-chain verification failures.
11. **Network.** HTTPS only, HSTS at the proxy, rate limits are per-instance in memory (use a shared store such as Redis for multiple instances).

## Health

`GET /api/public/config` returns 200 when the server is up and the database is reachable.
