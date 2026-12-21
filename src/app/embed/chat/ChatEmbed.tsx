"use client";

import { useState, useRef, useEffect, useCallback, useMemo, FormEvent, MouseEvent } from "react";
import { useSearchParams } from "next/navigation";
import {
  Send, Loader2, X, Star, ExternalLink, HelpCircle, MessageSquare, Mail, Calendar, BookOpen,
  ChevronLeft, ChevronRight, Check,
} from "lucide-react";
import { renderMarkdown } from "@/lib/markdown-inline";
import { articleForLink, articlesWithoutLink } from "@/lib/article-links";
import { withWidgetUtm } from "@/lib/calendly";
import { WIDGET_TEST_PARAM, WIDGET_TEST_SESSION_PREFIX, isInternalTestSession } from "@/lib/widget-test";

interface ArticleRef {
  id: number;
  title: string;
  url: string;
  category: string | null;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  articles?: ArticleRef[];
  exchangeId?: string;
  questionId?: number | null;
  streaming?: boolean;
  rating?: number | null;
  /** The agent had no documented answer: offer a ready-made message to support (DIS-234) */
  gap?: boolean;
  /** Email the support message went to, once sent */
  supportSentTo?: string;
}

interface WidgetConfig {
  installationId: number;
  productName: string | null;
  primaryColor: string | null;
  calendlyUrl: string | null;
  knowledgeBaseUrl: string | null;
  enableChat: boolean;
  enableEmail: boolean;
  enableCalendly: boolean;
  enableKnowledgeBase: boolean;
}

type View = "menu" | "chat" | "email";

const DEFAULT_COLOR = "#0d9488";

/** Sent with every widget call so the server can join a visitor's question, rating, email
 *  and booking (DIS-234). userEmail/account come from the host page via widget.js. */
interface VisitorContext {
  sessionId: string;
  userEmail: string | null;
  account: string | null;
}

function newSessionId(test: boolean): string {
  let id: string;
  try { id = crypto.randomUUID(); } catch { /* insecure context */
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
  return test ? `${WIDGET_TEST_SESSION_PREFIX}${id}` : id;
}

/** One anonymous session per browser tab and widget key (sessionStorage, like the chat history).
 *  In test mode (`cs_test=1`, DIS-636) the session id starts with `cstest-`, so the server marks
 *  its questions as our own tests; a tab that already had a normal session starts a test one. */
function getSessionId(widgetKey: string, test: boolean): string {
  const storageKey = `cs-widget-session-${widgetKey}`;
  try {
    const existing = sessionStorage.getItem(storageKey);
    if (existing && (!test || isInternalTestSession(existing))) return existing;
    const id = newSessionId(test);
    sessionStorage.setItem(storageKey, id);
    return id;
  } catch {
    return newSessionId(test);
  }
}

/** The host page the widget is embedded in (best-effort; cross-origin parents only expose the referrer). */
function hostPageUrl(): string {
  try { return document.referrer || window.parent.location.href; } catch { return ""; }
}

function postToParent(payload: Record<string, unknown>) {
  try { window.parent?.postMessage({ source: "cs-widget", ...payload }, "*"); } catch { /* */ }
}

/** Best-effort fire-and-forget event tracker. Uses sendBeacon so the request survives
 *  the navigation away (e.g. clicking KB → opens new tab → page may unload). */
function trackEvent(widgetKey: string, type: "kb_click" | "calendly_click", sourceUrl: string | null, visitor: VisitorContext) {
  if (!widgetKey) return;
  const url = `/api/widget/event?key=${encodeURIComponent(widgetKey)}`;
  const body = JSON.stringify({ type, sourceUrl, ...visitor });
  try {
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      const blob = new Blob([body], { type: "application/json" });
      navigator.sendBeacon(url, blob);
      return;
    }
  } catch { /* fall through */ }
  // Fallback: keepalive fetch so it survives unload as well
  try {
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true });
  } catch { /* */ }
}

/** The URL the user is currently viewing (the host page that embeds the iframe).
 *  Falls back to document.referrer when the parent's location is cross-origin and
 *  reading it directly throws. */
function getHostPageUrl(): string {
  try {
    if (window.parent && window.parent !== window) {
      // Will throw on cross-origin access; that's expected.
      return window.parent.location.href;
    }
  } catch { /* */ }
  return document.referrer || "";
}

