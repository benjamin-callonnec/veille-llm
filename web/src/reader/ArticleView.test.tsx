import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ArticleView } from "./ArticleView";

afterEach(cleanup);

const html =
  '<h2 id="S1">1 Introduction</h2><p>Body text.</p><h3 id="S1.SS1">1.1 Setting</h3><p>More.</p>';

test("renders the server's article html", () => {
  const { container } = render(<ArticleView html={html} />);
  const article = container.querySelector("article.article-view");
  expect(article?.querySelector("h2")?.textContent).toBe("1 Introduction");
  expect(screen.getByText("Body text.")).toBeTruthy();
});

test("the outline lists the h2 and h3 headings and scrolls to one", async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  render(<ArticleView html={html} />);
  await userEvent.click(await screen.findByRole("button", { name: "Outline" }));
  const entries = screen.getAllByRole("listitem").map((li) => li.textContent);
  expect(entries).toEqual(["1 Introduction", "1.1 Setting"]);
  await userEvent.click(screen.getByRole("button", { name: "1.1 Setting" }));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect((scroll.mock.contexts[0] as Element).id).toBe("S1.SS1");
});

test("the outline closes on a click outside it or on Escape", async () => {
  render(<ArticleView html={html} />);
  const toggle = await screen.findByRole("button", { name: "Outline" });
  await userEvent.click(toggle);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  await userEvent.click(screen.getByText("Body text."));
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  await userEvent.click(toggle);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
});

test("the toolbar shows the actions it is given", () => {
  render(<ArticleView html={html} actions={<button type="button">Act</button>} />);
  expect(screen.getByRole("button", { name: "Act" })).toBeTruthy();
});

test("no outline without headings", () => {
  render(<ArticleView html="<p>Only text.</p>" />);
  expect(screen.queryByRole("button", { name: "Outline" })).toBeNull();
});

const body = "<p>Intro.</p><p>We train a large <em>language</em> model on text.</p>";

const scrollSpy = () => {
  const scrollTo = vi.fn();
  Element.prototype.scrollTo = scrollTo as unknown as Element["scrollTo"];
  Range.prototype.getBoundingClientRect = () => ({ top: 500 }) as DOMRect;
  return scrollTo;
};

test("a target quote is scrolled to a third of the viewport, then done", async () => {
  vi.useFakeTimers();
  try {
    const scrollTo = scrollSpy();
    const done = vi.fn();
    render(
      <ArticleView
        html={body}
        target={{ quote: "large language model", nonce: 1 }}
        onTargetDone={done}
      />,
    );
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Position approchée")).toBeNull();
    expect(done).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(3500));
    expect(done).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test("an unknown quote falls back to the page ratio with a hint", () => {
  const scrollTo = scrollSpy();
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => 1000,
  });
  render(
    <ArticleView
      html={body}
      target={{ quote: "nowhere in this text", page: 3, pageCount: 5, nonce: 1 }}
    />,
  );
  expect(scrollTo).toHaveBeenCalledWith({ top: 400 });
  expect(screen.getByText("Position approchée")).toBeTruthy();
});

test("nothing to go to is done at once", () => {
  const scrollTo = scrollSpy();
  const done = vi.fn();
  render(
    <ArticleView
      html={body}
      target={{ quote: "nowhere in this text", nonce: 1 }}
      onTargetDone={done}
    />,
  );
  expect(scrollTo).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledTimes(1);
});

test("selecting text reports it with 30 characters of context on each side", () => {
  Range.prototype.getBoundingClientRect = () => ({ right: 40, bottom: 60 }) as DOMRect;
  const onSelection = vi.fn();
  const long =
    "<p>Some opening words that come first.</p><p>We train a large language model on" +
    " a great deal of text, then we test it.</p>";
  const { container } = render(<ArticleView html={long} onSelection={onSelection} />);
  const p = container.querySelectorAll("p")[1] as HTMLElement;
  const text = p.firstChild as Text;
  const start = text.data.indexOf("language");
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + "language model".length);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  fireEvent.mouseUp(container.querySelector("article") as HTMLElement);
  expect(onSelection).toHaveBeenLastCalledWith({
    text: "language model",
    prefix: "t come first.We train a large ",
    suffix: " on a great deal of text, then",
    anchor: { x: 40, y: 60 },
  });
  window.getSelection()?.removeAllRanges();
  fireEvent.mouseUp(container.querySelector("article") as HTMLElement);
  expect(onSelection).toHaveBeenLastCalledWith(null);
});

