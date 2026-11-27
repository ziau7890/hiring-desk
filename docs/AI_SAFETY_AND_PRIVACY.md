# AI safety and privacy

This document describes how the system limits what AI can do, how candidate data is handled, and the limits of those controls. It is an engineering description, **not legal advice and not a statement of compliance with any law.** Employment and privacy counsel must review it for each jurisdiction of use.

## 1. Principles enforced in code

| Principle | How it is enforced | Where |
|---|---|---|
| People make every candidate-impacting decision | AI code has no access to the state machine. Stage changes go only through `decide()`, which requires a signed-in human with `application.decide`, a reason (≥10 chars), and at least one piece of evidence, and writes an `approvals` row in the same transaction. Offers additionally need `offer.approve` and submitted structured feedback; "hired" needs an accepted offer. Org admins do not get decision permissions by default. | `src/server/domain/workflow.ts`, `security/rbac.ts` |
| No automated messages that change a candidate's position | Decision notifications are drafted from approved templates and held as `pending_approval` until a person approves or edits them. Only acknowledgements, scheduling logistics and approved-FAQ answers are sent automatically. | `domain/messages.ts`, `agents/coordinator.ts` |
| AI cites evidence, states uncertainty, never invents | Output schemas require citations, `missing_information`, `uncertainty` and `confidence`. The server re-checks every quote verbatim against the source text and drops anything unverifiable; any drop forces confidence to `low`. | `shared/aiSchemas.ts`, `agents/candidateSummary.ts` |
| No scoring, ranking, or recommending people | Summary schema is `strict()` with no score or recommendation field. A guardrail rejects decision language ("recommend", "strong hire", "reject", "top candidate"). Sourcing matches keywords to a list; it does not rank people's worth. | `ai/guardrails.ts` |
| No prohibited inference | Prompts forbid inferring emotion, facial expression, eye contact, accent, speech patterns, personality, "culture fit", social media, protected traits, or proxies. Output scanners drop claims containing them. The system processes **no video or audio**. Interviewer feedback that mentions such topics must be revised or explicitly confirmed as job-related, and the confirmation is audited. | `ai/prompts`, `ai/guardrails.ts`, `domain/feedback.ts` |
| Protected data kept out of AI and assessment | Voluntary self-identification and accommodation details are stored encrypted in separate tables, are never loaded by any agent input builder, and are visible only to roles with `diversity.aggregate` (aggregates only, suppressed) or `accommodation.manage`. Contact details, ages/dates of birth and photo references are redacted from AI inputs. | `domain/applications.ts`, `ai/sanitize.ts` |
| Untrusted input is data, not instructions | Resumes, answers, cover letters, messages and hiring-manager notes are neutralised, PII-redacted, scanned for injection patterns, and wrapped in `<untrusted_document>` fences. Detections are stored on the AI output and shown to reviewers; quotes that are themselves instructions are dropped. | `ai/sanitize.ts` |
| Fail safe | Every call has a timeout and bounded retries with backoff. Schema or post-check failure is retried, then falls back: no AI output, and a human task is created. The workflow never waits on AI. | `ai/gateway.ts` |
| Candidate choice | Candidates can ask for human-only review (AI summaries off), request adjustments, request human review of a rejection, withdraw, and request export, correction or deletion, all from the status page without an account. | `routes/candidate.ts` |

## 2. The seven agents

| Agent | Can | Cannot | Human gate |
|---|---|---|---|
| A. Recruiting coordinator | Acknowledge applications, answer from the approved FAQ, offer interview times, draft status updates | Answer anything outside the FAQ, discuss outcomes, handle accommodation, complaints or review requests (always escalated, deterministically) | Status updates need approval |
| B. JD and scorecard | Draft descriptions, competencies, rubrics; flag exclusionary or vague criteria | Approve anything | Owning hiring manager approves; flagged criteria need a ≥20-char job-related justification that is audited |
| C. Candidate summary | Organise candidate-provided evidence against approved competencies, list gaps and conflicts | Score, rank, recommend, use anything not provided by the candidate | Reviewer marks accurate / partly / not accurate; only reviewed summaries can be cited in a decision |
| D. Interview kit | Draft structured questions, follow-ups, anchored rubrics, debrief template | Add competencies not on the approved scorecard | Plan approval |
| E. Sourcing | Match approved-source profiles to scorecard keywords; draft honest outreach | Search unapproved sources, contact opted-out people or anyone over the contact limit, send anything | Each outreach approved with a reason |
| F. Hiring analytics | Explain aggregate, already-suppressed metrics | See individual records or self-ID data | Advisory only |
| G. Compliance and audit | Summarise governance facts (computed deterministically) | Claim legal compliance (rejected by a post-check) | Advisory only |

