# Customer Success KB

Self-feeding system: HubSpot tickets → Claude extracts Q&A → KB with dynamic categories.
Web interface with Next.js 15.

## Stack

- **Frontend/Backend**: Next.js 15 (App Router) + TypeScript
- **UI**: Tailwind CSS + lucide-react icons
- **DB**: SQLite via better-sqlite3 (`./data/kb.db`)
- **AI**: Switchable via `AI_PROVIDER` env var — Claude (@anthropic-ai/sdk, default) or Gemini (@google/generative-ai). Provider abstraction in `src/lib/ai/provider.ts`
- **HubSpot**: @hubspot/api-client (CRM tickets) + raw fetch for Conversations Inbox (thread search, reply, message fetching)
- **Gmail**: googleapis — OAuth2 per user, `users.drafts.create` for email draft generation. Tokens encrypted at rest (AES-256-GCM)
- **Auth**: bcryptjs + jose (JWT sessions), master credentials + per-user accounts
- **PDF**: pdf-parse for extracting text from uploaded PDF reports
- **Analytics**: Microsoft Clarity API client (`src/lib/clarity.ts`) for behavioral insights
- **Imports**: Google Docs (`src/lib/gdoc-importer.ts`, fetched as HTML to preserve links), Loom video transcripts (`src/lib/loom-fetcher.ts`)

## Setup

```bash
npm install
cp .env.example .env.local
# Edit .env.local with your keys
npm run dev   # → http://localhost:3000
npm test      # node:test + tsx; throwaway SQLite, mocked fetch, no keys needed (tests/setup.ts)
```

## Variables (.env.local)

AI_PROVIDER (claude|gemini), ANTHROPIC_API_KEY, GOOGLE_API_KEY, HUBSPOT_ACCESS_TOKEN, DATABASE_PATH, RECLUSTER_THRESHOLD, SYNC_LIMIT, AUTH_SECRET, MASTER_USERNAME, MASTER_PASSWORD, GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI, GMAIL_TOKEN_ENCRYPTION_KEY, NEXT_PUBLIC_HUBSPOT_HUB_ID, MCP_ACCESS_TOKEN, PRODUCT_FRUITS_API_TOKEN, KB_SYNC_INTERVAL_HOURS, WIDGET_REPORTS_ENABLED, REPORTS_FROM, WIDGET_REPORTS_ANCHOR, CALENDLY_API_TOKEN, CALENDLY_ORG, SLACK_ALERTS_WEBHOOK_URL

## UI: 5 tabs

1. **Dashboard** — Insights/prevention queue: ticket trends, customer drill-down, issue cards (auto-generated from recurring tickets), Clarity sync, exec summary
2. **Knowledge Base** — Search + category filters + expandable cards. Sub-tabs: Q&A, Articles, **Reference Docs** (Google Doc imports), **Video Guides** (Loom-derived process cards)
3. **Glossary** — Term management with auto-linking across Q&A, articles, and process cards
4. **Agent** — AI chat with KB context, PDF upload, star ratings, correction flow, email draft generation. Sub-tabs: Chat, Rules (behavioral cards)
5. **Pipeline** — Incremental/full sync + re-clustering + KB sync ("Scrape KB": Product Fruits API when `PRODUCT_FRUITS_API_TOKEN` is set, sitemap scraper as fallback; stale-article deletion via `source_id`), real-time SSE log

## Key features