function reportArticleClick(widgetKey: string, questionId: number | null, article: ArticleRef, visitor: VisitorContext): void {
  if (!widgetKey) return;
  const url = `/api/widget/article-click?key=${encodeURIComponent(widgetKey)}`;
  const body = JSON.stringify({
    questionId,
    articleId: article.id,
    title: article.title,
    url: article.url,
    ...visitor,
  });
  try {
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      // Beacon is fire-and-forget — survives the page nav from target="_blank"
      navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
      return;
    }
  } catch { /* fall through to fetch */ }
  try {
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => { /* */ });
  } catch { /* */ }
}

export function ChatEmbed() {
  const searchParams = useSearchParams();
  const widgetKey = searchParams.get("key") ?? "";
  const userEmailParam = searchParams.get("ue");
  const accountParam = searchParams.get("acct");
  const testMode = searchParams.get(WIDGET_TEST_PARAM) === "1";
  const visitor = useMemo<VisitorContext>(() => ({
    sessionId: typeof window === "undefined" ? "" : getSessionId(widgetKey, testMode),
    userEmail: userEmailParam || null,
    account: accountParam || null,
  }), [widgetKey, userEmailParam, accountParam, testMode]);

  const [config, setConfig] = useState<WidgetConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>("menu");

  // Fetch widget config (product name, primary color, toggles)
  useEffect(() => {
    if (!widgetKey) { setLoadError("Missing widget key"); return; }
    fetch(`/api/widget/config?key=${encodeURIComponent(widgetKey)}`)
      .then(async (r) => {
        if (!r.ok) { setLoadError("Unable to load widget configuration"); return; }
        const cfg = await r.json() as WidgetConfig;
        setConfig(cfg);

        // If only one option is enabled, skip the menu when it's a view-bearing one (chat/email).
        // Calendly-only or KB-only: menu still shown so the user can click them (open in new tab).
        const enabledCount = Number(cfg.enableChat) + Number(cfg.enableEmail) + Number(cfg.enableCalendly) + Number(cfg.enableKnowledgeBase);
        if (enabledCount === 1) {
          if (cfg.enableChat) setView("chat");
          else if (cfg.enableEmail) setView("email");
        }
      })
      .catch(() => setLoadError("Unable to load widget configuration"));
  }, [widgetKey]);

  const color = config?.primaryColor || DEFAULT_COLOR;
  const productName = config?.productName || "Help";

  if (loadError) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-white text-sm text-slate-500 p-6 text-center">
        {loadError}
      </div>
    );
  }

  if (!config) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-white">
        <Loader2 size={18} className="animate-spin text-slate-400" />
      </div>
    );
  }

  const canGoBack = view !== "menu" && (
    Number(config.enableChat) + Number(config.enableEmail) + Number(config.enableCalendly) + Number(config.enableKnowledgeBase) > 1
  );

  return (
    <div className="h-full w-full flex flex-col bg-white">
      <WidgetHeader
        color={color}
        productName={productName}
        title={view === "menu" ? productName : view === "chat" ? "Chat Support" : "Email Support"}
        canGoBack={canGoBack}
        onBack={() => setView("menu")}
        onClose={() => postToParent({ type: "cs-widget-close" })}
      />

      <div className="flex-1 min-h-0 flex flex-col">
        {view === "menu" && (
          <MenuView config={config} color={color} onPick={(v) => {
            if (v === "calendly" && config.calendlyUrl) {
              trackEvent(widgetKey, "calendly_click", getHostPageUrl(), visitor);
              window.open(withWidgetUtm(config.calendlyUrl, config.installationId, visitor.sessionId), "_blank", "noopener,noreferrer");
              return;
            }
            if (v === "knowledge_base" && config.knowledgeBaseUrl) {
              trackEvent(widgetKey, "kb_click", getHostPageUrl(), visitor);
              window.open(config.knowledgeBaseUrl, "_blank", "noopener,noreferrer");
              return;
            }
            setView(v as View);
          }} />
        )}
        {view === "chat" && <ChatView widgetKey={widgetKey} color={color} productName={productName} visitor={visitor} canFollowUp={config.enableEmail} />}
        {view === "email" && <EmailView widgetKey={widgetKey} color={color} visitor={visitor} onSent={() => setView("menu")} />}
      </div>
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function WidgetHeader({ color, productName, title, canGoBack, onBack, onClose }: {
  color: string; productName: string; title: string;
  canGoBack: boolean; onBack: () => void; onClose: () => void;
}) {
  return (
    <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 flex-shrink-0" style={{ backgroundColor: color, color: "white" }}>
      <div className="flex items-center gap-1.5 min-w-0">
        {canGoBack ? (
          <button onClick={onBack} className="flex items-center gap-1 px-1.5 py-0.5 -ml-1 rounded hover:bg-white/10 text-sm font-medium">
            <ChevronLeft size={16} />
            <span>Back</span>
          </button>
        ) : (
          <>
            <HelpCircle size={18} className="flex-shrink-0" />
            <span className="font-semibold text-sm truncate ml-1">{productName}</span>
          </>
        )}
      </div>
      <div className="flex items-center gap-1">
        {canGoBack && <span className="text-sm font-semibold opacity-90 mr-1">{title}</span>}
        <button onClick={onClose} title="Close" className="p-1 rounded hover:bg-white/10">
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

// ─── Menu View ──────────────────────────────────────────────────────────────

function MenuView({ config, color, onPick }: {
  config: WidgetConfig; color: string; onPick: (v: "chat" | "email" | "calendly" | "knowledge_base") => void;
}) {
  const productName = config.productName || "Help";
  const anyEnabled = config.enableChat || config.enableEmail || config.enableCalendly || config.enableKnowledgeBase;
  return (
    <div className="flex-1 overflow-y-auto px-4 py-5">
      <h2 className="text-lg font-semibold text-slate-800 mb-4">Hi, how can we help?</h2>
      <div className="space-y-2">
        {config.enableChat && (
          <MenuRow
            color={color}
            icon={<MessageSquare size={18} />}
            title="Chat Support"
            subtitle={`Ask anything about ${productName}. Instant answers from our help center.`}
            onClick={() => onPick("chat")}
          />
        )}
        {config.enableEmail && (
          <MenuRow
            color={color}
            icon={<Mail size={18} />}
            title="Email Support"
            subtitle="We reply within 60 minutes — end of business day at the latest."
            onClick={() => onPick("email")}
          />
        )}
        {config.enableKnowledgeBase && config.knowledgeBaseUrl && (
          <MenuRow
            color={color}
            icon={<BookOpen size={18} />}
            title="Knowledge Base"
            subtitle="Browse articles and guides for self-service help."
            external
            onClick={() => onPick("knowledge_base")}
          />
        )}
        {config.enableCalendly && config.calendlyUrl && (
          <MenuRow
            color={color}
            icon={<Calendar size={18} />}
            title="Schedule a Meeting"
            subtitle="Book a call with our team at a time that works for you."
            external
            onClick={() => onPick("calendly")}
          />
        )}
        {!anyEnabled && (
          <p className="text-sm text-slate-400 text-center py-8">No support options are enabled for this widget.</p>
        )}
      </div>
    </div>
  );
}

function MenuRow({ color, icon, title, subtitle, onClick, external }: {
  color: string; icon: React.ReactNode; title: string; subtitle: string;
  onClick: () => void; external?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full text-left px-3.5 py-3 rounded-xl border border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm transition-all flex items-start gap-3"
    >
      <span
        className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5"
        style={{ backgroundColor: `${color}15`, color }}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <span className="font-semibold text-sm text-slate-800">{title}</span>
          {external && <ExternalLink size={11} className="text-slate-400" />}
        </span>
        <span className="block text-xs text-slate-500 mt-0.5 leading-relaxed">{subtitle}</span>
      </span>
      <ChevronRight size={16} className="text-slate-300 mt-2 flex-shrink-0" />
    </button>
  );
}

// ─── Chat View ──────────────────────────────────────────────────────────────

function ChatView({ widgetKey, color, productName, visitor, canFollowUp }: {
  widgetKey: string; color: string; productName: string; visitor: VisitorContext; canFollowUp: boolean;
}) {
  const storageKey = useMemo(() => `cs-widget-history-${widgetKey}`, [widgetKey]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const prevMessageCountRef = useRef(0);
  // Whether the user is currently glued to the bottom of the scroll area.
  // While true, streaming deltas auto-follow. Once the user scrolls up to read,
  // it goes false and we stop pulling them back down.
  const stuckToBottomRef = useRef(true);
  const hasHydratedRef = useRef(false);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Message[];
        if (Array.isArray(parsed)) setMessages(parsed);
      }
    } catch { /* */ }
  }, [storageKey]);

  useEffect(() => {
    try {
      const persistable = messages.filter((m) => !m.streaming);
      sessionStorage.setItem(storageKey, JSON.stringify(persistable));
    } catch { /* */ }
  }, [messages, storageKey]);

  // Track whether the user is near the bottom of the scroll container
  const onScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stuckToBottomRef.current = distFromBottom < 80;
  }, []);

  // Smart scroll: on new message added, pin the user question to the top so the
  // answer streams in below it (readable top-down). On streaming deltas, only
  // follow the bottom if the user hasn't scrolled away to read.
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const prevCount = prevMessageCountRef.current;
    const newCount = messages.length;
    prevMessageCountRef.current = newCount;

    if (newCount === 0) return;

    if (!hasHydratedRef.current) {
      hasHydratedRef.current = true;
      el.scrollTop = el.scrollHeight;
      stuckToBottomRef.current = true;
      return;
    }

    if (newCount > prevCount) {
      // New message(s) added — find the latest user message and pin it to the top
      let userIdx = -1;
      for (let i = newCount - 1; i >= prevCount; i--) {
        if (messages[i].role === "user") { userIdx = i; break; }
      }
      if (userIdx >= 0) {
        const userEl = el.querySelector<HTMLElement>(`[data-msg-index="${userIdx}"]`);
        if (userEl) {
          userEl.scrollIntoView({ behavior: "smooth", block: "start" });
          stuckToBottomRef.current = false;
          return;
        }
      }
      el.scrollTop = el.scrollHeight;
      stuckToBottomRef.current = true;
      return;
    }

    // Same message count → content update (streaming delta). Only follow if glued.
    if (stuckToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const send = useCallback(async (e?: FormEvent) => {
    e?.preventDefault();
    const question = input.trim();
    if (!question || loading || !widgetKey) return;

    setInput("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    setLoading(true);

    const userMsg: Message = { role: "user", content: question };
    const placeholder: Message = { role: "assistant", content: "", streaming: true };
    setMessages((prev) => [...prev, userMsg, placeholder]);

    const history = messages.map((m) => ({ role: m.role, content: m.content }));

    try {
      const res = await fetch(`/api/widget/chat?key=${encodeURIComponent(widgetKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history, ...visitor }),
      });

      if (!res.ok || !res.body) {
        const err = await res.text().catch(() => "");
        throw new Error(err || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let streamedText = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === "delta") {
              streamedText += event.text;
              const visible = streamedText
                .replace(/\n?SOURCES:\s*\[[^\]]*\]?\s*/gm, "")
                .replace(/\n?REFS:\s*\[[^\]]*\]?\s*/gm, "")
                .replace(/\n?ARTICLES:\s*\[[^\]]*\]?\s*/gm, "")
                .replace(/\n?VIDEOS:\s*\[[^\]]*\]?\s*/gm, "");
              setMessages((prev) => {
                const next = [...prev];
                next[next.length - 1] = { role: "assistant", content: visible, streaming: true };
                return next;
              });
            } else if (event.type === "done") {
              setMessages((prev) => {
                const next = [...prev];
                next[next.length - 1] = {
                  role: "assistant",
                  content: event.answer,
                  articles: event.articles ?? [],
                  exchangeId: event.exchangeId,
                  questionId: event.questionId ?? null,
                  gap: Boolean(event.gap),
                  streaming: false,
                };
                return next;
              });
            } else if (event.type === "error") {
              setMessages((prev) => {
                const next = [...prev];
                next[next.length - 1] = { role: "assistant", content: `Sorry, something went wrong: ${event.message}`, streaming: false };
                return next;
              });
            }
          } catch { /* */ }
        }
      }
    } catch (err) {
      setMessages((prev) => {
        const next = [...prev];
        next[next.length - 1] = { role: "assistant", content: `Sorry, I couldn't reach the assistant. ${err instanceof Error ? err.message : ""}`, streaming: false };
        return next;
      });
    } finally {
      setLoading(false);
      inputRef.current?.focus();
    }
  }, [input, loading, messages, widgetKey]);

  const resetChat = () => {
    setMessages([]);
    try { sessionStorage.removeItem(storageKey); } catch { /* */ }
    inputRef.current?.focus();
  };

  return (
    <>
      <div ref={scrollContainerRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 gap-2 py-8">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center" style={{ backgroundColor: `${color}15`, color }}>
              <HelpCircle size={22} />
            </div>
            <p className="text-sm font-medium text-slate-600">How can I help?</p>
            <p className="text-xs">Ask me anything about {productName}.</p>
          </div>
        ) : (
          messages.map((msg, i) => (
            <div key={i} data-msg-index={i} className="scroll-mt-2">
              <MessageBubble
                msg={msg}
                color={color}
                widgetKey={widgetKey}
                visitor={visitor}
                canFollowUp={canFollowUp}
                userQuestion={msg.role === "assistant" ? (messages[i - 1]?.content ?? "") : ""}
                earlierQuestion={msg.role === "assistant" ? (messages[i - 3]?.role === "user" ? messages[i - 3].content : "") : ""}
                onSupportSent={(email) => setMessages((prev) => prev.map((m, j) => (j === i ? { ...m, supportSentTo: email } : m)))}
              />
            </div>
          ))
        )}
      </div>

      {messages.length > 0 && (
        <div className="px-4 pb-1 flex-shrink-0">
          <button onClick={resetChat} className="text-[11px] text-slate-400 hover:text-slate-600 transition-colors">
            Start a new chat
          </button>
        </div>
      )}

      <form onSubmit={send} className="px-3 py-3 border-t border-slate-200 bg-white flex-shrink-0">
        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-white focus-within:ring-2 focus-within:border-transparent transition">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
            }}
            placeholder="Ask a question..."
            rows={1}
            disabled={loading}
            className="flex-1 resize-none px-3 py-2.5 bg-transparent text-sm text-slate-900 placeholder-slate-400 focus:outline-none disabled:opacity-50"
            style={{ maxHeight: "120px", overflowY: "auto" }}
            onInput={(e) => {
              const t = e.currentTarget;
              t.style.height = "auto";
              t.style.height = `${Math.min(t.scrollHeight, 120)}px`;
            }}
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="flex-shrink-0 m-1.5 w-8 h-8 rounded-lg flex items-center justify-center transition-all disabled:opacity-40 disabled:cursor-not-allowed text-white"
            style={{ backgroundColor: color }}
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          </button>
        </div>
      </form>
    </>
  );
}

