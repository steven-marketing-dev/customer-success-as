/**
 * Ops alerts to Slack through an incoming webhook (DIS-636). SLACK_ALERTS_WEBHOOK_URL is the
 * webhook URL; without it nothing is posted and callers log the alert instead.
 */

export function isSlackAlertConfigured(): boolean {
  return !!process.env.SLACK_ALERTS_WEBHOOK_URL;
}

/** Posts `text` to the alerts channel. Never throws: returns whether Slack accepted it. */
export async function sendSlackAlert(text: string): Promise<boolean> {
  const url = process.env.SLACK_ALERTS_WEBHOOK_URL;
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // The body can echo the request, never the webhook URL; keep it short anyway
      console.error(`[slack-alert] Slack answered ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[slack-alert] could not reach Slack:", err instanceof Error ? err.message : err);
    return false;
  }
}
