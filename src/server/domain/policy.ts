import type { Db } from '../db/client';

export interface JurisdictionConfig {
  ai_summary_allowed: boolean;
  ai_disclosure_required: boolean;
  candidate_can_request_human_only: boolean;
  bias_audit_required: boolean;
  dsr_response_days: number;
  notes: string;
}
export const DEFAULT_JURISDICTION_CONFIG: JurisdictionConfig = {
  ai_summary_allowed: true,
  ai_disclosure_required: true,
  candidate_can_request_human_only: true,
  bias_audit_required: false,
  dsr_response_days: 30,
  notes: 'Illustrative default. Not legal advice; requires review by employment and privacy counsel.',
};

export async function getPolicy(db: Db, orgId: string, code: string) {
  const row =
    (await db.maybeOne(`select code, version, config from jurisdiction_policies where org_id=$1 and code=$2`, [orgId, code])) ??
    (await db.maybeOne(`select code, version, config from jurisdiction_policies where org_id=$1 and code='DEFAULT'`, [orgId]));
  if (!row) return { code: 'DEFAULT', version: 0, config: DEFAULT_JURISDICTION_CONFIG };
  return { code: row.code as string, version: row.version as number, config: { ...DEFAULT_JURISDICTION_CONFIG, ...row.config } as JurisdictionConfig };
}

export interface OrgSettings {
  first_response_sla_business_days: number;
  feedback_sla_hours: number;
  auto_send_faq: boolean;
  outreach_max_per_90_days: number;
  faq: { id: string; question: string; answer: string; keywords: string[] }[];
}
export const DEFAULT_FAQ: OrgSettings['faq'] = [
  { id: 'process', question: 'What does the hiring process look like?', keywords: ['process', 'steps', 'stages', 'next'], answer: 'Our process is: application review by a recruiter, a short screening conversation, structured interviews with the same questions for every candidate, then a decision made by people on the hiring team.' },
  { id: 'timeline', question: 'How long does it take?', keywords: ['how long', 'timeline', 'when will', 'hear back', 'update'], answer: 'We aim to give every applicant a first response within 2 business days and to keep you updated at each stage. Your status page always shows the latest status.' },
  { id: 'ai_use', question: 'Do you use AI?', keywords: ['ai', 'artificial intelligence', 'automated', 'algorithm', 'robot'], answer: 'We use AI to help with administration, such as scheduling and drafting messages, and to organise the information you provide against the published job requirements. AI never makes a decision about you; people do. You can ask for your application to be reviewed without AI summaries.' },
  { id: 'reschedule', question: 'Can I reschedule?', keywords: ['reschedule', 'different time', 'move my interview', 'change time'], answer: 'Yes. Use the "Request a different time" button on your status page and we will offer new times.' },
  { id: 'data', question: 'What happens to my data?', keywords: ['data', 'privacy', 'delete', 'gdpr', 'personal information'], answer: 'Our privacy notice explains what we collect and how long we keep it. You can download your data or ask us to delete it from your status page.' },
];
export const DEFAULT_ORG_SETTINGS: OrgSettings = {
  first_response_sla_business_days: 2,
  feedback_sla_hours: 24,
  auto_send_faq: false,
  outreach_max_per_90_days: 2,
  faq: DEFAULT_FAQ,
};
export async function getOrgSettings(db: Db, orgId: string): Promise<OrgSettings> {
  const row = await db.maybeOne(`select settings from organizations where id=$1`, [orgId]);
  return { ...DEFAULT_ORG_SETTINGS, ...(row?.settings ?? {}) };
}
