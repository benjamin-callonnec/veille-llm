import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FLASH_MS } from "./lib/goto";
import { type ArticleTarget, findLabel, findText } from "./lib/textRange";
import { OutlineMenu } from "./OutlineMenu";

interface Props {
  /** The article html, already sanitised by the server. */
  html: string;
  /** Where to go: scroll to it and flash it for a moment; a new nonce restarts it. */
  target?: ArticleTarget;
  onTargetDone?(): void;
}

/** Flashes a range with the CSS Custom Highlight API, where the browser has it; returns the undo. */
function flash(range: Range): () => void {
  if (typeof CSS === "undefined" || !CSS.highlights) return () => {};
  CSS.highlights.set("flash", new Highlight(range));
  return () => CSS.highlights.delete("flash");
}

/** The reading view of a paper. */
export function ArticleView({ html, target, onTargetDone }: Props) {
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const done = useRef(onTargetDone);
  done.current = onTargetDone;
  const [approx, setApprox] = useState(false);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the headings change with the html
  useLayoutEffect(() => {
    setHeadings(Array.from(root.current?.querySelectorAll<HTMLElement>("h2, h3") ?? []));
  }, [html]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new nonce restarts the jump
  useEffect(() => {
    const el = root.current;
    const box = scroller.current;
    if (!target || !el || !box) return;
    let range = target.quote ? findText(el, target.quote) : null;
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
          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the server
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