## 3. What is logged for every AI call

`ai_outputs` stores: use case and feature, purpose, tenant, actor and actor type, provider, model, prompt key and version (prompt text hashes are pinned at boot), policy code and version, input references (ids and fields, not raw content), redaction counts, injection flags, structured output, validation result (errors, dropped items, guardrail hits), status, confidence, attempts, latency, tokens and cost, and the human disposition (who, when, note, corrected output). Each call also writes an audit event. Admin → AI register shows per-use-case statistics including acceptance, edit and rejection rates.

## 4. Data handling

- **Tenancy.** `org_id` on every row; every query is tenant-scoped in the data layer; foreign records return 404. Postgres row-level security policies are included (migration 0003) and take effect when the application connects as a non-owner role (see DEPLOYMENT.md).
- **Encryption.** Names, emails, phones, resume text, answers, notes, accommodation details, self-ID and offers use AES-256-GCM field encryption. Email/phone/name lookups use HMAC hashes. Resume files are encrypted at rest. Status tokens are stored as SHA-256 hashes. TLS is expected at the proxy.
- **Least privilege.** Six roles with explicit permission lists (`GET /api/admin/roles`). Interviewers never see contact details and see others' feedback only after submitting their own. Views of profiles and restricted lists are audited.
- **Audit log.** Append-only (database trigger), hash-chained per tenant, verifiable from the admin UI, exportable as a JSON package with a SHA-256 digest. After erasure, payloads referencing the candidate are pseudonymised while hashes and digests are preserved, so the chain still verifies.
- **Retention.** Configurable per data category and jurisdiction; a daily sweep erases candidates whose applications are closed and past retention, skipping legal holds. AI output payloads have their own retention.
- **Data-subject requests.** Export, correction and deletion requests are created from the status page and processed by a person with `dsr.manage`, with due dates from the jurisdiction policy.
- **Secondary use.** Candidate data is not used to train models. Any secondary use needs both `ALLOW_SECONDARY_USE=true` and the per-organisation setting, and no code path in this build performs secondary use. When `AI_PROVIDER=anthropic`, inputs are sent to the Anthropic API for inference; the organisation must review the provider's data-processing terms.

## 5. Evaluation

`npm run eval` runs 31 synthetic cases across prompt injection, hallucinated credentials, missing and conflicting evidence, disability and accommodation, protected-trait leakage, biased job criteria, duplicates, cross-tenant access, deletion and retention, time zones, and human override with audit reconstruction. See [EVALUATION_REPORT.md](EVALUATION_REPORT.md).

## 6. Known limits

- With the mock provider, the evaluation tests the **controls**, not a real model's judgement. Re-run with `AI_PROVIDER=anthropic` and review results before enabling a real model, and again after any model or prompt change.
- Keyword and pattern scanners have false negatives and false positives. Proxies for protected traits (school names, employment gaps, addresses, names) cannot be fully removed from resumes.
- Verbatim-quote checks prove a quote exists, not that the claim drawn from it is fair or relevant. Human review of every summary remains necessary.
- No adverse-impact (disparate impact) statistical testing is implemented. Aggregates are provided for a qualified analyst; small cells are suppressed.
- Humans can still rubber-stamp. Disposition rates are tracked so governance can sample and audit.
- Decision reasons written by staff are retained after candidate erasure for accountability and may contain personal data; set policy on what reviewers write.
- PDF and DOCX text extraction is not bundled; candidates are asked to paste text alongside an upload.
