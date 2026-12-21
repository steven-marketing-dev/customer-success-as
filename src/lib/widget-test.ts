/**
 * Our own tests of the widget in production (DIS-636). They are kept, but marked
 * `widget_questions.is_internal_test = 1` and left out of the usage report and the analytics panel.
 *
 * A test is recognized by its session id, so every way of testing ends up under one rule:
 * - scripts send their own session id, `dis<issue>-…` (e.g. `dis616-r2-03`);
 * - a person testing the real widget opens the page with `?cs_test=1`: widget.js passes it to the
 *   iframe, which then starts a `cstest-…` session (`/embed/chat?…&cs_test=1` works too).
 */

/** Query parameter that turns on test mode, on the host page or on /embed/chat. */
export const WIDGET_TEST_PARAM = "cs_test";

/** Session id prefix the widget uses in test mode. */
export const WIDGET_TEST_SESSION_PREFIX = "cstest-";

const TEST_SESSION_RE = /^(?:dis\d+|cstest)-/;

export function isInternalTestSession(sessionId: string | null | undefined): boolean {
  return !!sessionId && TEST_SESSION_RE.test(sessionId);
}
