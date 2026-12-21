import { localDate } from "./setup";
import test from "node:test";
import assert from "node:assert/strict";
import { getDb } from "@/lib/db/index";
import { Repository } from "@/lib/db/repository";
import { readWidgetContext } from "@/lib/widget-auth";
import { isInternalTestSession, WIDGET_TEST_SESSION_PREFIX } from "@/lib/widget-test";
import { buildWidgetUsageReport, trailingPeriod } from "@/lib/widget-usage-report";
import { alertIfReportsOff, REPORTS_OFF_ALERT_KEY } from "@/lib/widget-report-scheduler";

process.env.WIDGET_REPORTS_ANCHOR = localDate("America/Los_Angeles", -7);

const db = getDb();
const repo = new Repository(db);
const installation = repo.createWidgetInstallation({ key: "k-internal", name: "Test site", allowed_origins: ["*"] });

let n = 0;
function ask(question: string, sessionId: string | null): number {
  const ctx = readWidgetContext({ sessionId: sessionId ?? undefined });
  return repo.insertWidgetQuestion({
    installation_id: installation.id, exchange_id: `ex-${++n}`, question, answer: "An answer.", articles: [], ip_hash: "ip",
  }, ctx)!;
}
const flag = (id: number) => (db.prepare("SELECT is_internal_test FROM widget_questions WHERE id = ?").get(id) as { is_internal_test: number }).is_internal_test;

test("the test session rule: script prefixes and the widget's test mode, nothing else", () => {
  for (const s of ["dis616-r2-03", "dis999-abc", "cstest-1b2c3d4e-0000-4000-8000-000000000000"]) assert.equal(isInternalTestSession(s), true, s);
  for (const s of [null, "", "1b2c3d4e-0000-4000-8000-000000000000", "dis-616", "display-1", "discovered-1", "xdis616-a", "DIS616-a"]) {
    assert.equal(isInternalTestSession(s), false, String(s));
  }
  // The widget's test session id is still a valid session id for the server
  const id = `${WIDGET_TEST_SESSION_PREFIX}${crypto.randomUUID()}`;
  assert.equal(readWidgetContext({ sessionId: id }).session_id, id);
});

test("questions are marked on insert by their session, and left out of the report with a note", () => {
  db.exec("DELETE FROM widget_questions");
  const real = ask("How do I reset my password?", "1b2c3d4e-0000-4000-8000-000000000001");
  const anonymous = ask("Where are my invoices?", null);
  const script = ask("Zebratest scripted question?", "dis999-run1");
  const manual = ask("Zebratest manual question?", `cstest-${crypto.randomUUID()}`);
  assert.deepEqual([real, anonymous, script, manual].map(flag), [0, 0, 1, 1]);

  const period = trailingPeriod(7, "America/Los_Angeles", Date.now() + 86_400_000);
  const records = repo.getWidgetReportRecords(period.start, period.end);
  assert.deepEqual(records.questions.map((q) => q.id), [real, anonymous]);
  assert.equal(records.internalTestQuestions, 2);

  const report = buildWidgetUsageReport(repo, period);
  assert.equal(report.summary.questions, 2);
  assert.match(report.html, /2 internal test questions excluded\./);
  assert.doesNotMatch(report.html + report.csv, /Zebratest/);
  assert.match(report.csv, /reset my password/);
});

test("a report without tests says nothing about them", () => {
  db.exec("DELETE FROM widget_questions");
  ask("How do I reset my password?", "1b2c3d4e-0000-4000-8000-000000000002");
  const report = buildWidgetUsageReport(repo, trailingPeriod(7, "America/Los_Angeles", Date.now() + 86_400_000));
  assert.doesNotMatch(report.html, /internal test/);
});

test("the analytics panel and the previous-period topics leave tests out", () => {
  db.exec("DELETE FROM widget_questions");
  ask("How do I reset my password?", "1b2c3d4e-0000-4000-8000-000000000003");
  ask("How do I reset my password?", "dis999-run2");
  ask("How do I reset my password?", "cstest-abcdef12");
  ask("Zebratest only from tests?", "dis999-run2");
  const since = Math.floor(Date.now() / 1000) - 86400;

  const top = repo.getTopWidgetQuestions(installation.id, since, 10);
  assert.deepEqual(top.map((t) => [t.sample_question, t.count]), [["How do I reset my password?", 1]]);
  const volume = repo.getWidgetVolumeByDay(installation.id, 2);
  assert.equal(volume.reduce((s, d) => s + d.questions, 0), 1);
  assert.deepEqual(repo.listWidgetQuestionTexts(since, since + 2 * 86400), ["How do I reset my password?"]);
});

