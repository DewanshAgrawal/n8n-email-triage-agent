# 📬 Email triage agent (n8n)

An n8n workflow that reads every new email, lets an AI agent decide what it is, and routes it to the right place. Replies to customers only go out after a human approves them in Slack.

![Workflow canvas](docs/triage-canvas.png)

## The core idea: structured output instead of a Code node

The usual way to route on an LLM's answer is to ask for JSON, parse it in a Code node, then branch. Here the **Triage agent** is connected to a **Structured Output Parser**, so it *must* answer in this exact shape:

```json
{
  "category": "support | complaint | sales_lead | invoice | spam",
  "urgency": "low | medium | high",
  "summary": "one sentence: who wants what",
  "customer_name": "...",
  "company": "...",
  "lead_score": 0,
  "draft_reply": "...",
  "reasoning": "why this category"
}
```

Because the output is guaranteed, the **Route by category** Switch branches directly on `{{ $json.output.category }}`. There's no Code node anywhere in the routing, nothing to maintain, and a fallback branch ("unclear") catches anything unexpected.

The agent is still agentic. Before deciding, it can call two tools:
- **sender_history:** has this person written before, and about what? A repeat complaint is more urgent.
- **knowledge_base:** help articles to ground support replies, so it doesn't invent refunds or dates.

## What happens to each email

| Category | What the workflow does |
|---|---|
| **support** | The draft reply goes to Slack (#support-approvals) with **Send reply** / **I'll handle it** buttons. Gmail replies only if approved. Otherwise Slack flags it for a manual reply. |
| **complaint** | An urgent alert goes to #escalations first, then the same approval flow. |
| **sales_lead** | Added to the `crm_leads` table with a 0-100 lead score, plus an alert in #sales. |
| **invoice** | Marked important in Gmail, plus an alert in #finance. |
| **spam** | Moved to spam. |
| *anything else* | #email-triage asks a human to look. |

Every decision (category, urgency, summary, reasoning) is also logged to the `triage_log` table, which doubles as the sender history. A separate **error workflow** posts to #alerts with a link to the failed execution, and the agent retries up to 3 times before failing.

## Testing

**1. Routing test (run here, all passing).** [`tests/routing_test.js`](tests/routing_test.js) runs the real workflow in a local n8n 2.50 instance for all 30 test emails. Both approval answers are tried for support and complaint emails, plus one unknown category, for 43 cases in total. The agent's answer and every outside service (Gmail, Slack, data tables) are pinned, so the run checks which branch actually executes. Result: **43/43 passed** ([full log](docs/routing-test-results.txt)). To check that the test can actually fail, I swapped two Switch outputs on purpose, and it caught all 12 misrouted cases.

This proves the wiring. It does **not** measure how well the model classifies.

**2. Classification eval (built in, run it with your own key).** The workflow has n8n's native evaluation built in. The **Eval dataset row** trigger feeds the 30 labelled emails in [`data/eval_emails.csv`](data/eval_emails.csv) through the same agent. **Running an eval?** sends them to **Score category** (a categorization metric) instead of Gmail and Slack, so an eval never emails anyone. Open the **Evaluations** tab in n8n and run it to get the accuracy. The set includes deliberately tricky cases: phishing that mentions an invoice (spam), an angry refund demand (complaint) and an existing customer asking to add seats (sales lead).

**3. CI.** [`tests/test_structure.py`](tests/test_structure.py) checks that the schema's categories, the Switch rules and the eval set all agree, and that there's no Code node. [`scripts/check_workflow.py`](scripts/check_workflow.py) checks the JSON for credentials, personal data and broken connections.

## Run it

```bash
docker compose up -d     # n8n on http://localhost:8678
```

1. **Import** `workflows/email-triage.json` and `workflows/email-triage-errors.json`.
2. **Create the data tables** (Overview > Data tables). Use *Import CSV* for the two that come with data:

| Table | Columns |
|---|---|
| `triage_log` | from_email, subject, category, urgency, summary, reasoning (all string) |
| `crm_leads` | name, company, email, summary (string), lead_score (number) |
| `kb_articles` | import [`data/kb_articles.csv`](data/kb_articles.csv) (title, keywords, content) |
| `triage_eval` | import [`data/eval_emails.csv`](data/eval_emails.csv), then pick it in **Eval dataset row** |

3. **Add credentials:** Gmail OAuth2, Slack (a bot token with `chat:write`, invited to the channels), and OpenRouter.
4. **Slack channels:** the nodes post to #support-approvals, #escalations, #sales, #finance, #email-triage and #alerts. Create them or change the names in the nodes.
5. In the main workflow's **Settings**, set **Error workflow** to "Email triage: error alerts". Then activate both.

The knowledge base and eval emails are for a made-up SaaS company, "Northwind Cloud". Swap in your own articles to use it for real.

## Repository layout

```
workflows/email-triage.json         the triage agent and routing
workflows/email-triage-errors.json  Slack alert when anything fails
data/eval_emails.csv                30 labelled test emails (6 per category)
data/kb_articles.csv                10 help articles for the knowledge base tool
scripts/build_workflows.py          generates both workflows
scripts/check_workflow.py           secret and connection checks
tests/routing_test.js               end-to-end routing test against a local n8n
tests/test_structure.py             schema / Switch / eval-set consistency (CI)
docs/                               canvas screenshot and routing test log
```
