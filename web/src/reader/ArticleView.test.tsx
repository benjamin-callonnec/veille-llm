import { cleanup, render, screen } from "@testing-library/react";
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

test("no outline without headings", () => {
  render(<ArticleView html="<p>Only text.</p>" />);
  expect(screen.queryByRole("button", { name: "Outline" })).toBeNull();
});