test("a test question still gets its chat context (the widget keeps working in test mode)", () => {
  db.exec("DELETE FROM widget_questions");
  ask("First test question?", "dis999-ctx");
  ask("Second test question?", "dis999-ctx");
  const ctx = repo.getWidgetExchangeContext(installation.id, `ex-${n}`);
  assert.equal(ctx?.earlier.length, 1);
});

// ─── Daily Slack alert while reports are off (DIS-636) ──────────────────────

const slackPosts: string[] = [];
let slackStatus = 200;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "hooks.slack.test") {
    slackPosts.push((JSON.parse(String(init?.body)) as { text: string }).text);
    return new Response(slackStatus === 200 ? "ok" : "no_service", { status: slackStatus });
  }
  return realFetch(input, init);
};

async function quietly<T>(fn: () => Promise<T>): Promise<{ result: T; errors: string[] }> {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(" ")); };
  try { return { result: await fn(), errors }; } finally { console.error = original; }
}

const admin = repo.getUserByUsername("admin")!;
const DAY1 = Date.UTC(2026, 11, 21, 15);
const DAY1_LATER = Date.UTC(2026, 11, 21, 23);
const DAY2 = Date.UTC(2026, 11, 22, 1);

function resetAlert(recipients: boolean) {
  db.prepare("DELETE FROM app_meta WHERE key = ?").run(REPORTS_OFF_ALERT_KEY);
  repo.updateUserProfile(admin.id, { email: "owner@example.com", report_7d: recipients });
  slackPosts.length = 0;
  slackStatus = 200;
  process.env.SLACK_ALERTS_WEBHOOK_URL = "https://hooks.slack.test/services/T/B/x";
}

test("reports off with recipients: one Slack alert and one ERROR per day, also across restarts", async () => {
  resetAlert(true);
  const first = await quietly(() => alertIfReportsOff(DAY1));
  assert.equal(first.result, "alerted");
  assert.ok(first.errors.some((e) => e.includes("ERROR") && e.includes("1 user(s)")));
  assert.equal(slackPosts.length, 1);
  assert.match(slackPosts[0], /WIDGET_REPORTS_ENABLED/);

  // Hourly checks the same day, and a restart (state is in app_meta, not in memory)
  const later = await quietly(() => alertIfReportsOff(DAY1_LATER));
  assert.equal(later.result, "already_alerted");
  assert.equal(later.errors.length, 0);
  assert.equal(slackPosts.length, 1);

  assert.equal((await quietly(() => alertIfReportsOff(DAY2))).result, "alerted");
  assert.equal(slackPosts.length, 2);
});

test("reports off with nobody waiting: no alert", async () => {
  resetAlert(false);
  assert.equal(await alertIfReportsOff(DAY1), "no_recipients");
  assert.equal(slackPosts.length, 0);
});

test("a failed Slack post is retried on the next check", async () => {
  resetAlert(true);
  slackStatus = 500;
  assert.equal((await quietly(() => alertIfReportsOff(DAY1))).result, "failed");
  slackStatus = 200;
  assert.equal((await quietly(() => alertIfReportsOff(DAY1_LATER))).result, "alerted");
  assert.equal(slackPosts.length, 2);
});

test("without the webhook the alert is only the ERROR line, still once a day", async () => {
  resetAlert(true);
  delete process.env.SLACK_ALERTS_WEBHOOK_URL;
  const first = await quietly(() => alertIfReportsOff(DAY1));
  assert.equal(first.result, "logged_only");
  assert.ok(first.errors.some((e) => e.includes("SLACK_ALERTS_WEBHOOK_URL is not set")));
  assert.equal((await quietly(() => alertIfReportsOff(DAY1_LATER))).result, "already_alerted");
  assert.equal(slackPosts.length, 0);
});
