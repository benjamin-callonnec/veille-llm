import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Label } from "./chat/events";
import { FLASH_MS } from "./lib/goto";
import {
  type ArticleTarget,
  findIn,
  findLabel,
  findText,
  flattenText,
  nearOf,
} from "./lib/textRange";
import { OutlineMenu } from "./OutlineMenu";

/** A highlight as the reading view places it: by its text, and its context when it has one. */
export type ArticleHighlight = {
  id: number;
  /** The PDF page, a position hint when the text is found more than once. */
  page: number | null;
  color: string;
  text: string;
  prefix: string | null;
  suffix: string | null;
};

/** A passage selected in the article, with the text around it to find it again. */
export type ArticleSelection = {
  text: string;
  prefix: string;
  suffix: string;
  anchor: { x: number; y: number };
};

const CONTEXT_CHARS = 30;
const COLORS = ["yellow", "green", "red"] as const;

interface Props {
  /** The article html, already sanitised by the server. */
  html: string;
  /** Where to go: scroll to it and flash it for a moment; a new nonce restarts it. */
  target?: ArticleTarget;
  onTargetDone?(): void;
  /** The page count of the PDF, to place a highlight by its page when its text repeats. */
  pageCount?: number;
  highlights?: ArticleHighlight[];
  /** The ids of the highlights not found in the article (never moved or dropped for that). */
  onMissing?(ids: number[]): void;
  onSelection?(selection: ArticleSelection | null): void;
  /** Buttons shown in the toolbar, after the outline. */
  actions?: ReactNode;
  /** A figure arXiv could not convert: the reader shows it in the PDF. */
  onOpenFigure?(label: Label): void;
}

const MISSING_TEXT = "Figure non convertie par arXiv — voir dans le PDF";

/** "Figure 3.1" or "Table 2" from the caption of the figure holding `el`, null without one. */
function figureLabel(el: Element): Label | null {
  const caption = el.closest("figure")?.querySelector(":scope > figcaption")?.textContent ?? "";
  const match = /^\s*(Figure|Fig\.?|Table)\s*(\d+(?:\.\d+)*)/i.exec(caption);
  const [, kind = "", number = ""] = match ?? [];
  if (!number) return null;
  return { kind: /^tab/i.test(kind) ? "table" : "figure", number };
}

/** Flashes a range with the CSS Custom Highlight API, where the browser has it; returns the undo. */
function flash(range: Range): () => void {
  if (typeof CSS === "undefined" || !CSS.highlights) return () => {};
  CSS.highlights.set("flash", new Highlight(range));
  return () => CSS.highlights.delete("flash");
}

/** Paints the highlights, one CSS highlight per colour where the browser has the API; returns the
 * ids it could not place and the undo. */
function paint(
  root: HTMLElement,
  highlights: ArticleHighlight[],
  pageCount: number | undefined,
): [number[], () => void] {
  const missing: number[] = [];
  const ranges = new Map<string, Range[]>();
  const text = flattenText(root);
  for (const h of highlights) {
    const range = findIn(text, h.text, {
      prefix: h.prefix ?? "",
      suffix: h.suffix ?? "",
      near: nearOf(h.page, pageCount),
    });
    if (range) ranges.set(h.color, [...(ranges.get(h.color) ?? []), range]);
    else missing.push(h.id);
  }
  if (typeof CSS === "undefined" || !CSS.highlights) return [missing, () => {}];
  const registry = CSS.highlights;
  for (const [color, list] of ranges) registry.set(`hl-${color}`, new Highlight(...list));
  return [
    missing,
    () => {
      for (const c of COLORS) registry.delete(`hl-${c}`);
    },
  ];
}

/** The selected passage under a root, with the article text just before and after it. */
function selected(root: HTMLElement): ArticleSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (!text) return null;
  const around = document.createRange();
  around.selectNodeContents(root);
  around.setEnd(range.startContainer, range.startOffset);
  const prefix = around.toString().slice(-CONTEXT_CHARS);
  around.selectNodeContents(root);
  around.setStart(range.endContainer, range.endOffset);
  const suffix = around.toString().slice(0, CONTEXT_CHARS);
  const box = range.getBoundingClientRect();
  return { text, prefix, suffix, anchor: { x: box.right, y: box.bottom } };
}

