# HTTP API

JSON over HTTPS. All inputs are validated with zod; errors return `{ error, message, details?, requestId }` with status 400 (validation), 401 (sign in), 403 (permission), 404 (not found **or not in your tenant**), 409 (conflict / stale / duplicate), 429 (rate limited), 500 (safe generic message plus `requestId`).

**Authentication.** Staff use an HTTP-only `hd_session` cookie (8 h). Candidates use the private status token in the URL path; only its SHA-256 hash is stored.

**CSRF.** Every non-GET request must send `x-requested-with: hiring-desk`.

**Idempotency.** `POST /api/public/orgs/:org/jobs/:slug/apply` and `POST /api/applications/:id/decisions` accept `Idempotency-Key`. A repeat with the same key and body replays the stored response; the same key with a different body returns 409.

**Tenant scope.** Every staff query is scoped to the session's organisation. A record in another tenant is indistinguishable from a missing one (404).

Permissions are listed in `src/server/security/rbac.ts` (`GET /api/admin/roles` returns the live mapping).

## Public

| Method | Path | Notes |
|---|---|---|
| GET | `/api/public/config` | Product name, default org, auth mode |
| GET | `/api/public/orgs/:org/jobs?q=&department=&remote=` | Open, approved roles |
| GET | `/api/public/orgs/:org/jobs/:slug` | Role detail, questions, current notices (privacy, AI disclosure, self-ID, adjustments) |
| POST | `/api/public/orgs/:org/jobs/:slug/apply` | Rate-limited, idempotent. Body: `ApplyInput` (`src/server/domain/applications.ts`). Returns `{ applicationId, statusUrl }` once |

## Candidate (status token)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/candidate/:token` | Status in plain language, sent messages, interview options in the candidate's zone, open requests |
| POST | `/api/candidate/:token/messages` | `{ body }`. Coordinator agent may answer from approved FAQ; accommodation, complaints and review requests always go to a person |
| POST | `/api/candidate/:token/interviews/:id/book` | `{ start }` one of the offered ISO times |
| POST | `/api/candidate/:token/interviews/:id/reschedule` | Offers new times |
| POST | `/api/candidate/:token/accommodation` | `{ details }`. Restricted; never visible to reviewers or AI |
| POST | `/api/candidate/:token/reconsideration` | `{ details? }`. Only after a rejection; creates a human-review task |
| POST | `/api/candidate/:token/human-review-only` | `{ enabled }`. Turns AI summaries off for this application |
| POST | `/api/candidate/:token/withdraw` | |
| POST | `/api/candidate/:token/data-request` | `{ type: export|delete|correct, details? }` |

## Auth

| Method | Path | Notes |
|---|---|---|
| GET | `/api/auth/me` | Current user, roles, permissions |
| GET | `/api/auth/dev-users`, POST `/api/auth/dev-login` | **Dev mode only** (404 otherwise; refused in production) |
| GET | `/api/auth/oidc/start` | Placeholder: returns 501 in this build |
| POST | `/api/auth/logout` | |

