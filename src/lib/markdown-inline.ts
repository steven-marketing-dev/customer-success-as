/** Lightweight markdown→HTML. No headings (h1-h6), just inline formatting + lists + code blocks.
 *  Shared between the teammate AgentPanel and the external embed/chat widget. */
export function renderMarkdown(text: string): string {
  let html = text
    .replace(/\u0000/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  html = html.replace(/```\w*\n([\s\S]*?)```/g, (_m, code) => code.trimEnd());
  html = html.replace(/`([^`]+)`/g, "$1");

  // Links, in one pass so a URL is never linked twice: [text](url) first, then a bare URL. They are
  // set aside until the end so the emphasis rules below can't touch a "_" or "*" inside a URL.
  const stashed: string[] = [];
  const stash = (part: string) => `\u0000${stashed.push(part) - 1}\u0000`;
  const openTag = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer" class="agent-link">`;
  html = html.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s"]+)\)|(?<!\]\()https?:\/\/(?:(?!&lt;|&gt;)[^\s"'*`\u0000])+/g,
    (match, label?: string, url?: string) => {
      if (label && url) return `${stash(openTag(url))}${label === url ? stash(label) : label}</a>`;
      // Punctuation after a bare URL belongs to the sentence, and so does a ")" it didn't open
      let end = match.length;
      while (end > 0) {
        const last = match[end - 1];
        const head = match.slice(0, end);
        const unopened = last === ")" && head.split(")").length > head.split("(").length;
        if (!unopened && !/[.,;:!?\]]/.test(last)) break;
        end--;
      }
      const bare = match.slice(0, end);
      // A made-up address in an example ("https://yourcompany.com/webhook") stays as text
      if (/^https?:\/\/(?:www\.)?(?:your|example)/i.test(bare)) return stash(bare) + match.slice(end);
      return stash(`${openTag(bare)}${bare}</a>`) + match.slice(end);
    },
  );

  html = html.replace(/\*{3}(.+?)\*{3}/g, "<strong><em>$1</em></strong>");
  html = html.replace(/_{3}(.+?)_{3}/g, "<strong><em>$1</em></strong>");
  html = html.replace(/\*{2}(.+?)\*{2}/g, "<strong>$1</strong>");
  html = html.replace(/_{2}(.+?)_{2}/g, "<strong>$1</strong>");
  html = html.replace(/(?<!\w)\*([^*]+)\*(?!\w)/g, "<em>$1</em>");
  html = html.replace(/(?<!\w)_([^_]+)_(?!\w)/g, "<em>$1</em>");

  html = html.replace(/^#{1,6}\s+(.+)$/gm, "<strong>$1</strong>");

  const lines = html.split("\n");
  const result: string[] = [];
  let inUl = false;
  let inOl = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const olMatch = line.match(/^\s*(\d+)\.\s+(.+)/);
    if (olMatch) {
      if (!inOl) { result.push('<ol class="agent-ol">'); inOl = true; }
      if (inUl) { result.push("</ul>"); inUl = false; }
      result.push(`<li>${olMatch[2]}</li>`);
      continue;
    }

    const ulMatch = line.match(/^\s*[-*]\s+(.+)/);
    if (ulMatch) {
      if (!inUl) { result.push('<ul class="agent-ul">'); inUl = true; }
      if (inOl) { result.push("</ol>"); inOl = false; }
      result.push(`<li>${ulMatch[1]}</li>`);
      continue;
    }

    if (inUl) { result.push("</ul>"); inUl = false; }
    if (inOl) { result.push("</ol>"); inOl = false; }

    if (/^\s*[-*_]{3,}\s*$/.test(line)) {
      result.push('<hr class="agent-hr" />');
      continue;
    }

    if (line.trim() === "") {
      result.push('<div class="h-2"></div>');
    } else {
      result.push(`<p class="agent-p">${line}</p>`);
    }
  }
  if (inUl) result.push("</ul>");
  if (inOl) result.push("</ol>");

  return result.join("").replace(/\u0000(\d+)\u0000/g, (_m, i) => stashed[Number(i)]);
}

/** Plain-text version of an agent answer for the clipboard: drops the internal
 *  SOURCES/REFS/ARTICLES/VIDEOS blocks and markdown markers, keeps list markers,
 *  and turns links into "text (url)". */
export function markdownToPlainText(text: string): string {
  let out = text
    .replace(/\n?(SOURCES|REFS|ARTICLES|VIDEOS):\s*\[[^\]]*\]?\s*/gm, "")
    .replace(/```\w*\n([\s\S]*?)```/g, (_m, code) => code.trimEnd())
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_m, label, url) => (label === url ? url : `${label} (${url})`))
    .replace(/\[([^\]]+)\]\(mailto:([^)\s"]+)\)/g, (_m, label, email) => (label === email ? email : `${label} (${email})`))
    .replace(/\*{3}(.+?)\*{3}/g, "$1")
    .replace(/_{3}(.+?)_{3}/g, "$1")
    .replace(/\*{2}(.+?)\*{2}/g, "$1")
    .replace(/_{2}(.+?)_{2}/g, "$1")
    .replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, "$1")
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "$1")
    .replace(/^#{1,6}\s+(.+)$/gm, "$1")
    .replace(/^\s*[-*_]{3,}\s*$/gm, "")
    .replace(/^(\s*)\*\s+/gm, "$1- ");

  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}
