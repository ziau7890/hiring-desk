# Configuration and assumptions

Everything below is a setting, not a legal determination. Defaults are placeholders chosen to be conservative and **must be reviewed by employment and privacy counsel for each jurisdiction where the product is used.**

## Assumptions that need configuration

| Area | Default in this build | Where to change | Needs |
|---|---|---|---|
| Jurisdiction | Each requisition has a `jurisdiction_code`. Seeded example policies: `DEFAULT`, `US-NY-NYC`, `EU-GDPR`. These are **illustrative examples**, not legal advice. | Admin → Jurisdiction policies (`jurisdiction_policies` table) | Counsel to define notice text, AI-use restrictions, bias-audit requirements, retention |
| AI use per jurisdiction | AI summaries allowed unless policy `ai_summary_allowed=false`; candidate can always request human-only review | Jurisdiction policy JSON | Counsel |
| Retention | 365 days after final disposition for candidate PII; audit events 7 years (pseudonymised after candidate erasure); AI call logs 2 years | Admin → Retention rules (`retention_policies`) | Counsel / records management |
| Privacy notice & AI disclosure | Versioned notice texts in `notices`; candidate must acknowledge the current version to apply | Admin → Notices | Counsel to write final text |
| Secondary use of candidate data | **Off.** `ALLOW_SECONDARY_USE=false` and per-org `secondary_use_enabled=false`. Nothing is sent for model training. | Env + org setting | Explicit decision + updated notice |
| Email provider | `EMAIL_PROVIDER=mock` writes to the `outbox` (viewable in Admin → Integrations) | `EMAIL_PROVIDER=smtp` + `SMTP_*` | SMTP/API credentials |
| Calendar provider | `CALENDAR_PROVIDER=mock` generates availability from working hours in each interviewer's time zone | `CALENDAR_PROVIDER=google|microsoft` (adapter stubs) | OAuth app + scopes |
| Job boards | `JOB_BOARD_PROVIDER=mock` records "posted" events only | Adapter in `src/server/integrations/jobBoards.ts` | Board API contracts |
| LLM provider | `AI_PROVIDER=mock` (deterministic, extractive). `AI_PROVIDER=anthropic` uses the Anthropic API with `ANTHROPIC_API_KEY` and `AI_MODEL` (default `claude-opus-5-5`) | Env | API key, data-processing agreement, retention settings with the vendor |
| Identity | `AUTH_MODE=dev` (pick a demo user). Production refuses to start in dev mode. | `AUTH_MODE=oidc` + `OIDC_*` | IdP configuration |
| Encryption | AES-256-GCM field encryption with `DATA_ENCRYPTION_KEY` (32 bytes, base64). Dev uses a fixed, publicly known dev key and logs a warning; production refuses to start without a real key. | Env / KMS | Key management (KMS/HSM), rotation plan |
| Small-cell suppression | Groups with fewer than `ANALYTICS_MIN_CELL=5` are shown as "fewer than 5" | Env | Analytics policy |
| Outreach limits | Max 2 contacts per prospect per 90 days; opted-out prospects never returned | Org settings | Policy / anti-spam law review |
| SLAs | First response within 2 business days; feedback within 24 h of interview | Org settings | Business decision |