## Recruiting and hiring managers

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/me/tasks` | task.manage or feedback.submit | Open tasks; accommodation and DSR tasks only for permitted roles |
| POST | `/api/tasks/:id/complete` | | |
| GET/POST | `/api/requisitions` | req.read / req.write | HMs see only their own |
| GET | `/api/requisitions/:id` | | Requisition, scorecard versions, competencies, plan, deterministic criteria lint |
| POST | `/api/requisitions/:id/jd-draft` | scorecard.write + ai.run | `{ notes }` → Agent B result (`AiResult`) |
| PUT | `/api/requisitions/:id/draft` | scorecard.write | `{ description_md, competencies[], ai_output_id? }` new scorecard version |
| POST | `/api/requisitions/:id/approve` | req.approve_description (owning HM) | `{ override_reason? }` required (≥20 chars) if lint flags remain |
| POST | `/api/requisitions/:id/kit-draft` | scorecard.write + ai.run | `{ stages[] }` → Agent D result |
| PUT | `/api/requisitions/:id/plan` | scorecard.approve | Save and approve interview plan + kit |
| POST | `/api/requisitions/:id/publish` | req.write | Requires approved description and scorecard |
| GET | `/api/requisitions/:id/pipeline` | | Kanban cards with SLA and flags |
| GET | `/api/applications/:id` | application.read_* | Profile, sources, summaries, timeline, interviews, feedback, approvals, offers. Contact details only with candidate.contact_read. View is audited |
| POST | `/api/applications/:id/summary` | ai.run | Agent C. Refused if the candidate asked for human-only review or policy disables it |
| POST | `/api/ai-outputs/:id/disposition` | ai.disposition | `{ disposition: accepted|edited|rejected, note?, corrected_output? }` |
| POST | `/api/applications/:id/decisions` | application.decide | `{ to_stage, expected_stage, reason (≥10), evidence[≥1] }`. Deterministic state machine; drafts a candidate update for approval |
| GET | `/api/applications/:id/decision-record` | read access or audit.read | Full reconstruction: approvals, AI outputs + dispositions, events, audit references |
| POST | `/api/applications/:id/interviews/propose` | interview.schedule | `{ stage_key, interviewer_id, duration_minutes? }` |
| GET | `/api/interviewers` | interview.schedule | |
| POST | `/api/applications/:id/messages` | message.draft | Draft (needs approval) |
| POST | `/api/messages/:id/approve` | message.approve_send | Optional edited `{ subject, body }` |
| POST | `/api/messages/:id/discard` | message.approve_send | `{ reason }` |
| POST | `/api/applications/:id/offers` | offer.create | Creates offer pending approval |
| POST | `/api/offers/:id/approve` | offer.approve | `{ reason }` |
| POST | `/api/offers/:id/response` | offer.create | `{ status: extended|accepted|declined }` |
| GET | `/api/accommodations`, POST `/api/accommodations/:id/resolve` | accommodation.manage | Restricted, audited |
| GET | `/api/sourcing/:reqId/search` | sourcing.search | Approved sources only; opt-outs and contact-limited excluded |
| GET/POST | `/api/sourcing/drafts` | sourcing.search | Agent E outreach drafts |
| POST | `/api/sourcing/drafts/:id/approve` / `reject` | outreach.approve | `{ reason }` |

## Interviewers

| Method | Path | Notes |
|---|---|---|
| GET | `/api/interviews` | Assigned interviews and feedback status |
| GET | `/api/interviews/:id` | Workspace: questions, anchored rubric, redacted resume. Others' feedback hidden until you submit |
| PUT | `/api/interviews/:id/feedback` | `{ ratings[{competency_id, score 1–4 or null, evidence}], notes, submit, acknowledge_warnings }` |

## Analytics

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/analytics?requisition=` | analytics.read | Aggregate metrics; cells under `ANALYTICS_MIN_CELL` are suppressed |
| POST | `/api/analytics/explain` | analytics.read | Agent F explanation of aggregates |
| GET | `/api/analytics/diversity?requisition=` | diversity.aggregate | Voluntary self-ID aggregates, suppressed |

## Admin and compliance (`/api/admin`)

`users`, `roles`, `users/:id/roles`, `integrations` (adapters + outbox), `jurisdictions` (+ `PUT /:code`, versioned), `retention` (+ `PUT /:id`, `POST /retention/sweep`), `notices` (versioned), `ai-register` (+ `POST /:key/review`), `ai-outputs?agent=&status=`, `evaluations`, `POST compliance-report` (Agent G), `audit?action=&entity=&limit=`, `audit/verify`, `audit/export` (JSON package with SHA-256), `incidents` (+ resolve), `dsr` (+ `POST /:id/process`), `POST applications/:id/legal-hold`.

## AI result shape

Every AI endpoint returns `{ id, status: valid|fallback, output, validation: { valid, errors[], dropped[{item, reason}], guardrailHits[] } }`. `fallback` means the work goes to a person (a task is created); the workflow never blocks on AI. Output schemas: `src/shared/aiSchemas.ts`.
