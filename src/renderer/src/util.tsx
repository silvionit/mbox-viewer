import type { ReactNode } from "react";

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const yearFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const fullFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

export function shortDate(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return timeFmt.format(d);
  return d.getFullYear() === now.getFullYear() ? dayFmt.format(d) : yearFmt.format(d);
}

export function fullDate(ms: number | null): string {
  return ms === null ? "" : fullFmt.format(new Date(ms));
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export const num = (n: number) => n.toLocaleString();

export function duration(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "";
  if (secs < 60) return `${Math.ceil(secs)}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s`;
  return `${Math.floor(secs / 3600)}h ${Math.round((secs % 3600) / 60)}m`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A regex that finds the search terms regardless of accents, the way the index does. */
export function termsRegex(terms: string[]): RegExp | null {
  const parts = terms
    .filter(Boolean)
    .map((t) =>
      [...t.normalize("NFD").replace(/\p{M}/gu, "")]
        .map((ch) => escapeRe(ch) + "\\p{M}*")
        .join(""),
    );
  if (!parts.length) return null;
  return new RegExp(`(${parts.join("|")})`, "giu");
}

/** Text with search terms wrapped in <mark>. */
export function highlight(text: string, re: RegExp | null): ReactNode {
  if (!re || !text) return text;
  const out: ReactNode[] = [];
  const s = text.normalize("NFD");
  let last = 0;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[0] === "") {
      re.lastIndex++;
      continue;
    }
    if (m.index > last) out.push(s.slice(last, m.index).normalize("NFC"));
    out.push(<mark key={m.index}>{m[0].normalize("NFC")}</mark>);
    last = m.index + m[0].length;
  }
  if (!out.length) return text;
  if (last < s.length) out.push(s.slice(last).normalize("NFC"));
  return out;
}

/** The index's own hit context: matched words arrive wrapped in \u0002 … \u0003. */
export function matchSnippet(s: string): ReactNode {
  const parts = s.split(/\u0002([^\u0003]*)\u0003/);
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p));
}

/** Wraps every match in a document's text nodes in <mark>; returns the marks in document order. */
export function markDocument(doc: Document, re: RegExp | null): HTMLElement[] {
  for (const old of Array.from(doc.querySelectorAll("mark[data-mv]"))) {
    const parent = old.parentNode;
    if (!parent) continue;
    parent.replaceChild(doc.createTextNode(old.textContent ?? ""), old);
    parent.normalize();
  }
  if (!re || !doc.body) return [];
  const marks: HTMLElement[] = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const tag = n.parentElement?.tagName;
      return tag === "STYLE" || tag === "SCRIPT" || tag === "TITLE" || !n.nodeValue?.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let last = 0;
    let frag: DocumentFragment | null = null;
    while ((m = re.exec(text))) {
      if (m[0] === "") {
        re.lastIndex++;
        continue;
      }
      frag ??= doc.createDocumentFragment();
      if (m.index > last) frag.appendChild(doc.createTextNode(text.slice(last, m.index)));
      const mark = doc.createElement("mark");
      mark.setAttribute("data-mv", "");
      mark.textContent = m[0];
      frag.appendChild(mark);
      marks.push(mark);
      last = m.index + m[0].length;
      if (marks.length > 5000) break;
    }
    if (frag) {
      if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
      node.parentNode?.replaceChild(frag, node);
    }
    if (marks.length > 5000) break;
  }
  return marks;
}

export function loadPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem("mv." + key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function savePref(key: string, value: unknown): void {
  try {
    localStorage.setItem("mv." + key, JSON.stringify(value));
  } catch {
    /* preference only */
  }
}

/** A search-box token for a value that may contain spaces. */
export function opValue(v: string): string {
  return /\s/.test(v) ? `"${v.replace(/"/g, "")}"` : v;
}

/** True on macOS, where ⌘ takes the place of Ctrl. */
export const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent);
/** Ctrl on Windows, ⌘ on a Mac. */
export const modKey = (e: { ctrlKey: boolean; metaKey?: boolean }) => (isMac ? !!e.metaKey : e.ctrlKey);
export const revealLabel = isMac ? "Show in Finder" : "Show in Explorer";
