import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTapToShow } from "../lib/tapToShow";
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
  /** A figure arXiv could not convert: its label (null when its caption names none) and where
   * it sits in the article (0 to 1), so the reader shows it in the PDF. */
  onOpenFigure?(label: Label | null, near: number): void;
}

const MISSING_LABEL = "Figure non convertie par arXiv — voir dans le PDF";

/** "Figure 3.1", "Figure A.2" or "Table S1" from the nearest figure caption that names one. */
function figureLabel(el: Element): Label | null {
  for (let fig = el.closest("figure"); fig; fig = fig.parentElement?.closest("figure") ?? null) {
    const caption = fig.querySelector(":scope > figcaption")?.textContent ?? "";
    const [, kind = "", number = ""] =
      /^\s*(Figure|Fig\.?|Table)\s*((?:[A-Z]\.?)?\d+(?:\.\d+)*)/i.exec(caption) ?? [];
    if (number) return { kind: /^tab/i.test(kind) ? "table" : "figure", number };
  }
  return null;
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
  // the range's text, like the context below and the search: hidden footnote text included
  const text = range.toString().replace(/\s+/g, " ").trim();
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
    const href = link.getAttribute("href")?.slice(1) ?? "";
    let id = href;
    try {
      id = decodeURIComponent(href);
    } catch {
      // a malformed escape: the id as written
    }
    root.current.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView?.();
  };
  const [approx, setApprox] = useState(false);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [where, setWhere] = useState("");
  const tap = useTapToShow(html);
  // Where the reader is, for the toolbar: the section, the PDF page it matches (by position, an
  // estimate) and how far into the article, measured at the scroll and when the article changes.
  const locate = () => {
    const box = scroller.current;
    if (!box) return;
    const section = headings.filter((h) => h.offsetTop <= box.scrollTop + 8).at(-1);
    const middle = (box.scrollTop + box.clientHeight / 2) / Math.max(1, box.scrollHeight);
    const room = box.scrollHeight - box.clientHeight;
    const parts = [
      section?.textContent?.trim(),
      pageCount &&
        `≈ p. ${Math.min(pageCount, Math.max(1, Math.ceil(middle * pageCount)))}/${pageCount}`,
      `${room > 0 ? Math.round((100 * box.scrollTop) / room) : 100} %`,
    ];
    setWhere(parts.filter(Boolean).join(" · "));
  };
  useEffect(locate, [headings, pageCount]); // measured again for a new article
  // and when the height changes without a scroll: figures loading, a pane resized
  // biome-ignore lint/correctness/useExhaustiveDependencies: locate reads the latest headings
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !scroller.current || !root.current) return;
    const observer = new ResizeObserver(() => locate());
    observer.observe(scroller.current);
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [headings, pageCount]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the headings change with the html
  useLayoutEffect(() => {
    setHeadings(Array.from(root.current?.querySelectorAll<HTMLElement>("h2, h3") ?? []));
    // the label is CSS (::after), so it never joins the article's text, quotes or speech
    for (const marker of root.current?.querySelectorAll(".ltx_missing_image") ?? []) {
      const attributes: [string, string][] = [
        ["role", "button"],
        ["tabindex", "0"],
        ["aria-label", MISSING_LABEL],
      ];
      for (const [name, value] of attributes) {
        if (onOpenFigure) marker.setAttribute(name, value);
        else marker.removeAttribute(name);
      }
    }
  }, [html, Boolean(onOpenFigure)]);
  const openFigure = (target: EventTarget) => {
    const marker = (target as Element).closest?.(".ltx_missing_image");
    if (!marker || !onOpenFigure || !root.current) return false;
    const height = root.current.scrollHeight;
    // from the article's top (offsetTop would count from a table cell holding the marker)
    const top = marker.getBoundingClientRect().top - root.current.getBoundingClientRect().top;
    const near = height > 0 ? top / height : 0;
    onOpenFigure(figureLabel(marker), Math.min(1, Math.max(0, near)));
    return true;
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
      {/* hidden like the PDF's toolbar until the mouse reaches the top edge, a click on the
          paper or a hint shows it */}
      <div className={`article-toolbar pdf-toolbar${approx || tap.shown ? " is-shown" : ""}`}>
        <OutlineMenu source={outline} onGo={(i) => headings[i]?.scrollIntoView?.()} />
        {actions}
        {where && <span className="article-where muted">{where}</span>}
        {approx && (
          <span role="status" className="article-hint muted">
            Position approchée
          </span>
        )}
      </div>
      {/* a click anywhere on the paper, margins too, shows the toolbar (mouse only: Tab reaches
          the toolbar through :focus-within) */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
      <div
        ref={scroller}
        className="article-scroll"
        onScroll={locate}
        onMouseDown={tap.onMouseDown}
        onClick={tap.onClick}
        onDoubleClick={tap.onDoubleClick}
      >
        <article
          ref={root}
          className="article-view"
          onClick={follow}
          onMouseUp={report}
          onKeyUp={(e) => e.shiftKey && report()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && openFigure(e.target)) e.preventDefault();
          }}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the server
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