- **Calendly integration**: Each user sets their Calendly URL in My Profile. Agent includes it when suggesting meetings, and it's embedded at the end of generated email drafts (after the articles section).
- **Email Draft Composer Modal**: "Email" button (mint-colored pill) on each agent response opens a composer modal with:
  - AI-generated subject + body (editable)
  - AI refinement bar — user types instructions (e.g., "make it shorter") and AI updates the draft in place
  - KB articles from the response are included as a "Helpful Resources" section
  - No sign-off/signature (the email client's own signature handles that)
  - Two destinations: **Save as Gmail Draft** (creates draft in user's Gmail via OAuth) or **Reply via HubSpot** (posts reply to a selected Conversations Inbox thread)
  - Clicking outside the modal does NOT close it (prevents accidental work loss)
- **HubSpot Conversations reply**: Thread picker searches the HubSpot Conversations Inbox (paginates through threads, filters to OPEN status, sorts by most recent activity, fetches sender details and preview). User selects a thread and replies with the drafted email. Uses `POST /conversations/v3/conversations/threads/{id}/messages`.
- **Compact action bar**: Agent responses show stars, collapsible reference count (refs toggle), email, and correct actions on a single row.
- **PDF upload**: Attach PDF reports to agent questions via paperclip button (max 10MB), parsed with pdf-parse.
- **Behavioral rules**: Global and category-scoped rules that guide agent behavior. Can be auto-suggested from correction feedback.
- **Process cards**: Step-by-step walkthroughs extracted from Loom training videos via `src/lib/ai/processCardExtractor.ts`.
- **Reference Docs**: Imported from Google Docs as HTML (preserves hyperlinks), sectioned and AI-summarized for agent context.
- **Issue Cards**: AI-clustered recurring customer issues surfaced on the dashboard (`src/lib/insights/issueCards.ts`), with URL pattern matching against Clarity behavioral data.
- **Customer drill-down**: `/api/dashboard/customer/[slug]` returns per-customer ticket history and exec summary.
- **Microsoft Clarity sync**: Pulls behavioral metrics into `clarity_metrics` table for correlation with tickets.
- **Embeddable widget**: `/embed/chat` route exposes a chat widget for external sites. Uses `HelpCircle` icon to signal a help/support context. Widget installations managed via the **Widget Installations** panel — each install gets a key, optional KB URL toggle, and rate-limited chat/ticket endpoints. Public origin derived from `GOOGLE_OAUTH_REDIRECT_URI` / forwarded headers for proxy scenarios.
- **Widget usage reports (DIS-234)**: Email report every 7, 30 and 90 days (exact windows of local days counted from `WIDGET_REPORTS_ANCHOR`), opted in per user in **My Profile → Email reports** (email, timezone, 3 toggles; masters can set them for anyone in Manage Users). Covers all installations: meetings booked/held, KB visits, emails sent, ratings, questions with resolved/follow-up, plus a CSV of every record. Builder `src/lib/widget-usage-report.ts`, hourly job `src/lib/widget-report-scheduler.ts` (on with `WIDGET_REPORTS_ENABLED=1`; `widget_report_sends` UNIQUE(user, length, period_end) keeps it idempotent), sender `src/lib/email/reports.ts`. Preview (master): `GET /api/widget-reports/preview?days=7[&format=csv]`, `POST` emails it to yourself only. **Send report now** (master, Manage Users): `POST /api/widget-reports/send` `{ userIds, days | from+to }` emails it right away to chosen users for the last 7/30/90 days or custom dates (max 92 days, in each recipient's timezone); it doesn't touch `widget_report_sends`, so the schedule is unaffected.
- **Widget visitor tracking**: the iframe sends an anonymous per-tab `sessionId` (sessionStorage) with every call, plus `userEmail`/`account` when the host page sets `data-user-email` / `data-account` on the widget.js tag; stored on `widget_questions`, `widget_ratings`, `widget_events`, `widget_article_clicks`. Calendly links handed out by the widget carry `utm_source=cs-widget`, `utm_medium=installation-<id>`, `utm_content=<session>`; `src/lib/widget-meetings.ts` reads them back from the Calendly API into `widget_meetings` (held = ended, active, not no-show). A KB article gets its own button under the answer only when the text doesn't link it already; clicks on either one go to `widget_article_clicks`. `app_meta.widget_tracking_v2_since` records when this tracking started. The report also names every record of a visit with the email the visitor typed in the widget (email form or follow-up request).
- **Our own tests in prod (DIS-636)**: `widget_questions.is_internal_test = 1` when the session id starts with `dis<issue>-` (scripts) or `cstest-` (the widget opened on a page with `?cs_test=1`; widget.js passes it to the iframe, `/embed/chat?…&cs_test=1` works too). Rule in `src/lib/widget-test.ts`, set on insert; past `dis<n>-` rows were marked once (`app_meta.widget_test_backfill`). The usage report (numbers, topics vs previous period, CSV) and the analytics panel leave them out, and the report notes "N internal test questions excluded". Rows are never deleted: unmark one to count it again. Every test in prod uses the prefix or the marker. Not filtered (yet): the gap queue, and ratings/clicks/events of a test session.
- **Widget follow-ups → HubSpot (DIS-234)**: a 1-star ("Not helpful") rating offers "Want us to follow up?" with an email field; `POST /api/widget/follow-up` sends the question, answer and feedback to support like the email form (shared helper `src/lib/widget-intake.ts`, so it becomes a HubSpot ticket and the n8n auto-responder sees it) and records a `follow_up_request` widget event. `src/lib/widget-tickets.ts` matches each widget email / follow-up request to its HubSpot ticket into `widget_hubspot_tickets` (HubSpot returns no id on the inbound-email path and rewrites the subject, so: EMAIL tickets created −2/+10 min around the email whose incoming email has the app's footer, picked by `Widget session:`, then `Visitor email:`, then closest time; CRM-path events carry `ticketId`), refreshes open ones hourly from the report job, and the report shows "Closed in 5 h" / "Open for 2 days" / "Not found" on each email and follow-up.
- **Questions needing follow-up (DIS-234)**: a widget question needs follow-up when it was rated Not helpful, the answer failed (`status = 'error'`), the agent said it had no documented guidance (`status = 'unanswered'`, detected by `src/lib/widget-gaps.ts` when the answer is stored; past rows backfilled once, `app_meta.widget_gap_backfill`), or an email/meeting followed in the same session within 24 h. Questions from before sessions existed take an email from the same `ip_hash` and installation within the hour. Every other question counts as answered (no "can't tell" bucket).
- **Widget gap queue (DIS-234)**: Dashboard section "Questions the widget couldn't answer" (`src/components/WidgetGapQueue.tsx`, `GET/POST /api/widget-gaps`). Lists `status = 'unanswered'` widget questions from the last 90 days grouped by `question_norm`, with count, sites, KB topic and whether the visitor emailed support. Each gap shows what the visitor asked right before and **See the chat** opens the latest 3 conversations (same session, 2 h; `Repository.getWidgetGapOccurrences`). **Answer it** lets CS rewrite the question so it stands alone and creates a Q&A (on a local ticket `hubspot_id = 'widget-gap-…'`, category of the closest Q&A) that the agent uses right away; **Dismiss** hides it. Reviews live in `widget_gap_reviews`; a newer unanswered question with the same text reopens it. The usage report links here (`/?tab=dashboard`) and shows "What people asked about": questions per KB topic (`Repository.topCategoryOf`, a vote of the 5 closest Q&A, no AI) vs the previous period, with % answered.
- **Widget "send to support" draft (DIS-234)**: when the answer is a gap (`done` event carries `gap: true`), the widget shows a ready-made message to support (question + the previous question) with a one-click **Send to support** (email field only when the visitor's email isn't known; remembered per tab). It posts to `/api/widget/follow-up` with `reason: "no_answer"` (ticket subject `Help request: …`); both follow-up reasons add the earlier questions of the chat to the ticket from the stored exchange.
- **Feature Tour System**: Guided tours for new user-facing features (`src/components/TourEngine.tsx`, `src/lib/tours.ts`), tracked in `tour_completions` table.
- **"What's New" modal**: Highlights recent updates on login.
- **User profile management**: Each user sets Calendly URL, Gmail connection, and other preferences in My Profile.

## Jobs and state (DIS-412)

- **One registry for "is a job running?"**: `src/lib/locks.ts`, kept on `global` like the DB handle. A module-level variable is NOT shared between `instrumentation` (scheduled jobs) and the API routes, so never guard a job with a module `let`. Names: `pipeline`, `kb-sync`, `widget-reports`, `db-clear`.
- **KB sync**: one run at a time for cron, `/api/kb/sync` and the Pipeline button. A caller that finds a run in progress shares it, except a real sync that finds a dry run: it waits and then runs. The last real run is in `app_meta.kb_sync_last`.
- **Re-cluster**: the new taxonomy is computed first and applied in one transaction (`Repository.applyTaxonomy`); a failure changes nothing. Categories are matched by name and a category is never deleted while a Q&A or a behavioral rule uses it, so category-scoped rules keep their category. A rule with `scope = 'category'` and no category shows "needs a category" in Rules, and one whose category has no Q&A left (renamed or dropped by a re-cluster) shows "category has no Q&A"; neither is applied until someone picks a category.
- **Widget report sends**: identified by (user, length, local end date `period_end_date`), not by the instant. A row in `sending` for more than 15 minutes (process restarted mid-send) is retried like a failure, so after a restart a report can arrive twice; it is never lost silently. Three failed attempts, an interrupted send with no attempts left, and missing SendGrid config are logged as `ERROR` and show in `/api/status`. With `WIDGET_REPORTS_ENABLED` off and users who have reports on, the app logs `ERROR` and posts to Slack (`SLACK_ALERTS_WEBHOOK_URL`, incoming webhook, `src/lib/alerts/slack.ts`) at most once per UTC day (`app_meta.widget_reports_off_alert`), checked hourly (DIS-636).
- **Sessions**: `requireAuth` checks that the user still exists and takes the role from `users`; the cookie alone (7-day JWT) is not enough. Every route that changes data calls `requireAuth` or `requireUser`.
- **Clear DB**: master only, refused while a job runs. Deletes tickets, Q&A and categories; keeps categories a rule points to, reopens widget gaps whose answer was deleted, rebuilds FTS.
- **Widget follow-up / email form**: one send per (exchange, reason) for follow-ups (checked against `widget_events`), and identical email-form submissions within 30 s are sent once (`src/lib/dedupe.ts`).
- **Pipeline cursor**: `sync_state.last_sync_at` is the time the tickets were fetched minus 5 minutes of overlap, not the end of the run.
- **Tour**: `background-jobs-v1` (admins, after the gap queue tour) shows the status box on the Pipeline tab.

## Database tables

tickets, qa_pairs, categories, qa_category_map, sync_state, terms, term_qa_map, kb_articles (with `source_id` for dedup), term_article_map, correction_logs, behavioral_cards, ref_docs, ref_doc_sections, process_cards, term_process_card_map, users, conversations, messages, message_ratings, tour_completions, widget_installations, widget_ratings, widget_rate_events, widget_events, widget_questions, widget_article_clicks, widget_meetings, calendly_events_seen, widget_report_sends, widget_hubspot_tickets, widget_gap_reviews, app_meta, gmail_tokens, clarity_metrics, insight_cache

## Key API routes

**Agent**: `POST /api/agent/chat`, `POST /api/agent/correct`
**Email draft**: `POST /api/agent/email-draft`, `POST /api/agent/email-draft/refine`, `POST /api/agent/email-draft/gmail`, `GET /api/agent/email-draft/hubspot-threads?q=...`, `POST /api/agent/email-draft/hubspot-reply`
**Dashboard/Insights**: `GET /api/dashboard/insights`, `GET /api/dashboard/customer/[slug]`, `POST /api/dashboard/clarity/sync`
**KB content**: `/api/qa`, `/api/articles`, `/api/ref-docs`, `/api/process-cards`, `/api/behavioral-cards`, `/api/terms`, `/api/kb`, `/api/search`, `/api/stats`
**Pipeline**: `GET /api/pipeline` (SSE)
**KB sync (machine, `x-api-key` = N8N_API_KEY)**: `POST /api/kb/sync` `{ dryRun? }` — incremental sync from the Product Fruits KB API (`src/lib/productFruits.ts`); also scheduled every `KB_SYNC_INTERVAL_HOURS` (default 6) by `src/instrumentation-node.ts` in production
**Conversations**: `/api/conversations`, `/api/conversations/[id]`, `/api/messages`
**Auth/User**: `/api/auth/*`, `/api/tours`, `/api/db`
**Status (session cookie or `x-api-key` = N8N_API_KEY)**: `GET /api/status` — commit being served (`GIT_SHA`, set at image build), schema applied, jobs running, last pipeline run / KB sync / widget report tick, failed or stuck report sends, `warnings`. No customer data. Use it to verify a deploy and to check the background jobs instead of reading container logs.
**Widget (public)**: `/api/widget/config`, `/api/widget/chat`, `/api/widget/rate`, `/api/widget/ticket`, `/api/widget/follow-up`
**Widget admin**: `/api/widget-installations`, `/api/widget-installations/[id]`, `/api/widget-reports/preview`, `/api/widget-reports/send` (master), `/api/widget-gaps`
**MCP (public, token auth)**: `/api/mcp`

## MCP server (connect Claude to the KB)

`src/app/api/mcp/route.ts` is a remote MCP server (Streamable HTTP, stateless). It exposes the KB as read-only tools: `search_knowledge_base`, `search_qa`, `search_articles`, `get_article`, `lookup_glossary`, `search_reference_docs`, `search_video_guides`, `get_agent_rules`, `list_categories`. Retrieval and formatting live in `src/lib/kb/retrieval.ts` and mirror the in-app agent's context.

- Auth uses `MCP_ACCESS_TOKEN`, sent as `Authorization: Bearer <token>` or `?key=<token>`.
- **claude.ai / Desktop / mobile**: go to Settings → Connectors → Add custom connector and use the URL `https://<host>/api/mcp?key=<MCP_ACCESS_TOKEN>`.
- **Claude Code**: `claude mcp add --transport http cs-kb https://<host>/api/mcp --header "Authorization: Bearer <MCP_ACCESS_TOKEN>"`
