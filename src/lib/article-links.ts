/**
 * The chat prompts ask for a closing line with article links ("For more details, see [X](url).").
 * The model sometimes adds it even when the answer already links that article, so the reader sees
 * the same link twice (DIS-616). This removes only the repeated closing links: a link in the body
 * of the answer is never touched, and a closing link that is new stays.
 */
const LINK_RE = /\[[^\]]+\]\((https?:\/\/[^)\s]+)\)/g;
const CLOSING_LINE_RE = /^\s*for (?:more|additional|further) (?:details|information|info|help)\b.*$/i;
const LINK_ITEM_RE = /^\s*[-*]\s+\[[^\]]+\]\(https?:\/\/[^)\s]+\)[.\s]*$/;

const normalize = (url: string) => url.replace(/[/.,;:]+$/, "").toLowerCase();
const linksIn = (text: string) => [...text.matchAll(LINK_RE)].map((m) => normalize(m[1]));

/** True for the links listed under a closing line such as "here are some helpful articles:" */
function isClosingItem(lines: string[], index: number): boolean {
  let i = index;
  while (i >= 0 && LINK_ITEM_RE.test(lines[i])) i--;
  if (i === index) return false;
  while (i >= 0 && lines[i].trim() === "") i--;
  return i >= 0 && CLOSING_LINE_RE.test(lines[i]) && linksIn(lines[i]).length === 0;
}

export function dropRepeatedClosingLinks(answer: string): string {
  const lines = answer.split("\n");
  // Every link outside the closing lines, wherever it is: a closing link never repeats one of these
  const seen = new Set(linksIn(lines.filter((line, i) => !CLOSING_LINE_RE.test(line) && !isClosingItem(lines, i)).join("\n")));
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!CLOSING_LINE_RE.test(line)) {
      out.push(line);
      continue;
    }

    // "For more details, see [X](url)."
    const own = linksIn(line);
    if (own.length > 0) {
      if (own.every((url) => seen.has(url))) continue;
      for (const url of own) seen.add(url);
      out.push(line);
      continue;
    }

    // "For more information, here are some helpful articles:" + a list of links
    let next = i + 1;
    while (next < lines.length && lines[next].trim() === "") next++;
    const items: string[] = [];
    while (next < lines.length && LINK_ITEM_RE.test(lines[next])) items.push(lines[next++]);
    if (items.length === 0) {
      out.push(line);
      continue;
    }
    const fresh = items.filter((item) => {
      const [url] = linksIn(item);
      if (seen.has(url)) return false;
      seen.add(url);
      return true;
    });
    if (fresh.length > 0) out.push(line, ...fresh);
    i = next - 1;
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** What the widget shows and counts for one answer: the articles the rendered text already links
 *  don't need their own button, so only the rest is returned. It reads the rendered HTML, not the
 *  markdown, so a button is hidden only when there is a link the visitor can really click. */
export function articlesWithoutLink<T extends { url: string }>(answerHtml: string, articles: T[]): T[] {
  const linked = new Set([...answerHtml.matchAll(/ href="([^"]+)"/g)].map((m) => normalize(m[1].replace(/&amp;/g, "&"))));
  return articles.filter((a) => !linked.has(normalize(a.url)));
}

/** The article a link in the answer points to, if any (API docs, Calendly and email links don't count). */
export function articleForLink<T extends { url: string }>(href: string, articles: T[]): T | undefined {
  const url = normalize(href);
  return articles.find((a) => normalize(a.url) === url);
}
