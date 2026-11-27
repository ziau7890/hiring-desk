# Implementation plan

> Working product name: **Hiring Desk**. It is a placeholder for `[PRODUCT_NAME]` and lives in one place:
> `src/shared/brand.ts` (`PRODUCT_NAME`, overridable by the `PRODUCT_NAME` env var on the server and `VITE_PRODUCT_NAME` in the web build).

## 1. Repository inspection (done 2026-11-27)

| Item | Finding |
|---|---|
| Existing repository | None attached to this project. None of the owner's GitHub repositories is a recruiting codebase, so a new app was scaffolded. |
| Framework | New: Fastify 5 (API) + React 19 / Vite 6 (web), TypeScript throughout. |
| Package manager | npm (lockfile committed). |
| Database | PostgreSQL 16. Production uses `pg` against `DATABASE_URL`; local dev and tests use **PGlite** (embedded Postgres compiled to WASM) so the app runs with zero setup. Same SQL migrations for both. |
| Authentication | No identity provider configured. A **dev sign-in** (pick a seeded demo user) is enabled only when `AUTH_MODE=dev`. An OIDC adapter interface is defined and documented; production must set `AUTH_MODE=oidc` and supply issuer/client settings. |
| Deployment | None existing. A single Node process serves API + built SPA; Dockerfile provided. See `docs/DEPLOYMENT.md`. |

### Why this stack
* Plain SQL migrations + a thin data layer instead of an ORM: the schema is the audit-relevant artifact, reviewers can read it directly, and row-level security policies live beside it.
* PGlite makes tests and the evaluation harness hermetic (real Postgres semantics, no server).
* Fastify gives schema validation, rate limiting and hooks for tenant/RBAC context with little magic.

## 2. Architecture

```
src/shared/          brand, enums, status labels, AI output JSON schemas (zod) shared by server+web
src/server/
  config.ts          env parsing (zod); refuses unsafe settings in production
  db/                connection (pg | PGlite), migration runner, seed (clearly labelled demo data)
  security/          RBAC matrix, request context, field encryption (AES-256-GCM), HMAC lookup hashes,
                     sessions, idempotency keys
  audit/             append-only, hash-chained audit log + verification
  domain/            deterministic workflow state machine, approvals, scheduling (time zones),
                     duplicate detection, retention sweep, data-subject requests, analytics (small-cell suppression)
  ai/                AI gateway: untrusted-input fencing, PII redaction, prohibited-inference guardrails,
                     schema validation, citation verification, timeouts/retries/fallback, full call logging
  ai/providers/      mock (deterministic, evidence-extractive) and Anthropic adapters
  ai/prompts/        versioned prompt templates
  agents/            the seven bounded agents (A–G); each declares purpose, allowed inputs, output schema
  integrations/      email, calendar, job boards, file storage, identity — each an interface + mock
  routes/            public, candidate, recruiter, manager, interviewer, admin, analytics, auth
  jobs/              reminders, SLA checks, retention sweep (in-process scheduler; replace with a queue in prod)
src/web/             React SPA: careers site, application flow, status page, five staff workspaces
db/migrations/       numbered SQL migrations
eval/                synthetic evaluation harness + report generator
tests/unit, tests/e2e
```

### Non-negotiable design rules (enforced in code, not just docs)
1. **No autonomous candidate-impacting decisions.** Stage changes go through `domain/workflow.ts`; every advance/reject/offer/hire requires an `approvals` row with actor, timestamp, reason and evidence references, written in the same transaction as the state change. AI agents have no code path to call it.
2. **AI never sees protected data.** Self-identification and accommodation records live in separate tables, encrypted, and the agent input builders cannot select them. Output guardrails reject protected-trait, emotion, personality, "culture fit", social-media and recommendation language.
3. **Untrusted documents are data.** Resumes/messages are fenced, scanned for injected instructions, and the mock and real prompts tell the model to ignore embedded instructions. Detections are logged on the AI output.
4. **Evidence or nothing.** Summary claims must cite a verbatim quote from candidate-provided material; the gateway verifies quotes server-side and rejects outputs that cite text not in the source.
5. **Tenant isolation.** Every row carries `org_id`; every query in the data layer takes the request's org; Postgres RLS policies are created as a second line of defence.

## 3. Delivery increments
1. Plan, risk register, configuration assumptions (this file and siblings).
2. Schema + migrations, config, security primitives, audit.
3. Workflow, scheduling, retention/DSR, analytics domain services.
4. AI gateway + seven agents + mock providers.
5. API routes with RBAC.
6. Web UI (seven surfaces).
7. Seed data, unit tests, e2e tests, evaluation harness.
8. Remaining docs and final report.
