import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconButton } from "../components/Icon";
import { type FavoritesApi, httpFavorites, useFavorites } from "../hooks/useFavorites";
import { isTyping } from "../lib/platform";
import { loadReaderView, onReaderViewChange } from "../lib/readerView";
import { defaultStorage } from "../lib/theme";
import { formatModel } from "../lib/time";
import { type ArticleSelection, ArticleView } from "./ArticleView";
import { type ChatApi, httpChatApi } from "./chat/api";
import { ChatPane } from "./chat/ChatPane";
import type { Label } from "./chat/events";
import { useChat } from "./chat/useChat";
import { HighlightsStrip } from "./HighlightsStrip";
import { parseHash, writeHash } from "./lib/anchor";
import type { Rect } from "./lib/quote";
import { type ArticleTarget, nearOf } from "./lib/textRange";
import { PaneLayout } from "./PaneLayout";
import { PdfViewer, type Selection, type Target } from "./PdfViewer";
import { openPdf } from "./pdf/pdfjsSource";
import { PdfOpenError, type PdfSource } from "./pdf/source";
import { SelectionBox } from "./SelectionBox";
import { type Caption, fetchCaptions, findCaption } from "./structureApi";
import { type ArticleApi, useArticle } from "./useArticle";
import { type Highlight, type HighlightsApi, httpApi, useHighlights } from "./useHighlights";
import { FileViewer } from "./viewer/FileViewer";
import { listReports, type ReportMeta } from "./viewer/reportsApi";
import { useReports } from "./viewer/useReports";

export interface ReaderItem {
  id: string;
  title: string;
  hook: string;
  url: string;
  type: string;
  has_pdf: boolean;
}

