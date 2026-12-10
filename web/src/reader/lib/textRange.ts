import { MIN_CHARS, normalise } from "./locate";

/** Where to go in the reading view: a quote, else a figure or table label, else the page ratio. */
export interface ArticleTarget {
  quote?: string;
  /** "figure 2" or "table 1". */
  label?: string;
  page?: number;
  pageCount?: number;
  /** The context of a highlight, to land on the occurrence it is painted on. */
  prefix?: string;
  suffix?: string;
  near?: number;
  nonce: number;
}

/** The normalised text under a root, with the DOM place of each of its characters. */
export interface FlatText {
  flat: string;
  at: { node: Text; start: number; end: number }[];
}

export function flattenText(root: HTMLElement): FlatText {
  let flat = "";
  const at: FlatText["at"] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    let offset = 0;
    for (const ch of node.data) {
      const n = normalise(ch);
      for (let k = 0; k < n.length; k++) at.push({ node, start: offset, end: offset + ch.length });
      flat += n;
      offset += ch.length;
    }
  }
  return { flat, at };
}

/** How many characters two strings share at their end (`fromEnd`) or at their start. */
function shared(a: string, b: string, fromEnd: boolean): number {
  let n = 0;
  const len = Math.min(a.length, b.length);
  while (n < len && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++;
  return n;
}

/** Where a PDF page sits in a document, in 0..1: the middle of its share. */
export function nearOf(page: number | null | undefined, pageCount: number | undefined) {
  return page && pageCount ? (page - 0.5) / pageCount : undefined;
}

export interface TextContext {
  prefix?: string;
  suffix?: string;
  /** Where in the document (0..1) to prefer a match when the context does not decide. */
  near?: number;
}

/** The DOM range of `length` normalised characters from `start`, null when out of the text. */
function rangeAt({ at }: FlatText, start: number, length: number): Range | null {
  const first = at[start];
  const last = at[start + length - 1];
  if (start < 0 || !first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, first.start);
  range.setEnd(last.node, last.end);
  return range;
}

/**
 * The range of a quote in a flattened text, by normalised text (layout, hyphens and case never
 * matter): the match whose surroundings best match the prefix and suffix, then the one closest to
 * `near`, else the first. A quote too short to prove anything is found only with its whole
 * context around it. Null when it is not there.
 */
export function findIn(text: FlatText, quote: string, context: TextContext = {}): Range | null {
  const { flat } = text;
  const needle = normalise(quote);
  const prefix = normalise(context.prefix ?? "");
  const suffix = normalise(context.suffix ?? "");
  if (!needle) return null;
  if (needle.length < MIN_CHARS) {
    const whole = prefix + needle + suffix;
    if (whole.length < MIN_CHARS) return null;
    const i = flat.indexOf(whole);
    return i < 0 ? null : rangeAt(text, i + prefix.length, needle.length);
  }
  const { near } = context;
  let best = -1;
  let bestScore = -1;
  let bestGap = Infinity;
  for (let i = flat.indexOf(needle); i >= 0; i = flat.indexOf(needle, i + 1)) {
    const end = i + needle.length;
    const score =
      shared(flat.slice(Math.max(0, i - prefix.length), i), prefix, true) +
      shared(flat.slice(end, end + suffix.length), suffix, false);
    const gap = near === undefined ? 0 : Math.abs(i / flat.length - near);
    if (score > bestScore || (score === bestScore && gap < bestGap))
      [best, bestScore, bestGap] = [i, score, gap];
    if (!prefix && !suffix && near === undefined) break;
  }
  return rangeAt(text, best, needle.length);
}

/** `findIn` on the text under a root. */
export function findText(root: HTMLElement, quote: string, context: TextContext = {}) {
  return findIn(flattenText(root), quote, context);
}

/** The figure whose caption starts with a label ("figure 2", "table 1"), any case; never "Figure 21". */
export function findLabel(root: HTMLElement, label: string): HTMLElement | null {
  const escaped = label
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  const pattern = new RegExp(`^${escaped}(?!\\.?\\d)`, "i");
  for (const figure of root.querySelectorAll<HTMLElement>("figure")) {
    const caption = figure.querySelector(":scope > figcaption")?.textContent?.trim() ?? "";
    if (pattern.test(caption)) return figure;
  }
  return null;
}