test("highlights are painted one Highlight per colour, and the unplaced ones are reported", () => {
  const registry = new Map<string, { ranges: Range[] }>();
  vi.stubGlobal("CSS", { highlights: registry });
  vi.stubGlobal(
    "Highlight",
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  try {
    const onMissing = vi.fn();
    const hl = (id: number, color: string, text: string) => ({
      id,
      page: null,
      color,
      text,
      prefix: null,
      suffix: null,
    });
    const { unmount } = render(
      <ArticleView
        html={body}
        highlights={[
          hl(1, "yellow", "large language model"),
          hl(2, "yellow", "model on text"),
          hl(3, "green", "nowhere in this text"),
        ]}
        onMissing={onMissing}
      />,
    );
    expect(registry.get("hl-yellow")?.ranges.map(String)).toEqual([
      "large language model",
      "model on text",
    ]);
    expect(registry.has("hl-green")).toBe(false);
    expect(onMissing).toHaveBeenLastCalledWith([3]);
    unmount();
    expect(registry.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a highlight with context is painted on the right occurrence", () => {
  const registry = new Map<string, { ranges: Range[] }>();
  vi.stubGlobal("CSS", { highlights: registry });
  vi.stubGlobal(
    "Highlight",
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  try {
    const { container } = render(
      <ArticleView
        html="<p>First the model is small.</p><p>Then the model is large.</p>"
        highlights={[
          {
            id: 1,
            page: null,
            color: "red",
            text: "the model is",
            prefix: "Then ",
            suffix: " large",
          },
        ]}
      />,
    );
    const [range] = registry.get("hl-red")?.ranges ?? [];
    expect(range?.startContainer).toBe(container.querySelectorAll("p")[1]?.firstChild);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an old highlight found twice is painted where its page sits in the article", () => {
  const registry = new Map<string, { ranges: Range[] }>();
  vi.stubGlobal("CSS", { highlights: registry });
  vi.stubGlobal(
    "Highlight",
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  try {
    const filler = "<p>Filler text that only takes room in the article.</p>".repeat(8);
    const { container } = render(
      <ArticleView
        html={`<p>the model is small</p>${filler}<p>the model is small</p>`}
        pageCount={10}
        highlights={[
          { id: 1, page: 9, color: "red", text: "the model is small", prefix: null, suffix: null },
        ]}
      />,
    );
    const [range] = registry.get("hl-red")?.ranges ?? [];
    const paragraphs = container.querySelectorAll("p");
    expect(range?.startContainer).toBe(paragraphs[paragraphs.length - 1]?.firstChild);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an in-page link scrolls to its target and keeps the reader's url hash", () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  window.location.hash = "#item=a1&page=3";
  render(<ArticleView html={'<p><a href="#S2.SS1">2.1</a></p><h2 id="S2.SS1">Method</h2>'} />);
  fireEvent.click(screen.getByText("2.1"));
  expect(window.location.hash).toBe("#item=a1&page=3");
  expect(scroll).toHaveBeenCalledTimes(1);
  expect((scroll.mock.contexts[0] as Element).id).toBe("S2.SS1");
});

test("a picture arXiv could not convert offers to see its figure in the PDF", async () => {
  const onOpenFigure = vi.fn();
  const html =
    '<figure><figure class="ltx_figure_panel"><span class="ltx_missing_image"></span>' +
    "<figcaption>(a)</figcaption></figure><figcaption>Figure A.2: A plot.</figcaption></figure>";
  render(<ArticleView html={html} onOpenFigure={onOpenFigure} />);
  const marker = screen.getByRole("button", { name: /voir dans le PDF/ });
  expect(marker.textContent).toBe(""); // the label is CSS, never text of the article
  await userEvent.click(marker);
  expect(onOpenFigure).toHaveBeenCalledWith({ kind: "figure", number: "A.2" }, 0);
  marker.focus();
  await userEvent.keyboard(" ");
  expect(onOpenFigure).toHaveBeenCalledTimes(2);
});

test("a marker without a caption still opens the PDF; without a handler it is no button", async () => {
  const onOpenFigure = vi.fn();
  const html = '<p>x</p><span class="ltx_missing_image"></span>';
  const { rerender } = render(<ArticleView html={html} onOpenFigure={onOpenFigure} />);
  await userEvent.click(screen.getByRole("button", { name: /voir dans le PDF/ }));
  expect(onOpenFigure).toHaveBeenCalledWith(null, 0);
  rerender(<ArticleView html={`${html} `} />);
  expect(screen.queryByRole("button", { name: /voir dans le PDF/ })).toBeNull();
});

test("the toolbar says where the reader is: section, approximate page, progress", () => {
  const { container } = render(
    <ArticleView
      html={'<h2 id="S1">1 Intro</h2><p>a</p><h2 id="S2">2 Method</h2><p>b</p>'}
      pageCount={10}
    />,
  );
  const [first, second] = Array.from(container.querySelectorAll("h2"));
  Object.defineProperty(first, "offsetTop", { value: 0 });
  Object.defineProperty(second, "offsetTop", { value: 500 });
  const scroller = container.querySelector(".article-scroll") as HTMLElement;
  Object.defineProperty(scroller, "scrollHeight", { value: 1000 });
  Object.defineProperty(scroller, "clientHeight", { value: 200 });
  scroller.scrollTop = 600;
  fireEvent.scroll(scroller);
  expect(screen.getByText("2 Method · ≈ p. 7/10 · 75 %")).toBeTruthy();
  expect(container.querySelector(".article-toolbar")?.className).toContain("pdf-toolbar");
});

test("a click on the paper shows the toolbar, another hides it; links and selections do not", async () => {
  const { container } = render(<ArticleView html={'<p>Body text. <a href="#S1">link</a></p>'} />);
  const bar = () => container.querySelector(".article-toolbar")?.classList.contains("is-shown");
  await userEvent.click(screen.getByText("link"));
  expect(bar()).toBe(false);
  await userEvent.click(screen.getByText(/Body text/));
  await waitFor(() => expect(bar()).toBe(true));
  await userEvent.click(screen.getByText(/Body text/));
  await waitFor(() => expect(bar()).toBe(false));
  await userEvent.dblClick(screen.getByText(/Body text/)); // selects a word: no change
  expect(bar()).toBe(false);
  // the margins beside the column are paper too (once the word selection is gone)
  window.getSelection()?.removeAllRanges();
  await userEvent.click(container.querySelector(".article-scroll") as HTMLElement);
  expect(bar()).toBe(true);
});

test("a double-click while text is selected leaves the toolbar alone", async () => {
  const { container } = render(<ArticleView html="<p>Body text.</p><p>Other words.</p>" />);
  const bar = () => container.querySelector(".article-toolbar")?.classList.contains("is-shown");
  const range = document.createRange();
  range.selectNodeContents(screen.getByText("Other words."));
  window.getSelection()?.addRange(range);
  await userEvent.dblClick(screen.getByText("Body text."));
  expect(bar()).toBe(false);
});