export async function loadItem(id: string): Promise<ReaderItem> {
  const response = await fetch(`/api/items/${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as ReaderItem;
}

const MAX_QUOTE_TEXT = 5000;
const MAX_QUOTE_RECTS = 200;
const MAX_HIGHLIGHT_TEXT = 5000;
const clip = (text: string) => text.slice(0, MAX_HIGHLIGHT_TEXT);
const MAX_MESSAGE = 8000; // the server's cap on a chat message
/** A question about a passage as one message: the passage is clipped to fit, never the question. */
const quoted = (passage: string, question: string) => {
  const room = Math.max(0, MAX_MESSAGE - question.length - "> \n\n".length);
  return `> ${passage.slice(0, room)}\n\n${question}`;
};

async function fetchHealth(): Promise<{ model?: string }> {
  const response = await fetch("/api/health");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as { model?: string };
}

const pdfUrl = (id: string) => `/api/items/${encodeURIComponent(id)}/pdf`;

const OPEN_ERRORS = {
  password: "This PDF is password protected and cannot be opened.",
  invalid: "The file is not a valid PDF.",
  network: "The PDF could not be downloaded.",
} as const;

/** Asks the server to e-mail the paper's EPUB to the Kindle (a fetch by default). */
export type KindleApi = (item: string) => Promise<Response>;

const httpKindle: KindleApi = (item) =>
  fetch(`/api/items/${encodeURIComponent(item)}/kindle`, { method: "POST" });

const KINDLE_FAILED = "L'envoi a échoué, réessayez plus tard.";

/** What the author reads after a send: 409 names the settings missing from `.env`. */
async function kindleOutcome(response: Response): Promise<string> {
  if (response.ok) return "Envoyé. Amazon peut demander une confirmation par e-mail.";
  if (response.status === 409) {
    const { missing = [] } = (await response.json().catch(() => ({}))) as { missing?: string[] };
    return `Réglages manquants dans .env : ${missing.join(", ")}`;
  }
  if (response.status === 404) return "Ce papier n'a pas de version lisible à envoyer.";
  return KINDLE_FAILED;
}

interface Props {
  itemId: string;
  load?: (id: string) => Promise<ReaderItem>;
  open?: (url: string) => Promise<PdfSource>;
  api?: HighlightsApi;
  chatApi?: ChatApi;
  /** Where the captions of figures and tables come from (the structure of the paper). */
  captionsApi?(item: string): Promise<Caption[]>;
  /** Where the model that answers is read from (the API health route by default). */
  health?: () => Promise<{ model?: string }>;
  /** Where the reports the tutor wrote come from (the API by default). */
  reportsApi?(item: string): Promise<ReportMeta[]>;
  /** Where the favorites are kept (the API by default). */
  favoritesApi?: FavoritesApi;
  /** Where the reading view of the paper comes from (the API by default). */
  articleApi?: ArticleApi;
  /** Where the paper is sent to the Kindle (the API by default). */
  kindleApi?: KindleApi;
}

export function ReaderPage({
  itemId,
  load = loadItem,
  open = openPdf,
  api = httpApi,
  chatApi = httpChatApi,
  captionsApi = fetchCaptions,
  health = fetchHealth,
  reportsApi = listReports,
  favoritesApi = httpFavorites,
  articleApi,
  kindleApi = httpKindle,
}: Props) {
  const [item, setItem] = useState<ReaderItem | null>(null);
  const [error, setError] = useState<string | null>(
    itemId ? null : "This item cannot be opened in the reader.",
  );
  const [source, setSource] = useState<PdfSource | null>(null);
  const [page, setPage] = useState(() => parseHash(window.location.hash).page ?? 1);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [articleSelection, setArticleSelection] = useState<ArticleSelection | null>(null);
  const [articleMissing, setArticleMissing] = useState<number[]>([]);
  const [target, setTarget] = useState<Target | null>(null);
  const [articleTarget, setArticleTarget] = useState<ArticleTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { highlights, add, remove, error: saveError } = useHighlights(itemId, api);
  const article = useArticle(itemId, articleApi);
  const [sendingKindle, setSendingKindle] = useState(false);
  const sendToKindle = () => {
    setSendingKindle(true);
    kindleApi(itemId)
      .then(kindleOutcome, () => KINDLE_FAILED)
      .then(setNotice)
      .finally(() => setSendingKindle(false));
  };
  const [view, setView] = useState(() => loadReaderView(defaultStorage()));
  useEffect(() => onReaderViewChange(setView), []);
  // the reading view by default; the PDF when chosen or when the paper has no article
  // The PDF opens fast, the article may not: the PDF shows meanwhile. A ready article takes over
  // unless the reader has started in the PDF; then it waits for a click, never moving them.
  const [inPdf, setInPdf] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new paper or view starts afresh
  useEffect(() => setInPdf(false), [itemId, view]);
  const waiting = view === "lecture" && article.state === "loading";
  const reading = view === "lecture" && article.state === "ready" && !inPdf;
  const markInPdf = () => waiting && setInPdf(true);
  // a figure arXiv could not convert: the PDF view (saved, so the gear brings the reading back)
  const [pendingFigure, setPendingFigure] = useState<{ label: Label | null; near: number }>();
  // the figure seen in the PDF, to come back to it in the article (undefined: no way back offered)
  const [figureBack, setFigureBack] = useState<Label | null>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new paper starts afresh
  useEffect(() => setFigureBack(undefined), [itemId]);
  useEffect(() => {
    if (view === "lecture") setFigureBack(undefined); // back by the gear: no stale way back
  }, [view]);
  // only this paper switches: the saved preference never changes, a new paper starts with it
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new paper starts afresh
  useEffect(() => setView(loadReaderView(defaultStorage())), [itemId]);
  const openFigure = useCallback((label: Label | null, near: number) => {
    setPendingFigure({ label, near });
    setFigureBack(label);
    setView("pdf");
  }, []);
  const backToArticle = () => {
    if (figureBack) {
      const label = `${figureBack.kind} ${figureBack.number}`;
      setArticleTarget({ label, nonce: Date.now() });
    }
    setFigureBack(undefined);
    setView("lecture");
  };
  // a jump waiting for the hidden view would fire when it shows again: drop it
  useEffect(() => {
    if (reading) setTarget(null);
    else {
      setArticleTarget(null);
      setArticleSelection(null);
    }
  }, [reading]);
  const { reports, reload } = useReports(itemId, reportsApi);
  const [viewerOpen, setViewerOpen] = useState(false);
  // once opened, the viewer stays mounted (hidden when closed): the slide is kept
  const [viewerSeen, setViewerSeen] = useState(false);
  useEffect(() => {
    if (viewerOpen) setViewerSeen(true);
  }, [viewerOpen]);
  const [reportId, setReportId] = useState<number | null>(null);
  const onReport = useCallback(async () => {
    const found = await reload();
    if (found[0]) setReportId(found[0].id);
    setViewerOpen(true);
  }, [reload]);
  const chat = useChat(itemId, chatApi, undefined, onReport);
  const favorites = useFavorites(favoritesApi);
  const favorite = favorites.ids.has(itemId);
  // the K key: like the button, only in the reading view, never twice at once
  const kindleKey = useRef(() => {});
  kindleKey.current = () => {
    if (reading && !sendingKindle) sendToKindle(); // where its button is
  };
  const toggleFavorite = useRef(() => {});
  toggleFavorite.current = () => void favorites.toggle(itemId);
  const viewerShown = useRef(viewerOpen);
  viewerShown.current = viewerOpen;

  // S stars or unstars the paper and K sends it to the Kindle, unless you are typing, holding a
  // modifier, or the viewer covers the paper (the change would happen out of sight)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const other =
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || e.defaultPrevented;
      if (other || isTyping(e.target) || viewerShown.current) return;
      const key = e.key.toLowerCase();
      if (key === "s") toggleFavorite.current();
      else if (key === "k") kindleKey.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [model, setModel] = useState("");

  // V opens or closes the viewer, unless you are typing or holding a modifier (like H, home)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const other = e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.defaultPrevented;
      if (e.key.toLowerCase() !== "v" || other || isTyping(e.target)) return;
      setViewerOpen((open) => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let current = true;
    health()
      .then((h) => current && setModel(formatModel(h.model)))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [health]);

  useEffect(() => {
    if (!itemId) return;
    let current = true;
    setError(null);
    load(itemId)
      .then((loaded) => current && setItem(loaded))
      .catch(() => current && setError("This item cannot be opened in the reader."));
    return () => {
      current = false;
    };
  }, [itemId, load]);

  useEffect(() => {
    if (!item?.has_pdf) return;
    let current = true;
    let opened: PdfSource | null = null;
    open(pdfUrl(item.id))
      .then((s) => {
        opened = s;
        if (current) setSource(s);
        else s.destroy();
      })
      .catch((e: unknown) => {
        if (current) setError(OPEN_ERRORS[e instanceof PdfOpenError ? e.reason : "network"]);
      });
    return () => {
      current = false;
      opened?.destroy();
    };
  }, [item, open]);

  // Counts the moves in the PDF: a late answer must not override a later move or paper.
  const moves = useRef(0);

  const changePage = useCallback(
    (p: number) => {
      moves.current += 1;
      setPage(p);
      try {
        window.history.replaceState(null, "", writeHash(itemId, p));
      } catch {
        // the address bar is simply not updated
      }
    },
    [itemId],
  );

  // Every way back to the paper, in the view shown: the page, and the exact place when we know it.
  // The reading view has no pages: a quote or a label, else the page's share of the PDF.
  const pageCount = source?.numPages;
  const goTo = useCallback(
    (p: number, spec: { rects?: Rect[]; quote?: string; label?: string } = {}) => {
      if (waiting) setInPdf(true); // a place in the PDF: the article must not take it away
      changePage(p);
      const { rects, quote, label } = spec;
      if (reading) setArticleTarget({ quote, label, page: p, pageCount, nonce: Date.now() });
      else if (rects?.length || quote) setTarget({ page: p, rects, quote, nonce: Date.now() });
    },
    [changePage, reading, pageCount, waiting],
  );
  // A figure or a table is placed from the structure of the paper, asked for on the first need.
  const captions = useRef<Promise<Caption[]> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new paper has its own captions
  useEffect(() => {
    captions.current = null;
    moves.current += 1;
  }, [itemId]);
  const cite = useCallback(
    (p: number, quote?: string, label?: Label) => {
      if (reading) {
        goTo(p, { quote, label: label && `${label.kind} ${label.number}` });
        return;
      }
      goTo(p, { quote });
      if (!label) return;
      const mine = moves.current;
      captions.current ??= captionsApi(itemId);
      const asked = captions.current;
      void asked.then((all) => {
        if (!all.length && captions.current === asked) captions.current = null; // ask again later
        const found = findCaption(all, label, p);
        if (found && mine === moves.current) goTo(found.page, { rects: [found.rect] });
      });
    },
    [goTo, itemId, captionsApi, reading],
  );
  useEffect(() => {
    if (reading || !pendingFigure) return;
    setPendingFigure(undefined);
    const { label, near } = pendingFigure;
    // first where the figure sits in the article; its caption, once found, moves to it exactly
    const p = pageCount ? Math.min(pageCount, Math.max(1, Math.ceil(near * pageCount))) : page;
    if (label) cite(p, undefined, label);
    else goTo(p, {});
  }, [reading, pendingFigure, cite, goTo, pageCount, page]);
  const getCaptions = useCallback(() => {
    if (captions.current) return captions.current;
    const asked = captionsApi(itemId);
    captions.current = asked;
    // a failed request is not kept: the next figure citation asks again
    asked.catch(() => {
      if (captions.current === asked) captions.current = null;
    });
    return asked;
  }, [captionsApi, itemId]);
  const goToRects = useCallback(
    (p: number, rects?: Rect[], text?: string) => goTo(p, { rects, quote: text }),
    [goTo],
  );
  // A highlight row lands where the highlight is painted: in the reading view by its text, its
  // context and its page; in the PDF by its rects, else its text on its page.
  const goToHighlight = useCallback(
    (h: Highlight) => {
      if (!reading) {
        if (h.page !== null) goTo(h.page, { rects: h.rects ?? undefined, quote: h.text });
        return;
      }
      if (h.page !== null) changePage(h.page);
      setArticleTarget({
        quote: h.text,
        prefix: h.prefix ?? undefined,
        suffix: h.suffix ?? undefined,
        near: nearOf(h.page, pageCount),
        page: h.page ?? undefined,
        pageCount,
        nonce: Date.now(),
      });
    },
    [goTo, changePage, reading, pageCount],
  );
  // the PDF view paints a highlight by its rects only: without them it is flagged, the row still
  // jumps by its text on its page
  const missing = useMemo(
    () =>
      new Set(
        reading
          ? articleMissing
          : highlights.filter((h) => h.page === null || h.rects === null).map((h) => h.id),
      ),
    [reading, articleMissing, highlights],
  );

  const closeBox = () => {
    setSelection(null);
    setArticleSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  if (error) {
    return (
      <div className="reader-shell">
        <header className="page-head reader-head"></header>
        <p role="alert">{error}</p>
      </div>
    );
  }
  if (!item) {
    return (
      <div className="reader-shell">
        <header className="page-head reader-head"></header>
        <p className="muted">Loading…</p>
      </div>
    );
  }

  const strip = (
    <HighlightsStrip
      highlights={highlights}
      missing={missing}
      onGo={goToHighlight}
      onRemove={remove}
    />
  );
  const pdfPane = source ? (
    <>
      <PdfViewer
        source={source}
        page={page}
        onPageChange={changePage}
        onSelection={setSelection}
        highlights={highlights}
        target={target ?? undefined}
        onTargetDone={() => setTarget(null)}
      />
      {strip}
    </>
  ) : (
    <p className="muted">{item.has_pdf ? "Loading the PDF…" : "No PDF for this item"}</p>
  );

  const offer = view === "lecture" && article.state === "ready" && inPdf && (
    <p role="status" className="article-ready">
      Vue lecture prête
      <button type="button" onClick={() => setInPdf(false)}>
        Basculer sur la vue lecture
      </button>
    </p>
  );
  const paperPane =
    waiting && !item.has_pdf ? (
      <p className="muted">Loading the article…</p>
    ) : !reading || !article.article ? (
      <div
        className="pdf-first"
        onWheelCapture={markInPdf}
        onPointerDownCapture={markInPdf}
        onKeyDownCapture={markInPdf}
      >
        {offer}
        {view === "pdf" && figureBack !== undefined && article.state === "ready" && (
          <p role="status" className="article-ready">
            Figure vue dans le PDF
            <button type="button" onClick={backToArticle}>
              Revenir à la vue lecture
            </button>
          </p>
        )}
        {pdfPane}
      </div>
    ) : (
      <>
        <ArticleView
          html={article.article.html}
          target={articleTarget ?? undefined}
          onTargetDone={() => setArticleTarget(null)}
          pageCount={pageCount}
          highlights={highlights}
          onMissing={setArticleMissing}
          onOpenFigure={item.has_pdf ? openFigure : undefined}
          onSelection={setArticleSelection}
          actions={
            <IconButton
              icon="ereader"
              label="Envoyer à ma Kindle"
              shortcut="K"
              disabled={sendingKindle}
              onClick={sendToKindle}
            />
          }
        />
        {strip}
      </>
    );

  return (
    <div className="reader-shell">
      <header className="page-head reader-head">
        <div className="reader-title">
          <h1>{item.title}</h1>
          <IconButton
            icon="star"
            className="star-btn"
            label={favorite ? "Remove from favorites" : "Add to favorites"}
            pressed={favorite}
            shortcut="S"
            onClick={() => toggleFavorite.current()}
          />
        </div>
        <p className="hook">
          <strong>{item.hook}</strong>
        </p>
      </header>
      {notice && (
        <p role="status" className="muted">
          {notice}
        </p>
      )}
      {saveError && (
        <p role="status" className="muted">
          The highlight could not be saved.
        </p>
      )}
      <PaneLayout
        pdf={paperPane}
        chat={
          <ChatPane
            chat={chat}
            onGo={goToRects}
            onCite={cite}
            model={model}
            itemId={itemId}
            viewer={{
              available: reports.length > 0,
              open: viewerOpen,
              onToggle: () => setViewerOpen((open) => !open),
            }}
          />
        }
      />
      {viewerSeen && (
        <FileViewer
          open={viewerOpen}
          source={source}
          captions={getCaptions}
          onOpenPdf={(c) => {
            cite(c.page, c.quote, c.label);
            setViewerOpen(false);
          }}
          itemId={itemId}
          reports={reports}
          selectedId={reportId ?? reports[0]?.id ?? null}
          onSelect={setReportId}
          onClose={() => setViewerOpen(false)}
          onChanged={() => void reload()}
        />
      )}
      {selection && (
        <SelectionBox
          anchor={selection.anchor}
          onAsk={(question) => {
            if (chat.streaming) {
              setNotice("Wait for the current answer to finish before asking again.");
              return;
            }
            setNotice(null);
            void add({
              page: selection.quote.page,
              color: "yellow",
              text: clip(selection.quote.text),
              rects: selection.quote.rects,
            });
            void chat.send({
              kind: "ask_agent",
              quote: {
                text: selection.quote.text.slice(0, MAX_QUOTE_TEXT),
                page: selection.quote.page,
                rects: selection.quote.rects.slice(0, MAX_QUOTE_RECTS),
              },
              question,
            });
            closeBox();
          }}
          onHighlight={(color) => {
            void add({
              page: selection.quote.page,
              color,
              text: clip(selection.quote.text),
              rects: selection.quote.rects,
            });
            closeBox();
          }}
          onCopy={() => {
            navigator.clipboard?.writeText(selection.quote.text).catch(() => {});
            closeBox();
          }}
          onClose={closeBox}
        />
      )}
      {articleSelection && (
        <SelectionBox
          anchor={articleSelection.anchor}
          onAsk={(question) => {
            if (chat.streaming) {
              setNotice("Wait for the current answer to finish before asking again.");
              return;
            }
            setNotice(null);
            const { text, prefix, suffix } = articleSelection;
            void add({ color: "yellow", text: clip(text), prefix, suffix });
            // shortcut: the article has no PDF page, so the passage goes as a quoted message
            void chat.send({ kind: "text", text: quoted(text, question) });
            closeBox();
          }}
          onHighlight={(color) => {
            const { text, prefix, suffix } = articleSelection;
            void add({ color, text: clip(text), prefix, suffix });
            closeBox();
          }}
          onCopy={() => {
            navigator.clipboard?.writeText(articleSelection.text).catch(() => {});
            closeBox();
          }}
          onClose={closeBox}
        />
      )}
    </div>
  );
}