function MessageBubble({ msg, color, widgetKey, visitor, canFollowUp, userQuestion, earlierQuestion, onSupportSent }: {
  msg: Message; color: string; widgetKey: string; visitor: VisitorContext; canFollowUp: boolean;
  userQuestion: string; earlierQuestion: string; onSupportSent: (email: string) => void;
}) {
  if (msg.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-tr-sm px-3.5 py-2 text-sm whitespace-pre-wrap text-white" style={{ backgroundColor: color }}>
          {msg.content}
        </div>
      </div>
    );
  }

  const html = renderMarkdown(msg.content);
  const buttons = msg.streaming ? [] : articlesWithoutLink(html, msg.articles ?? []);

  // A click on an article link inside the text counts like a click on its button (DIS-616)
  const onTextClick = (e: MouseEvent<HTMLDivElement>) => {
    const link = (e.target as Element).closest?.("a");
    const article = link && articleForLink(link.getAttribute("href") ?? "", msg.articles ?? []);
    if (article) reportArticleClick(widgetKey, msg.questionId ?? null, article, visitor);
  };

  return (
    <div className="flex justify-start">
      <div className="max-w-[90%] space-y-2 w-full">
        <div className="rounded-2xl rounded-tl-sm px-3.5 py-2.5 bg-slate-50 border border-slate-200 text-sm text-slate-800 agent-markdown leading-relaxed">
          {msg.content ? (
            <div onClick={onTextClick} dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            msg.streaming && (
              <span className="inline-flex gap-1 items-center text-slate-400">
                <Loader2 size={12} className="animate-spin" />Thinking...
              </span>
            )
          )}
          {msg.streaming && msg.content && (
            <span className="inline-block w-0.5 h-4 animate-pulse ml-0.5 align-middle" style={{ backgroundColor: color }} />
          )}
        </div>

        {buttons.length > 0 && (
          <div className="space-y-1">
            {buttons.map((a) => (
              <a
                key={a.id}
                href={a.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => reportArticleClick(widgetKey, msg.questionId ?? null, a, visitor)}
                className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 transition-colors text-slate-700"
              >
                <ExternalLink size={11} className="flex-shrink-0 text-slate-400" />
                <span className="truncate">{a.title}</span>
              </a>
            ))}
          </div>
        )}

        {!msg.streaming && msg.exchangeId && msg.gap && canFollowUp && (
          <SupportDraft
            widgetKey={widgetKey}
            visitor={visitor}
            color={color}
            exchangeId={msg.exchangeId}
            question={userQuestion}
            earlierQuestion={earlierQuestion}
            answer={msg.content}
            sentTo={msg.supportSentTo ?? null}
            onSent={onSupportSent}
          />
        )}

        {!msg.streaming && msg.exchangeId && (
          <RatingBar
            widgetKey={widgetKey}
            visitor={visitor}
            canFollowUp={canFollowUp}
            exchangeId={msg.exchangeId}
            question={userQuestion}
            answer={msg.content}
            initial={msg.rating ?? null}
          />
        )}
      </div>
    </div>
  );
}

