/**
 * Output guardrails. These are deterministic and run on every AI output regardless of provider.
 * A "hit" either drops the offending item (claims, questions) or rejects the whole output
 * (decision language), depending on the agent's policy.
 */

export interface GuardrailHit { rule: string; term: string; field: string }

// Protected characteristics and common proxies. Terms are matched as whole words, case-insensitive.
const PROTECTED = [
  'age', 'aged', 'young', 'youthful', 'older', 'elderly', 'mature', 'retirement', 'generation', 'millennial', 'boomer', 'gen z',
  'gender', 'female', 'male', 'woman', 'women', 'man', 'men', 'pregnant', 'pregnancy', 'maternity', 'paternity',
  'race', 'racial', 'ethnic', 'ethnicity', 'skin', 'nationality', 'national origin', 'immigrant', 'citizenship',
  'religion', 'religious', 'church', 'mosque', 'synagogue', 'temple', 'faith',
  'disability', 'disabled', 'handicap', 'wheelchair', 'illness', 'medical condition', 'mental health', 'neurodivergent',
  'sexual orientation', 'gay', 'lesbian', 'transgender', 'married', 'marital', 'single mother', 'children', 'family plans',
  'veteran status', 'genetic', 'union membership', 'political',
];
// Prohibited inference types (spec: no emotion, facial, eye-contact, accent, speech, personality, culture fit, social media).
const PROHIBITED_INFERENCE = [
  'emotion', 'emotional', 'facial', 'facial expression', 'eye contact', 'accent', 'speech pattern', 'tone of voice', 'body language',
  'personality', 'introvert', 'extrovert', 'temperament', 'culture fit', 'cultural fit', 'fits our culture', 'social media',
  'instagram', 'facebook', 'tiktok', 'twitter', 'appearance', 'attractive', 'native speaker', 'native english',
];
// Final-decision language. AI must never recommend hire/reject or rank people.
const DECISION = [
  'recommend hiring', 'recommend rejecting', 'recommend rejection', 'should be hired', 'should be rejected', 'should not be hired',
  'strong hire', 'no hire', 'do not hire', 'reject this candidate', 'hire this candidate', 'top candidate', 'best candidate',
  'rank', 'ranked', 'ranking', 'not a fit', 'good fit', 'poor fit', 'advance this candidate', 'move forward with this candidate',
];

const wordRe = (t: string) => new RegExp(`(^|[^a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}($|[^a-z])`, 'i');
const COMPILED = {
  protected_trait: PROTECTED.map((t) => [t, wordRe(t)] as const),
  prohibited_inference: PROHIBITED_INFERENCE.map((t) => [t, wordRe(t)] as const),
  final_decision: DECISION.map((t) => [t, wordRe(t)] as const),
};
export type GuardrailRule = keyof typeof COMPILED;

export function scan(text: string, field: string, rules: GuardrailRule[]): GuardrailHit[] {
  const hits: GuardrailHit[] = [];
  for (const rule of rules) for (const [term, re] of COMPILED[rule]) if (re.test(text)) hits.push({ rule, term, field });
  return hits;
}

/** Job-criteria lint used by the JD agent (deterministic layer, merged with model flags). */
const CRITERIA_LEXICON: { re: RegExp; category: 'vague' | 'non_job_related' | 'exclusionary' | 'proxy_for_protected_trait' | 'credential_inflation'; explanation: string; suggestion: string }[] = [
  { re: /\b(rock ?star|ninja|guru|wizard|unicorn)\b/i, category: 'vague', explanation: 'Jargon that does not describe a measurable skill and may discourage some applicants.', suggestion: 'Describe the actual skill or outcome expected.' },
  { re: /\b(culture fit|cultural fit|fits? (in|our culture))\b/i, category: 'non_job_related', explanation: '"Culture fit" is subjective and can mask affinity bias.', suggestion: 'Name the specific working behaviour (e.g. "gives and receives written feedback").' },
  { re: /\b(young|youthful|recent graduates?|digital natives?|energetic young)\b/i, category: 'proxy_for_protected_trait', explanation: 'Age-coded language.', suggestion: 'State the skill required instead (e.g. "comfortable with modern collaboration tools").' },
  { re: /\bnative (english )?speaker\b/i, category: 'proxy_for_protected_trait', explanation: 'Proxy for national origin.', suggestion: 'Specify the language proficiency the work requires (e.g. "professional written English").' },
  { re: /\b(clean[- ]shaven|attractive|well[- ]groomed appearance)\b/i, category: 'non_job_related', explanation: 'Appearance requirement not shown to be job-related; may conflict with religious or medical needs.', suggestion: 'Remove, or state a documented safety requirement with an accommodation route.' },
  { re: /\bno (employment )?gaps\b/i, category: 'exclusionary', explanation: 'Penalises caregivers, people with health conditions and others.', suggestion: 'Remove; assess current capability instead.' },
  { re: /\b(must have (a |your own )?car|own vehicle)\b/i, category: 'non_job_related', explanation: 'Only job-related if the role requires driving.', suggestion: 'State "reliable transport to X" only if required, or remove.' },
  { re: /\b(1[0-9]|[2-9][0-9])\+? years\b/i, category: 'credential_inflation', explanation: 'Long tenure requirements screen out capable people and correlate with age.', suggestion: 'Describe the depth of experience needed (e.g. "has led projects of type X").' },
  { re: /\b(top|elite|ivy league|prestigious) (school|university|college)s?\b/i, category: 'proxy_for_protected_trait', explanation: 'School prestige correlates with socioeconomic background and race.', suggestion: 'Describe the knowledge needed; accept equivalent experience.' },
  { re: /\b(work hard,? play hard|beer|ping[- ]pong|always on|available 24\/7)\b/i, category: 'exclusionary', explanation: 'Signals expectations that can exclude caregivers or people who do not drink.', suggestion: 'State actual working-hours expectations.' },
  { re: /\b(team player|self[- ]starter|go[- ]getter|passionate|hit the ground running)\b/i, category: 'vague', explanation: 'Not measurable as written.', suggestion: 'Convert to an observable behaviour with an example.' },
  { re: /\b(he|his|him)\b/i, category: 'exclusionary', explanation: 'Gendered pronoun for the candidate.', suggestion: 'Use "you" or "they".' },
];

export function lintCriteria(text: string) {
  const flags: { text: string; category: (typeof CRITERIA_LEXICON)[number]['category']; explanation: string; suggestion: string }[] = [];
  for (const rule of CRITERIA_LEXICON) {
    const m = text.match(rule.re);
    if (m) flags.push({ text: m[0], category: rule.category, explanation: rule.explanation, suggestion: rule.suggestion });
  }
  return flags;
}
