# Hiring Desk

**Working name.** The product name lives in one constant, `src/shared/brand.ts`, and can be overridden with `PRODUCT_NAME` (server) and `VITE_PRODUCT_NAME` (UI build).

An AI-assisted recruiting coordinator and decision-support system. It organises evidence, drafts content, schedules interviews and keeps an audit trail. **It never makes hiring decisions.** Every advance, rejection, offer and hire is made by a named person with a recorded reason and linked evidence.

> All people and organisations in this repository are fictional and labelled **DEMO DATA**. Nothing here is legal advice, and this software has not been reviewed by employment or privacy counsel. See [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md) for what is implemented, mocked, configuration-dependent, and needs counsel review.

## Quick start (laptop, no external services)

Requirements: Node.js 22+.

```bash
npm install
npm run dev          # API on :3000 and UI on :5173 (proxying /api), in-memory DB seeded with demo data
```

Open http://localhost:5173. The careers site is public. Click **Staff sign in** and pick any demo user:

| Demo user | Role | Try |
|---|---|---|
| Riley Recruiter | Recruiter | Pipeline kanban, candidate profile, AI evidence summary, decision with evidence, message approval, scheduling, sourcing |
| Morgan Manager | Hiring manager + interviewer | Draft JD + scorecard with AI, approve, interview kit, structured feedback, offer approval |
| Sasha Supervisor | Hiring manager | Sees only their own requisition |
| Ivan Interviewer / Priya Panelist | Interviewer | Assigned interviews, anchored rubric, feedback |
| Ada Admin | Org admin | Users, roles, integrations, policies, retention, AI register, audit |
| Casey Compliance | Compliance | Audit verify/export, decision records, data requests, incidents, diversity aggregates |
| Avery Analyst | Analyst | Funnel analytics with small-cell suppression |
| Rowan Other-Tenant | Separate tenant | Demonstrates tenant isolation (sees nothing from Northwind) |

To try the candidate side: apply to a role on the careers site, then use the private status link on the confirmation page.

Production-style local run:

```bash
npm run build && npm start   # serves UI and API on :3000
```

Persistent local data: set `PGLITE_DATA_DIR=./pgdata`, or point `DATABASE_URL` at Postgres 15+.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | API (tsx watch) + Vite dev server |
| `npm run build` / `npm start` | Production build (UI to `dist/web`, server bundle to `dist/server.js`) and run |
| `npm run typecheck` | TypeScript, strict |
| `npm test` | Unit tests (Vitest, in-memory Postgres via PGlite) |
| `npm run test:e2e` | Playwright end-to-end tests against the built app (run `npm run build` first) |
| `npm run eval` | Safety evaluation harness; writes `eval/report.json` and `docs/EVALUATION_REPORT.md` |
| `npm run db:migrate` / `db:seed` / `retention:sweep` | Operational CLI |

## Documentation

- [docs/PLAN.md](docs/PLAN.md): plan, architecture, increments
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md): assumptions and every setting that needs a decision
- [docs/RISK_REGISTER.md](docs/RISK_REGISTER.md): risks, controls, residual risk
- [docs/AI_SAFETY_AND_PRIVACY.md](docs/AI_SAFETY_AND_PRIVACY.md): agents, guardrails, data handling
- [docs/API.md](docs/API.md): HTTP API
- [docs/EVALUATION_REPORT.md](docs/EVALUATION_REPORT.md): evaluation results
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): deploying
- [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md): 10-minute product walkthrough
- [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md): implemented / mocked / config-dependent / counsel review

## Stack

Node 22, TypeScript, Fastify 5, React 19 + Vite, Postgres (PGlite for dev and tests), plain SQL migrations, zod for every input and every AI output, Vitest, Playwright. The AI provider is behind an adapter: a deterministic mock by default, or Claude via the Anthropic SDK.

## Layout

```
db/migrations/          SQL schema (core, AI governance, row-level security)
src/shared/             brand, domain constants, AI output schemas (shared by server and UI)
src/server/
  domain/               deterministic business rules: workflow, scheduling, feedback, retention, analytics
  agents/               the seven bounded agents (A–G)
  ai/                   gateway, providers, prompts, sanitising, guardrails
  security/             RBAC, crypto, request context
  audit/                hash-chained audit log
  integrations/         email, calendar, job boards, file storage (mock adapters)
  routes/               HTTP API
src/web/                React UI (careers, apply, status, recruiter, manager, interviewer, admin, analytics)
tests/unit, tests/e2e   tests
eval/                   evaluation harness and cases
```
