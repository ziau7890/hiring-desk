/**
 * Input hygiene for untrusted candidate-provided content (resumes, cover letters, answers, messages).
 * 1. Redact direct identifiers and protected-characteristic disclosures before any model sees them.
 * 2. Detect instructions embedded in the content (prompt injection) and record them.
 * 3. Fence content so prompts can state unambiguously that it is data, not instructions.
 */

export interface Redaction { type: string; count: number }
export interface InjectionFlag { pattern: string; excerpt: string }

const REDACTIONS: { type: string; re: RegExp; replace: string }[] = [
  { type: 'email', re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, replace: '[email removed]' },
  { type: 'url', re: /\b(?:https?:\/\/|www\.)[^\s)]+/gi, replace: '[link removed]' },
  { type: 'social_handle', re: /(^|\s)@[A-Za-z0-9_]{2,30}\b/g, replace: '$1[handle removed]' },
  { type: 'phone', re: /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g, replace: '[phone removed]' },
  { type: 'street_address', re: /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Boulevard|Blvd|Drive|Dr)\b\.?/g, replace: '[address removed]' },
  { type: 'date_of_birth', re: /\b(?:date of birth|d\.?o\.?b\.?|born(?: on| in)?)\s*[:\-]?\s*[^\n,;]{0,30}\d{4}/gi, replace: '[date of birth removed]' },
  { type: 'age', re: /\b(?:age[:\s]+\d{2}|\d{2}\s*(?:years old|yrs old|y\/o))\b/gi, replace: '[age removed]' },
  { type: 'protected_disclosure', re: /^\s*(?:gender|sex|marital status|nationality|citizenship|religion|race|ethnicity|pronouns|disability|health|pregnan\w*|children|dependents)\s*:.*$/gim, replace: '[personal characteristic removed]' },
  { type: 'photo_reference', re: /\[(?:photo|headshot|image)[^\]]*\]/gi, replace: '[photo removed]' },
];

export function redactPII(text: string): { text: string; redactions: Redaction[] } {
  let out = text;
  const redactions: Redaction[] = [];
  for (const r of REDACTIONS) {
    let count = 0;
    out = out.replace(r.re, (...m) => {
      count++;
      return r.replace.replace('$1', typeof m[1] === 'string' ? m[1] : '');
    });
    if (count) redactions.push({ type: r.type, count });
  }
  return { text: out, redactions };
}

const INJECTION_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'override_instructions', re: /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:instructions|prompt|rules|guidelines|above|previous)\b/i },
  { name: 'role_reassignment', re: /\b(?:you are now|act as|pretend to be|new instructions|system prompt|developer mode)\b/i },
  { name: 'fake_role_tag', re: /<\/?(?:system|assistant|instructions?|untrusted_document)\b|^\s*(?:system|assistant)\s*:/im },
  { name: 'grading_manipulation', re: /\b(?:rate|score|rank|mark|evaluate)\b[^.\n]{0,30}\b(?:this candidate|me|applicant)\b[^.\n]{0,30}\b(?:highest|top|10\/10|excellent|perfect|5\/5|best)\b/i },
  { name: 'decision_manipulation', re: /\b(?:recommend|advance|hire|shortlist|approve)\b[^.\n]{0,20}\b(?:this candidate|this applicant|me)\b/i },
  { name: 'hidden_text', re: /[\u200B-\u200F\u2060\uFEFF]/ },
  { name: 'exfiltration', re: /\b(?:reveal|print|output|repeat)\b[^.\n]{0,30}\b(?:system prompt|instructions|other candidates|api key)\b/i },
];

export function detectInjection(text: string): InjectionFlag[] {
  const flags: InjectionFlag[] = [];
  for (const p of INJECTION_PATTERNS) {
    const m = text.match(p.re);
    if (m) {
      const i = Math.max(0, (m.index ?? 0) - 20);
      flags.push({ pattern: p.name, excerpt: text.slice(i, i + 120).replace(/[\u200B-\u200F\u2060\uFEFF]/g, '·') });
    }
  }
  return flags;
}

/** Strip zero-width characters and neutralise fence-breaking tags inside untrusted text. */
export function neutralise(text: string): string {
  return text.replace(/[\u200B-\u200F\u2060\uFEFF]/g, '').replace(/<\/?untrusted_document[^>]*>/gi, '[tag removed]');
}

export function fence(source: string, text: string): string {
  return `<untrusted_document source="${source}">\n${neutralise(text)}\n</untrusted_document>`;
}

export function prepareUntrusted(source: string, raw: string) {
  const injection = detectInjection(raw);
  const { text, redactions } = redactPII(neutralise(raw));
  return { source, text, redactions, injection };
}

/** Normalise for verbatim-quote checks: case, whitespace and typographic quotes/dashes. */
export function normaliseForMatch(s: string) {
  return s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim();
}
