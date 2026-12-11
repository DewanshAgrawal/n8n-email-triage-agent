// Routing test: runs the real workflow in a local n8n with the AI agent's answer and every
// outside service (Gmail, Slack, data tables) pinned, then checks which branch actually ran.
// It tests the structured-output -> Switch -> branch wiring, NOT how well the model classifies
// (that is what the in-n8n evaluation is for).
//
// Usage: N8N_URL=http://127.0.0.1:5678 N8N_EMAIL=... N8N_PASSWORD=... node tests/routing_test.js
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const { parse } = require(process.env.FLATTED || 'flatted');

const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.N8N_URL || 'http://127.0.0.1:5678';
const SIDE_EFFECTS = ['Log decision', 'Add to CRM', 'Alert sales', 'Mark important', 'Alert finance', 'Move to spam',
  'Ask a human', 'Escalate complaint', 'Approve reply in Slack', 'Send reply', 'Flag for manual reply', 'Score category'];
const EXPECTED = {
  support: ['Approve reply in Slack', 'Log decision'],
  complaint: ['Escalate complaint', 'Approve reply in Slack', 'Log decision'],
  sales_lead: ['Add to CRM', 'Alert sales', 'Log decision'],
  invoice: ['Mark important', 'Alert finance', 'Log decision'],
  spam: ['Move to spam', 'Log decision'],
  unclear: ['Ask a human', 'Log decision'],
};

function csv(file) {  // small CSV reader for quoted fields
  const rows = []; let row = [], cur = '', q = false; const s = fs.readFileSync(file, 'utf8');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...rest] = rows; return rest.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

function pinned(wf, email, category, approved) {
  const w = JSON.parse(JSON.stringify(wf));
  w.nodes = w.nodes.filter(n => n.name !== 'Eval dataset row');
  delete w.connections['Eval dataset row'];
  const pin = Object.fromEntries(SIDE_EFFECTS.map(n => [n, [{ json: { ok: true } }]]));
  pin['New email'] = [{ json: { id: email.email_id, from: { value: [{ address: email.from_email, name: email.from_name }] }, subject: email.subject, text: email.body } }];
  pin['Triage agent'] = [{ json: { output: { category, urgency: 'medium', summary: email.subject, customer_name: email.from_name,
    company: '', lead_score: category === 'sales_lead' ? 80 : 0, draft_reply: ['support', 'complaint'].includes(category) ? 'Thanks, here is how to fix it.' : '', reasoning: 'test' } } }];
  pin['Approve reply in Slack'] = [{ json: { data: { approved } } }];
  w.pinData = pin;
  return w;
}

(async () => {
  const wf = JSON.parse(fs.readFileSync(process.env.WF || path.join(ROOT, 'workflows/email-triage.json')));
  const emails = csv(path.join(ROOT, 'data/eval_emails.csv'));
  const cases = [];
  for (const e of emails) {
    if (['support', 'complaint'].includes(e.expected_category)) { cases.push([e, e.expected_category, true]); cases.push([e, e.expected_category, false]); }
    else cases.push([e, e.expected_category, null]);
  }
  cases.push([{ ...emails[0], email_id: 'test-unclear', subject: 'Model returned an unknown category' }, 'other', null]);

  const b = await chromium.launch(); const p = await (await b.newContext()).newPage();
  await p.request.post(BASE + '/rest/login', { data: { emailOrLdapLoginId: process.env.N8N_EMAIL, password: process.env.N8N_PASSWORD } });
  let passed = 0; const lines = [];
  for (const [email, category, approved] of cases) {
    const w = pinned(wf, email, category, approved);
    // n8n only uses pinned data that is saved on the workflow, so each case gets its own copy.
    const id = (await (await p.request.post(BASE + '/rest/workflows', { data: { ...w, active: false } })).json()).data.id;
    const run = await (await p.request.post(`${BASE}/rest/workflows/${id}/run`, { data: { workflowData: { ...w, id }, triggerToStartFrom: { name: 'New email' } } })).json();
    let ex;
    for (let i = 0; i < 60; i++) {
      await p.waitForTimeout(250);
      const r = (await (await p.request.get(`${BASE}/rest/executions/${run.data.executionId}`)).json()).data;
      if (r && !['running', 'new', 'waiting'].includes(r.status)) { ex = r; break; }
    }
    if (process.env.DEBUG) { const d = parse(ex.data).resultData; console.log(ex.status, JSON.stringify(d.error || {}).slice(0, 400), Object.keys(d.runData)); }
    await p.request.post(`${BASE}/rest/workflows/${id}/archive`).catch(() => {});
    await p.request.delete(`${BASE}/rest/workflows/${id}`).catch(() => {});
    const ran = Object.keys(parse(ex.data).resultData.runData).filter(n => SIDE_EFFECTS.includes(n)).sort();
    const branch = category in EXPECTED ? category : 'unclear';
    const want = [...EXPECTED[branch]];
    if (approved === true) want.push('Send reply');
    if (approved === false) want.push('Flag for manual reply');
    want.sort();
    const ok = ex.status === 'success' && JSON.stringify(ran) === JSON.stringify(want);
    passed += ok;
    lines.push(`${ok ? 'PASS' : 'FAIL'}  ${email.email_id.padEnd(12)} ${category.padEnd(10)} ${approved === null ? '' : approved ? 'approved ' : 'rejected '}-> ${ran.join(', ')}${ok ? '' : `   (expected ${want.join(', ')})`}`);
  }
  await b.close();
  const summary = `\n${passed}/${cases.length} routing cases passed`;
  console.log(lines.join('\n') + summary);
  process.exit(passed === cases.length ? 0 : 1);
})();
