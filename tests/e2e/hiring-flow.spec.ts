import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.describe.configure({ mode: 'serial' });

const CANDIDATE = { name: 'Morgan E2E Tester (DEMO)', email: 'e2e.tester@demo.invalid' };
let statusUrl = '';

async function signIn(page: Page, name: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

test('candidate finds a role and applies with consent, AI disclosure and an adjustment request', async ({ page }) => {
  await page.goto('/careers');
  await expect(page.getByRole('heading', { name: /Open roles/ })).toBeVisible();
  await page.getByLabel('Search roles').fill('support');
  await page.getByRole('link', { name: /Customer Support Specialist/ }).click();
  await expect(page.getByText(/People make every decision/)).toBeVisible();
  await page.getByRole('link', { name: 'Apply for this role' }).click();

  // Submitting empty shows an accessible error summary.
  await page.getByRole('button', { name: 'Submit application' }).click();
  await expect(page.getByRole('heading', { name: 'Please fix the following' })).toBeVisible();

  await page.getByLabel('Full name (required)').fill(CANDIDATE.name);
  await page.getByLabel(/^Email/).fill(CANDIDATE.email);
  await page.locator('#timezone').selectOption('Europe/London');
  await page.getByLabel('Or paste your resume text').fill('Support Specialist\n- Handled 60 customer chats a day with a 95% satisfaction score.\n- Wrote help-centre articles about billing.\n- Escalated product bugs with clear reproduction steps.');
  for (const ta of await page.locator('fieldset:has(legend:text("Questions about the role")) textarea').all())
    await ta.fill('I resolved a billing dispute over chat by explaining the invoice line by line and following up the next day.');
  await page.getByLabel('Adjustment request (optional)').fill('Please provide captions for any video interview.');
  await page.locator('#privacy').check();
  await page.locator('#ai').check();
  await page.getByRole('button', { name: 'Submit application' }).click();

  await expect(page.getByRole('heading', { name: 'Application received' })).toBeVisible();
  statusUrl = (await page.getByRole('link', { name: 'Open my status page' }).getAttribute('href'))!;
  expect(statusUrl).toMatch(/^\/status\//);
  await page.goto(statusUrl);
  await expect(page.getByRole('heading', { name: /Status: Received/ })).toBeVisible();
  await expect(page.getByText(/We received your application/)).toBeVisible();
});

test('recruiter records a human decision with reason and evidence, then approves the candidate message', async ({ page }) => {
  await signIn(page, 'Riley Recruiter');
  await page.getByRole('link', { name: 'Customer Support Specialist' }).last().click();
  await page.getByRole('link', { name: new RegExp(CANDIDATE.name.replace(/[()]/g, '.')) }).click();
  await expect(page.getByRole('heading', { name: new RegExp('Morgan E2E Tester') })).toBeVisible();
  await expect(page.locator('.badge', { hasText: 'Adjustment requested' })).toBeVisible();

  // The decision button stays disabled until a reason and evidence are given.
  await page.getByLabel('Move to screening').check();
  await expect(page.getByRole('button', { name: 'Record decision' })).toBeDisabled();
  await page.getByLabel(/^Reason/).fill('Answers show chat-based support experience with clear follow-up.');
  await page.getByRole('checkbox', { name: 'Resume' }).check();
  await page.getByRole('button', { name: 'Record decision' }).click();
  await expect(page.getByText('Decision recorded.', { exact: false })).toBeVisible();
  await expect(page.getByText(/advance.*applied → screening by Riley/)).toBeVisible();

  // The status-update draft waits for approval; nothing was sent automatically.
  await page.getByRole('button', { name: 'Approve and send' }).first().click();
  await expect(page.getByText('Approved and sent.')).toBeVisible();

  await page.goto(statusUrl);
  await expect(page.getByRole('heading', { name: /Status: Under review/ })).toBeVisible();
  await expect(page.getByText(/Your application status is now/)).toBeVisible();
});

test('recruiter moves to interviews and offers times; candidate books in their own time zone', async ({ page }) => {
  await signIn(page, 'Riley Recruiter');
  await page.getByRole('link', { name: 'Customer Support Specialist' }).last().click();
  await page.getByRole('link', { name: /Morgan E2E Tester/ }).click();
  await page.getByLabel('Move to interviews').check();
  await page.getByLabel(/^Reason/).fill('Screen call confirmed billing support experience and clear writing.');
  await page.getByLabel('Additional note (optional)').fill('Screen notes: 20 minute call, discussed escalation process.');
  await page.getByRole('button', { name: 'Record decision' }).click();
  await expect(page.getByText('Decision recorded.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Approve and send' }).first().click();
  await expect(page.getByText('Approved and sent.')).toBeVisible();

  await page.getByRole('button', { name: 'Propose interview times' }).click();
  await page.getByLabel('Interview stage').selectOption({ label: 'Structured interview' });
  const ivan = await page.locator('#iv-who option', { hasText: 'Ivan' }).getAttribute('value');
  await page.getByLabel('Interviewer').selectOption(ivan!);
  await page.getByRole('button', { name: 'Offer times' }).click();
  await expect(page.getByText(/Times offered to the candidate/)).toBeVisible();

  await page.goto(statusUrl);
  await expect(page.getByText('Choose a time that works for you')).toBeVisible();
  const first = page.locator('fieldset .list-plain button').first();
  const label = (await first.textContent())!;
  expect(label).toMatch(/GMT|BST|London/); // shown in the candidate's zone
  await first.click();
  await expect(page.getByText(/Interview booked/)).toBeVisible();
  await expect(page.getByText(/Booked:/)).toBeVisible();
});

test('interviewer submits structured feedback against the anchored rubric', async ({ page }) => {
  await signIn(page, 'Ivan Interviewer');
  await page.goto('/interviewer');
  await page.getByRole('link', { name: /Customer Support Specialist/ }).last().click();
  await expect(page.getByText(/Other interviewers’ feedback is hidden until you submit yours/)).toBeVisible();
  // Submitting without ratings is refused.
  await page.getByRole('button', { name: 'Submit feedback' }).click();
  await expect(page.getByText(/Rate every competency/)).toBeVisible();
  const sets = page.locator('section:has(#r-h) fieldset');
  const n = await sets.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    await sets.nth(i).locator('input[type=radio]').nth(2).check();
    await sets.nth(i).locator('textarea').fill('Explained how they de-escalated an upset customer and confirmed the fix with them afterwards.');
  }
  await page.getByRole('button', { name: 'Submit feedback' }).click();
  await expect(page.getByText(/Submitted .* Contact the recruiter to amend/)).toBeVisible();
});

test('admin verifies the audit chain and exports the audit package', async ({ page }) => {
  await signIn(page, 'Ada Admin');
  await page.goto('/admin#audit');
  await page.getByRole('tab', { name: 'Audit log' }).click();
  await page.getByRole('button', { name: 'Verify hash chain' }).click();
  await expect(page.getByText(/Chain intact/)).toBeVisible();
  await expect(page.locator('td.mono', { hasText: 'application.advance' }).first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Export audit package/ }).click()]);
  const pkg = JSON.parse(readFileSync((await download.path())!, 'utf8'));
  expect(pkg.package_sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(Array.isArray(pkg.audit_events)).toBe(true);
  expect(pkg.audit_events.some((e: any) => e.action === 'feedback.submitted')).toBe(true);
  expect(JSON.stringify(pkg)).not.toContain('e2e.tester@demo.invalid');
});

test('other-tenant staff cannot open this tenant’s application', async ({ page, request }) => {
  await signIn(page, 'Rowan Other-Tenant');
  const res = await page.request.get('/api/requisitions');
  expect(await res.json()).toEqual([]);
  await page.goto('/careers?org=northwind-demo');
  await expect(page.getByRole('heading', { name: /Open roles/ })).toBeVisible();
  void request;
});
