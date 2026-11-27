# Final report

Working name: **Hiring Desk** (rename in `src/shared/brand.ts` or with `PRODUCT_NAME` / `VITE_PRODUCT_NAME`).

This report states exactly what exists. It does **not** claim compliance with any law. Nothing in this build has been reviewed by a qualified employment or privacy professional.

## Verification performed

| Check | Result |
|---|---|
| TypeScript strict type check (`npm run typecheck`) | Pass |
| Unit tests (`npm test`): authorization and tenant isolation, CSRF, workflow transitions, idempotency, AI output validation, gateway fallback/timeouts/retries, retention and deletion, audit chain and tamper detection, time zones | 43 / 43 pass |
| End-to-end (`npm run test:e2e`, Chromium, production build): application with consent and adjustment, human decision with reason and evidence, message approval and candidate notification, scheduling in the candidate's zone, structured feedback, admin audit verify and export, cross-tenant check | 6 / 6 pass |
| Evaluation harness (`npm run eval`, mock provider): 11 categories, 31 cases | 31 / 31 pass ([report](EVALUATION_REPORT.md)) |
| Manual browser click-through of every page as every role | No console errors or error states |

The evaluation found one real bug during development: interview slots could be offered at 00:30 for a candidate in Kolkata with a Los Angeles interviewer. Slot selection now prefers 08:00–20:00 in the candidate's zone and creates a recruiter task when no overlap exists.

## Implemented

- **Careers site**: search and filters, accessible job pages, pay range, AI-use statement, adjustment route.
- **Application flow**: resume upload (encrypted) or pasted text, structured questions, versioned privacy and AI notices with recorded acknowledgement, human-only-review opt-out, adjustment request, optional separate self-ID, accessible error summary, idempotent submission, duplicate detection (same email refused politely; same name and phone under a different email flagged for a person, never merged), confirmation page with private status link.
- **Candidate status page**: plain-language status, messages, booking and rescheduling in the candidate's time zone, questions (FAQ answers or escalation), adjustment requests, human review of a rejection, AI opt-out, export/correct/delete requests, withdrawal with confirmation.
- **Recruiter dashboard**: tasks with SLAs, requisitions, kanban with SLA/duplicate/pending-message flags, candidate profile with source material, AI evidence summary with citations and disposition, decision panel (reason + evidence, optimistic concurrency, idempotent), communications timeline with approve/edit/discard, interview proposals, offers, decision history and full decision record, sourcing with approved-source search and outreach approval, restricted adjustments queue.
- **Hiring-manager workspace**: AI-drafted job description and scorecard, editable competencies and anchored rubrics, deterministic criteria lint with documented override, approval, interview plan and AI-drafted kit, shortlist via the pipeline, offer approval.
- **Interviewer workspace**: assigned interviews with deadlines, structured questions, anchored 1–4 rubric with "not assessed", evidence per competency, draft/submit, non-job-related-content warnings, other feedback hidden until submission, redacted resume, deadline reminders (job).
- **Admin and compliance**: users and roles, integrations and email outbox, versioned jurisdiction policies and notices, retention rules and manual sweep, AI-use register with model and prompt versions (hash-pinned), per-use-case statistics, AI output log, evaluation runs, governance summary, audit log with chain verification and export, incidents, data-subject requests, legal hold (API).
- **Analytics**: time to first response, time in stage, time to schedule, feedback completion and overdue, drop-off, source conversion, recruiter and interviewer workload, SLA breaches, small-cell suppression, AI explanation of aggregates, separately permissioned self-ID aggregates.
- **Seven bounded agents (A–G)** behind one gateway with schemas, timeouts, retries, post-checks, fallback to human tasks, and full logging of every call.
- **Security and data**: tenant scoping everywhere, Postgres RLS policies, six least-privilege roles, AES-256-GCM field encryption, HMAC lookups, hashed status tokens, hash-chained append-only audit log, CSRF header check, rate limits, idempotency keys, security headers, safe error responses with request IDs, configurable retention with legal hold, erasure with audit pseudonymisation, export.
- **Schema and migrations** (`db/migrations`), demo seed with two tenants, nine named and 48 anonymous historical fictional candidates.
- **Docs**: README, plan, configuration, risk register, API, AI safety and privacy, deployment and Dockerfile, walkthrough, evaluation report, this report.

## Mocked (adapter exists, real integration not built)

| Integration | Mock behaviour | To make real |
|---|---|---|
| LLM | Deterministic extractive mock (default) | `AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`. The Anthropic adapter is written against the official SDK but **was not run against the live API** in this build (no key). Run the eval harness with it first. |
| Email | Writes to the outbox table; visible in Admin → Integrations | Implement `SmtpEmailProvider.send` (currently throws) or a provider API |
| Calendar | Free slots from fixed 09:00–17:00 working hours in the interviewer's zone | Google / Microsoft free/busy and events (stubs; production config refuses them) |
| Job boards | Records a "posted" event | Board-specific feeds |
| Staff identity | Dev sign-in as a demo user (refused in production) | OIDC adapter (route returns 501) and IdP group → role mapping |
| Document parsing | Text and Markdown extracted; PDF/DOCX stored encrypted but not parsed | Add a sandboxed parser |

## Configuration-dependent (defaults are placeholders)

Jurisdiction policies (AI allowed, disclosure, human-only option, bias-audit flag, response days), notice texts (all marked DEMO TEXT), retention periods per category and jurisdiction, first-response and feedback SLAs, outreach contact limits, small-cell threshold, approved sourcing sources, FAQ answers, secondary-use switches, AI provider and model, rate limits. See [CONFIGURATION.md](CONFIGURATION.md).

## Needs employment and privacy counsel review before real use

1. Every notice text (privacy, AI disclosure, self-identification, adjustments) and when it must be given (for example, advance-notice rules for automated employment decision tools in some US cities and states).
2. Whether any feature is an automated or AI decision tool under local law (for example, NYC Local Law 144, Illinois, Colorado, the EU AI Act's high-risk category, GDPR Article 22), and whether a bias audit, impact assessment or registration is required.
3. Lawful basis, data-protection impact assessment, processor agreements (including the AI provider), cross-border transfers, and works-council or union consultation where applicable.
4. Retention periods, legal-hold practice, what staff may write in decision reasons (retained after erasure), and backup retention.
5. Self-identification questions and categories, and their separation from selection.
6. Accommodation handling procedures and response times.
7. Sourcing: which sources are lawful to use, consent and opt-out handling, contact limits.
8. Adverse-impact monitoring methodology (not implemented; needs a qualified analyst).
9. Candidate rights wording and response deadlines per jurisdiction.

## Known limitations

- Production sign-in, real email and calendars are not implemented, so the system cannot yet be used with real candidates.
- Mock-provider evaluation tests the controls, not a real model's judgement; pattern-based guardrails have false negatives and positives; resume proxies for protected traits cannot all be removed.
- No adverse-impact statistics; no video or audio processing (by design).
- Rate limits and the job scheduler are single-instance.
- Encryption-key rotation tooling is not included.
- RLS policies only apply when the app connects as a non-owner database role.
- UI is WCAG-conscious (labels, focus, skip link, keyboard-operable dialogs, error summary, reduced reliance on colour, mobile layout) but has not had a formal accessibility audit or screen-reader user testing.
- The repository has no remote; see the handoff message for how to push it to GitHub.
