import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownToPlainText, renderMarkdown } from "../src/lib/markdown-inline";
import { articleForLink, articlesWithoutLink, dropRepeatedClosingLinks } from "../src/lib/article-links";

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const DOC = "https://myaccount.discovered.ai/api-documentation";
const GUIDE = "https://knowledge-base.discovered.ai/en/article/create-manage-your-api-key";

test("a formatted link renders once, with its text", () => {
  assert.equal(renderMarkdown(`[API documentation](${DOC})`),
    `<p class="agent-p"><a href="${DOC}" target="_blank" rel="noopener noreferrer" class="agent-link">API documentation</a></p>`);
});

test("a bare URL becomes a link and leaves the punctuation out", () => {
  for (const [text, after] of [[`See ${DOC}.`, "</a>."], [`(${DOC})`, "</a>)"], [`${DOC}; (2)`, "</a>; (2)"], [`**${DOC}**`, "</a></strong>"]]) {
    const html = renderMarkdown(text);
    assert.deepEqual(hrefs(html), [DOC], text);
    assert.ok(html.includes(after), `${text} -> ${html}`);
  }
});

test("a link whose text is its own URL is not linked twice", () => {
  const html = renderMarkdown(`[${DOC}](${DOC})`);
  assert.deepEqual(hrefs(html), [DOC]);
  assert.equal(html.match(/<a /g)?.length, 1);
});

test("URLs keep underscores, query strings and their own parentheses", () => {
  const u = "https://docs.example.com/_a_/b_(c)?x=1&y=2";
  assert.deepEqual(hrefs(renderMarkdown(`Go to ${u}, then _wait_`)), [u.replace("&", "&amp;")]);
});

test("a bare URL can't break out of the href or swallow markup", () => {
  assert.deepEqual(hrefs(renderMarkdown(`https://docs.example.com/" onclick="x`)), ["https://docs.example.com/"]);
  assert.deepEqual(hrefs(renderMarkdown(`<https://docs.example.com/a>`)), ["https://docs.example.com/a"]);
  assert.ok(!renderMarkdown(`[x](https://example.com/" onclick="alert(1))`).includes('" onclick="alert(1)" target'));
});

test("a made-up example address stays as text", () => {
  for (const u of ["https://yourcompany.com/webhook-endpoint", "https://examplecompany.com/hook"]) {
    const html = renderMarkdown(`Send the data to: ${u}.`);
    assert.deepEqual(hrefs(html), []);
    assert.ok(html.includes(`${u}.`));
  }
});

test("links work inside lists and bold text", () => {
  const html = renderMarkdown(`1. Open **[My Profile](${DOC})**\n- ${GUIDE}`);
  assert.deepEqual(hrefs(html), [DOC, GUIDE]);
  assert.ok(html.includes("<li>Open <strong><a "));
  assert.ok(renderMarkdown(`[**Guide**](${GUIDE})`).includes("<strong>Guide</strong></a>"));
});

test("a closing line that repeats a link is dropped", () => {
  const body = `To create a key, see the [API key guide](${GUIDE}).`;
  assert.equal(dropRepeatedClosingLinks(`${body}\n\nFor more details, see [Create & Manage Your API Key](${GUIDE}).`), body);
});

test("a closing list keeps only the new links, and goes away when none is new", () => {
  const body = `See the [API key guide](${GUIDE}).`;
  const head = "For more information, here are some helpful articles:";
  const other = "- [Webhooks](https://knowledge-base.discovered.ai/en/article/webhooks-event-tracking)";
  assert.equal(dropRepeatedClosingLinks(`${body}\n\n${head}\n- [Guide](${GUIDE})\n${other}`), `${body}\n\n${head}\n${other}`);
  assert.equal(dropRepeatedClosingLinks(`${body}\n\n${head}\n\n- [Guide](${GUIDE})`), body);
});

test("a closing line is also dropped when the same link comes after it", () => {
  const end = `Helpful links: [API documentation](${DOC}) and [API key guide](${GUIDE})`;
  assert.equal(dropRepeatedClosingLinks(`Yes.\n\nFor more details, see [Create & Manage Your API Key](${GUIDE}).\n\n${end}`), `Yes.\n\n${end}`);
});

test("answers without repeated links are left alone", () => {
  for (const a of [
    `Do this.\n\nFor more details, see [Guide](${GUIDE}).`,
    `For more information about roles, ask an admin.\n\n1. One\n2. Two`,
    `[Guide](${GUIDE}) first.\n\nThen [Guide](${GUIDE}) again in the steps.`,
  ]) assert.equal(dropRepeatedClosingLinks(a), a);
});

test("an email link renders as a link", () => {
  const html = renderMarkdown("Write to [support@example.com](mailto:support@example.com) first.");
  assert.deepEqual(hrefs(html), ["mailto:support@example.com"]);
  assert.ok(html.includes(">support@example.com</a> first."));
  assert.equal(markdownToPlainText("Write to [support@example.com](mailto:support@example.com)."), "Write to support@example.com.");
});

test("the widget hides an article's button only when the text has a link to it", () => {
  const guide = { id: 1, url: GUIDE };
  const other = { id: 2, url: "https://knowledge-base.discovered.ai/en/article/webhooks?a=1&b=2" };
  const left = (text: string) => articlesWithoutLink(renderMarkdown(text), [guide, other]).map((a) => a.id);
  assert.deepEqual(left(`See [the guide](${GUIDE}).`), [2]);
  assert.deepEqual(left(`See ${GUIDE}/.`), [2]);
  assert.deepEqual(left(`[a](${GUIDE.toUpperCase().replace("HTTPS", "https")}) and [b](${other.url})`), []);
  assert.deepEqual(left(`The guide explains it. [Docs](${DOC})`), [1, 2]);
  assert.deepEqual(left(`See [the guide](${GUIDE}-2).`), [1, 2]);
});

test("only a link to a cited article counts as an article click", () => {
  const guide = { id: 1, url: GUIDE };
  assert.equal(articleForLink(`${GUIDE}/`, [guide]), guide);
  for (const href of [DOC, "mailto:support@discovered.ai", "https://calendly.com/x", ""]) assert.equal(articleForLink(href, [guide]), undefined);
});
