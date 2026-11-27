# Product walkthrough (about 10 minutes)

Run `npm install && npm run dev` and open http://localhost:5173. Everything you see is fictional demo data.

## 1. Candidate: apply (2 min)
1. **Careers site.** Search "support". Each role shows pay range, work arrangement, and a plain statement of how AI is used.
2. **Apply.** Submit the empty form once to see the accessible error summary. Fill in name, email and time zone, paste a short resume, answer the questions, optionally ask for an adjustment and tick "review without AI". Acknowledge the privacy and AI notices (their versions are recorded).
3. **Confirmation and status page.** Open the private status link. You can ask a question, request an adjustment, switch AI summaries off, request your data, or withdraw. Try sending "Can I have captions?" — it goes to a person, not a bot.

## 2. Recruiter: review and decide (3 min)
Sign in as **Riley Recruiter**.
1. **Tasks** show overdue first responses, a restricted adjustment request, and a possible duplicate.
2. Open **Senior Backend Engineer**. The kanban has no drag-to-reject; stage changes happen on the profile.
3. Open **Lee Chen**. The evidence summary is labelled AI-assisted, quotes the resume for every claim, lists gaps, and warns that the resume contained hidden instructions that were ignored.
4. Open **Jordan Rivera**. Generate a summary, mark it accurate, then record a decision: choose "Move to screening", write a reason, tick evidence. The candidate update appears as a draft; edit and approve it. Expand "Show full decision record".
5. Open **Sam Okafor** to see interview times stored once and shown in both the interviewer's and candidate's zones.

## 3. Hiring manager (2 min)
Sign in as **Morgan Manager**. Open **Accounts Payable Analyst** → Edit or draft with AI. Type notes including "digital native, culture fit" and draft: the assistant removes and flags them. Save the draft; approval is blocked while flagged wording remains unless you document a job-related justification. Draft and approve an interview kit from the approved competencies.

## 4. Interviewer (1 min)
Sign in as **Ivan Interviewer** → My interviews → open Sam's interview. Structured questions, anchored 1–4 rubric with "not assessed", evidence per competency. Others' feedback is hidden until you submit. Try writing "strong accent" in evidence and submitting.

## 5. Governance (2 min)
- **Ada Admin**: Admin → AI register (use cases, model and prompt versions with hashes, per-use-case acceptance rates, evaluation runs), Audit log (verify chain, export package), Retention (run sweep), Jurisdictions (example policies flagged for counsel review), Integrations (all adapters mocked; outbox shows every email).
- **Casey Compliance**: Data requests, incidents, governance summary (never claims compliance).
- **Avery Analyst**: Analytics with suppressed small cells and an AI explanation of bottlenecks.
- **Rowan Other-Tenant**: a second organisation that sees none of Northwind's data.
