export type ReaderView = "lecture" | "pdf";
const KEY = "veille-reader-view";
const EVENT = "veille-reader-view";

export function loadReaderView(storage: Pick<Storage, "getItem"> | null): ReaderView {
  try {
    return storage?.getItem(KEY) === "pdf" ? "pdf" : "lecture";
  } catch {
    return "lecture";
  }
}

/** Remembers the view and tells the open reader page, which switches without a reload. */
export function saveReaderView(storage: Pick<Storage, "setItem"> | null, view: ReaderView): void {
  try {
    storage?.setItem(KEY, view);
  } catch {
    // the choice is simply not remembered
  }
  window.dispatchEvent(new CustomEvent<ReaderView>(EVENT, { detail: view }));
}

/** Calls `listener` on every saved view; returns the function that stops listening. */
export function onReaderViewChange(listener: (view: ReaderView) => void): () => void {
  const handle = (e: Event) => listener((e as CustomEvent<ReaderView>).detail);
  window.addEventListener(EVENT, handle);
  return () => window.removeEventListener(EVENT, handle);
}
