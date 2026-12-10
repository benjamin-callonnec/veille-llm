import { expect, test, vi } from "vitest";
import { loadReaderView, onReaderViewChange, saveReaderView } from "./readerView";

const store = (value: string | null) => ({ getItem: () => value });

test("defaults to the reading view", () => {
  expect(loadReaderView(null)).toBe("lecture");
  expect(loadReaderView(store(null))).toBe("lecture");
  expect(loadReaderView(store("garbage"))).toBe("lecture");
  expect(
    loadReaderView({
      getItem: () => {
        throw new Error("denied");
      },
    }),
  ).toBe("lecture");
});

test("a saved view is read back", () => {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
  };
  saveReaderView(storage, "pdf");
  expect(memory.get("veille-reader-view")).toBe("pdf");
  expect(loadReaderView(storage)).toBe("pdf");
});

test("saving announces the new view, even when the storage fails", () => {
  const seen = vi.fn();
  const stop = onReaderViewChange(seen);
  saveReaderView(
    {
      setItem: () => {
        throw new Error("denied");
      },
    },
    "pdf",
  );
  expect(seen).toHaveBeenCalledWith("pdf");
  stop();
  saveReaderView(null, "lecture");
  expect(seen).toHaveBeenCalledTimes(1);
});
