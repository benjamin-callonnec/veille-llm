import { MIN_CHARS, normalise } from "./locate";

/** Where to go in the reading view: a quote, else a figure or table label, else the page ratio. */
export interface ArticleTarget {
  quote?: string;
  /** "figure 2" or "table 1". */
  label?: string;
  page?: number;
  pageCount?: number;
  nonce: number;
}

/** The normalised text under a root, with the DOM place of each of its characters. */
function flatten(root: HTMLElement) {
  let flat = "";
  const at: { node: Text; start: number; end: number }[] = [];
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

/**
 * The range of a quote in the text under a root, by normalised text (layout, hyphens and case
 * never matter): the first match, or the one whose surroundings best match the prefix and suffix.
 * Null when the quote is too short to prove anything or is not there.
 */
export function findText(
  root: HTMLElement,
  quote: string,
  context: { prefix?: string; suffix?: string } = {},
): Range | null {
  const needle = normalise(quote);
  if (needle.length < MIN_CHARS) return null;
  const { flat, at } = flatten(root);
  const prefix = normalise(context.prefix ?? "");
  const suffix = normalise(context.suffix ?? "");
  let best = -1;
  let bestScore = -1;
  for (let i = flat.indexOf(needle); i >= 0; i = flat.indexOf(needle, i + 1)) {
    const end = i + needle.length;
    const score =
      shared(flat.slice(Math.max(0, i - prefix.length), i), prefix, true) +
      shared(flat.slice(end, end + suffix.length), suffix, false);
    if (score > bestScore) [best, bestScore] = [i, score];
    if (!prefix && !suffix) break;
  }
  const first = at[best];
  const last = at[best + needle.length - 1];
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, first.start);
  range.setEnd(last.node, last.end);
  return range;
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
