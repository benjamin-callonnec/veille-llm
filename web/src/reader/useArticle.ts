import { useEffect, useState } from "react";

/** Asks the server for the reading view of a paper (a fetch by default). */
export type ArticleApi = (item: string) => Promise<Response>;

const httpArticle: ArticleApi = (item) => fetch(`/api/items/${encodeURIComponent(item)}/article`);

export interface ArticleState {
  state: "loading" | "ready" | "missing";
  article?: { html: string; title: string };
}

/** The article of a paper; anything but a 200 (404 no_html, 502 fetch_failed, offline) is missing. */
export function useArticle(itemId: string, api: ArticleApi = httpArticle): ArticleState {
  const [result, setResult] = useState<ArticleState>({ state: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per paper
  useEffect(() => {
    let current = true;
    setResult({ state: "loading" });
    api(itemId)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const { html, title } = (await r.json()) as { html: string; title: string };
        if (current) setResult({ state: "ready", article: { html, title } });
      })
      .catch(() => current && setResult({ state: "missing" }));
    return () => {
      current = false;
    };
  }, [itemId]);
  return result;
}