// ─── Support draft ──────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function quoteLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The message the visitor sends to support when the agent had no answer. Short, in their voice,
 *  with the earlier question when the last one leans on it ("this did not work"). */
function draftSupportMessage(question: string, earlierQuestion: string): string {
  const lines = ["Hi, I asked the help assistant about this and it didn't have an answer:", "", `"${quoteLine(question, 500)}"`];
  if (earlierQuestion) lines.push("", `Before that I asked: "${quoteLine(earlierQuestion, 300)}"`);
  lines.push("", "Could you help me with it? Thank you!");
  return lines.join("\n");
}

function rememberedEmail(widgetKey: string): string {
  try { return sessionStorage.getItem(`cs-widget-email-${widgetKey}`) ?? ""; } catch { return ""; }
}

function rememberEmail(widgetKey: string, email: string) {
  try { sessionStorage.setItem(`cs-widget-email-${widgetKey}`, email); } catch { /* */ }
}

function SupportDraft({ widgetKey, visitor, color, exchangeId, question, earlierQuestion, answer, sentTo, onSent }: {
  widgetKey: string; visitor: VisitorContext; color: string; exchangeId: string; question: string;
  earlierQuestion: string; answer: string; sentTo: string | null; onSent: (email: string) => void;
}) {
  const [message, setMessage] = useState(() => draftSupportMessage(question, earlierQuestion));
  const [email, setEmail] = useState(() => visitor.userEmail ?? rememberedEmail(widgetKey));
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Known email (host page or typed earlier in this tab): sending is a single click
  const [emailKnown] = useState(() => EMAIL_RE.test(email.trim()));

  if (sentTo) {
    return (
      <div className="rounded-xl border px-3 py-2.5 text-xs text-slate-700 flex items-start gap-2" style={{ borderColor: `${color}40`, backgroundColor: `${color}0d` }}>
        <Check size={14} className="flex-shrink-0 mt-0.5" style={{ color }} />
        <span>Sent. Our support team has your question and will reply to <strong>{sentTo}</strong> as soon as possible, usually within 60 minutes.</span>
      </div>
    );
  }

  const send = async () => {
    setError(null);
    const to = email.trim();
    if (!EMAIL_RE.test(to)) { setError("Please enter a valid email so the team can reply."); return; }
    if (!message.trim()) { setError("The message is empty."); return; }
    setSending(true);
    try {
      const res = await fetch(`/api/widget/follow-up?key=${encodeURIComponent(widgetKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "no_answer", exchangeId, question, answer, message: message.trim(), email: to, sourceUrl: hostPageUrl(), ...visitor }),
      });
      if (!res.ok) throw new Error();
      rememberEmail(widgetKey, to);
      onSent(to);
    } catch {
      setError("Couldn't send it. Please try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-xl border px-3 py-2.5 space-y-2" style={{ borderColor: `${color}40`, backgroundColor: `${color}0d` }}>
      <div>
        <p className="text-xs font-semibold text-slate-800">Our support team can help with this</p>
        <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">We wrote up your question for them. Send it and they&apos;ll get back to you as soon as possible, usually within 60 minutes.</p>
      </div>
      {editing ? (
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={6}
          maxLength={4000}
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-1 resize-none"
        />
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 whitespace-pre-wrap max-h-28 overflow-y-auto">{message}</div>
      )}
      {!emailKnown && (
        <input
          type="email"
          value={email}
          onChange={(e) => { setEmail(e.target.value); setError(null); }}
          placeholder="Your email, so we can reply"
          maxLength={200}
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1"
        />
      )}
      {error && <p className="text-[10px] text-red-500">{error}</p>}
      <div className="flex items-center gap-2">
        <button
          onClick={send}
          disabled={sending}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          style={{ backgroundColor: color }}
        >
          {sending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          {sending ? "Sending…" : "Send to support"}
        </button>
        {!editing && (
          <button onClick={() => setEditing(true)} className="text-[11px] text-slate-500 hover:text-slate-700">Edit message</button>
        )}
        {emailKnown && <span className="text-[10px] text-slate-400 truncate ml-auto">Reply to {email.trim()}</span>}
      </div>
    </div>
  );
}

function RatingBar({ widgetKey, visitor, canFollowUp, exchangeId, question, answer, initial }: {
  widgetKey: string; visitor: VisitorContext; canFollowUp: boolean; exchangeId: string; question: string; answer: string; initial: number | null;
}) {
  const [rating, setRating] = useState<number | null>(initial);
  const [hovered, setHovered] = useState<number | null>(null);
  const [showFeedback, setShowFeedback] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [followUpEmail, setFollowUpEmail] = useState(visitor.userEmail ?? "");
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [followUpSent, setFollowUpSent] = useState(false);

  const post = async (value: number, fb: string | null): Promise<boolean> => {
    setSaving(true);
    setSaveError(false);
    let ok = false;
    try {
      const res = await fetch(`/api/widget/rate?key=${encodeURIComponent(widgetKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exchangeId, rating: value, feedback: fb, question, answer, ...visitor }),
      });
      ok = res.ok;
    } catch { /* network error */ }
    setSaving(false);
    if (!ok) setSaveError(true);
    return ok;
  };

  // The score is saved on click; a 1-star then asks for feedback, saved as a second call.
  // Before, a 1-star was only saved once the visitor submitted or skipped the feedback.
  const handleClick = async (v: number) => {
    const previous = rating;
    setRating(v);
    if (!(await post(v, null))) { setRating(previous); return; }
    setShowFeedback(v === 1);
  };

  // "Want us to follow up?": sends the question, answer and feedback to support as a ticket
  const requestFollowUp = async (email: string): Promise<boolean> => {
    setFollowUpError(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFollowUpError("Please enter a valid email.");
      return false;
    }
    setSaving(true);
    let ok = false;
    try {
      const res = await fetch(`/api/widget/follow-up?key=${encodeURIComponent(widgetKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exchangeId, question, answer, feedback: feedback.trim() || null, email, sourceUrl: hostPageUrl(), ...visitor }),
      });
      ok = res.ok;
    } catch { /* network error */ }
    setSaving(false);
    if (ok) rememberEmail(widgetKey, email);
    else setFollowUpError("Couldn't send your request. Please try again.");
    return ok;
  };

  const submitFeedback = async () => {
    if (feedback.trim() && !(await post(1, feedback.trim()))) return;
    const email = followUpEmail.trim();
    if (canFollowUp && email) {
      if (!(await requestFollowUp(email))) return;
      setFollowUpSent(true);
    }
    setShowFeedback(false);
  };

  const colors = ["", "text-red-400", "text-amber-400", "text-emerald-400"];
  const fillColors = ["", "fill-red-400 text-red-400", "fill-amber-400 text-amber-400", "fill-emerald-400 text-emerald-400"];

  return (
    <div className="pt-0.5">
      <div className="flex items-center gap-0.5">
        {[1, 2, 3].map((v) => {
          const active = (hovered ?? rating ?? 0) >= v;
          return (
            <button
              key={v}
              onClick={() => handleClick(v)}
              onMouseEnter={() => setHovered(v)}
              onMouseLeave={() => setHovered(null)}
              disabled={saving}
              className="p-0.5 hover:scale-110 transition-transform disabled:opacity-50"
              aria-label={`Rate ${v}`}
            >
              <Star size={12} className={active ? fillColors[hovered ?? rating ?? v] : "text-slate-300"} />
            </button>
          );
        })}
        {rating && (
          <span className={`ml-1 text-[10px] font-medium ${colors[rating]}`}>
            {rating === 1 ? "Not helpful" : rating === 2 ? "OK" : "Great"}
          </span>
        )}
      </div>
      {showFeedback && (
        <div className="mt-1.5 space-y-1.5">
          <textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="What would have been more helpful?"
            rows={2}
            className="w-full rounded-lg border border-red-200 bg-red-50/30 px-2.5 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-red-300"
          />
          {canFollowUp && (
            <div className="space-y-1">
              <label className="block text-[11px] text-slate-600">Want us to follow up? Leave your email (optional)</label>
              <input
                type="email"
                value={followUpEmail}
                onChange={(e) => { setFollowUpEmail(e.target.value); setFollowUpError(null); }}
                placeholder="you@company.com"
                className="w-full rounded-lg border border-red-200 bg-red-50/30 px-2.5 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-red-300"
              />
              {followUpError && <p className="text-[10px] text-red-500">{followUpError}</p>}
            </div>
          )}
          <div className="flex gap-1.5">
            <button onClick={submitFeedback} disabled={saving} className="rounded-md bg-red-500 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-600 disabled:opacity-50">
              Submit
            </button>
            <button onClick={() => setShowFeedback(false)} className="rounded-md px-2.5 py-1 text-[11px] text-slate-500 hover:bg-slate-100">
              Skip
            </button>
          </div>
        </div>
      )}
      {followUpSent && <p className="mt-1 text-[10px] text-slate-500">Thanks. Our team will follow up by email.</p>}
      {saveError && <p className="mt-1 text-[10px] text-red-500">Couldn&apos;t save your rating. Please try again.</p>}
    </div>
  );
}

// ─── Email View ─────────────────────────────────────────────────────────────

function EmailView({ widgetKey, color, visitor, onSent }: { widgetKey: string; color: string; visitor: VisitorContext; onSent: () => void }) {
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [email, setEmail] = useState(visitor.userEmail ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!subject.trim() || !description.trim() || !email.trim()) {
      setError("Please fill in all fields.");
      return;
    }
    setSubmitting(true);
    try {
      const sourceUrl = hostPageUrl();
      const res = await fetch(`/api/widget/ticket?key=${encodeURIComponent(widgetKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: subject.trim(), description: description.trim(), email: email.trim(), sourceUrl, ...visitor }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as { error?: string }));
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      rememberEmail(widgetKey, email.trim());
      setSent(true);
      setTimeout(onSent, 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (sent) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10 gap-3">
        <div className="w-12 h-12 rounded-full flex items-center justify-center" style={{ backgroundColor: `${color}15`, color }}>
          <Check size={24} />
        </div>
        <h3 className="font-semibold text-slate-800">Thanks — we&apos;ve got your message.</h3>
        <p className="text-sm text-slate-500 max-w-xs">We&apos;ll reply to <strong>{email}</strong> within 60 minutes — end of business day at the latest.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
      <p className="text-sm text-slate-500">We reply within 60 minutes — end of business day at the latest.</p>

      <label className="block space-y-1">
        <span className="text-xs font-medium text-slate-700">Problem overview</span>
        <input
          type="text" value={subject} onChange={(e) => setSubject(e.target.value)}
          placeholder="A short summary of your issue" maxLength={200} disabled={submitting}
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:border-transparent disabled:opacity-50"
          style={{ outlineColor: color }}
        />
      </label>

      <label className="block space-y-1">
        <span className="text-xs font-medium text-slate-700">Description</span>
        <textarea
          value={description} onChange={(e) => setDescription(e.target.value)}
          placeholder="What exactly are you trying to do? What's happening instead?"
          rows={6} maxLength={6000} disabled={submitting}
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:border-transparent disabled:opacity-50 resize-none"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-xs font-medium text-slate-700">Your email</span>
        <input
          type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com" maxLength={200} disabled={submitting}
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:border-transparent disabled:opacity-50"
        />
      </label>

      {error && <p className="text-xs text-red-600">{error}</p>}

      <button
        type="submit" disabled={submitting}
        className="w-full rounded-lg py-2.5 text-sm font-medium text-white transition-all disabled:opacity-50 flex items-center justify-center gap-2"
        style={{ backgroundColor: color }}
      >
        {submitting ? <><Loader2 size={14} className="animate-spin" />Sending…</> : "Submit"}
      </button>
    </form>
  );
}