/** The reading view of a paper. */
export function ArticleView({
  html,
  target,
  onTargetDone,
  pageCount,
  highlights,
  onMissing,
  onSelection,
  actions,
  onOpenFigure,
}: Props) {
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const done = useRef(onTargetDone);
  done.current = onTargetDone;
  const missed = useRef(onMissing);
  missed.current = onMissing;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ranges change with the html
  useEffect(() => {
    if (!root.current || !highlights) return;
    const [missing, undo] = paint(root.current, highlights, pageCount);
    missed.current?.(missing);
    return undo;
  }, [highlights, html, pageCount]);
  const report = () => root.current && onSelection?.(selected(root.current));
  // An in-page link must not replace the reader's own url hash (#item=…&page=…).
  const follow = (e: MouseEvent) => {
    if (openFigure(e.target)) return;
    const link = (e.target as Element).closest?.('a[href^="#"]');
    if (!link || !root.current) return;
    e.preventDefault();
    const id = decodeURIComponent(link.getAttribute("href")?.slice(1) ?? "");
    root.current.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView?.();
  };
  const [approx, setApprox] = useState(false);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the headings change with the html
  useLayoutEffect(() => {
    setHeadings(Array.from(root.current?.querySelectorAll<HTMLElement>("h2, h3") ?? []));
    for (const marker of root.current?.querySelectorAll(".ltx_missing_image") ?? []) {
      marker.setAttribute("role", "button");
      marker.setAttribute("tabindex", "0");
      marker.textContent = MISSING_TEXT;
    }
  }, [html]);
  const openFigure = (target: EventTarget) => {
    const marker = (target as Element).closest?.(".ltx_missing_image");
    const label = marker && figureLabel(marker);
    if (label) onOpenFigure?.(label);
    return Boolean(marker);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new nonce restarts the jump
  useEffect(() => {
    const el = root.current;
    const box = scroller.current;
    if (!target || !el || !box) return;
    const { quote, prefix, suffix, near } = target;
    let range = quote ? findText(el, quote, { prefix, suffix, near }) : null;
    const figure = !range && target.label ? findLabel(el, target.label) : null;
    if (figure) {
      range = document.createRange();
      range.selectNode(figure);
    }
    let undo = () => {};
    if (range) {
      const top = range.getBoundingClientRect().top - box.getBoundingClientRect().top;
      box.scrollTo({ top: Math.max(0, box.scrollTop + top - box.clientHeight / 3) });
      undo = flash(range);
    } else if (target.page && target.pageCount) {
      box.scrollTo({ top: ((target.page - 1) / target.pageCount) * box.scrollHeight });
      setApprox(true);
    } else {
      done.current?.();
      return;
    }
    const timer = setTimeout(() => {
      undo();
      setApprox(false);
      done.current?.();
    }, FLASH_MS);
    return () => {
      clearTimeout(timer);
      undo();
      setApprox(false);
    };
  }, [target?.nonce, html]);

  // the outline menu reads entries from a source; here an entry's "page" is the heading's index
  const outline = useMemo(
    () => ({
      outline: async () => headings.map((h, page) => ({ title: h.textContent ?? "", page })),
    }),
    [headings],
  );
  return (
    <div className="article-pane">
      <div className="article-toolbar">
        <OutlineMenu source={outline} onGo={(i) => headings[i]?.scrollIntoView?.()} />
        {actions}
        {approx && (
          <span role="status" className="article-hint muted">
            Position approchée
          </span>
        )}
      </div>
      <div ref={scroller} className="article-scroll">
        <article
          ref={root}
          className="article-view"
          onClick={follow}
          onMouseUp={report}
          onKeyUp={(e) => e.shiftKey && report()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && openFigure(e.target)}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the server
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
