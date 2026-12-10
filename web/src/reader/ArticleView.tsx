import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { OutlineMenu } from "./OutlineMenu";

/** The reading view of a paper: its article html, already sanitised by the server. */
export function ArticleView({ html }: { html: string }) {
  const root = useRef<HTMLElement>(null);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the headings change with the html
  useLayoutEffect(() => {
    setHeadings(Array.from(root.current?.querySelectorAll<HTMLElement>("h2, h3") ?? []));
  }, [html]);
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
      </div>
      <div className="article-scroll">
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
