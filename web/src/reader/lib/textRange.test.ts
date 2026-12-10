import { expect, test } from "vitest";
import { findIn, findLabel, findText, flattenText, nearOf } from "./textRange";

const root = (html: string) => {
  const el = document.createElement("article");
  el.innerHTML = html;
  return el;
};

test("finds a quote across element boundaries", () => {
  const range = findText(
    root("<p>A large <em>language</em> model here.</p>"),
    "large language model",
  );
  expect(range?.toString()).toBe("large language model");
});

test("ignores hyphens and case", () => {
  const range = findText(root("<p>The Self-Attention layer works.</p>"), "self attention LAYER");
  expect(range?.toString()).toBe("Self-Attention layer");
});

test("returns the first of two matches", () => {
  const el = root("<p>first: token mixing</p><p>second: token mixing</p>");
  const range = findText(el, "token mixing");
  expect(range?.startContainer.parentElement).toBe(el.querySelector("p"));
});

test("with a prefix, picks the match it surrounds", () => {
  const el = root("<p>first: token mixing</p><p>second: token mixing</p>");
  const range = findText(el, "token mixing", { prefix: "second:" });
  expect(range?.startContainer.parentElement).toBe(el.querySelectorAll("p")[1]);
});

test("with a suffix, picks the match it precedes", () => {
  const el = root("<p>token mixing works</p><p>token mixing fails</p>");
  const range = findText(el, "token mixing", { suffix: "fails" });
  expect(range?.startContainer.parentElement).toBe(el.querySelectorAll("p")[1]);
});

test("a short or absent quote finds nothing", () => {
  expect(findText(root("<p>tiny word</p>"), "tiny")).toBeNull();
  expect(findText(root("<p>nothing to see here</p>"), "something else")).toBeNull();
});

test("finds a figure or a table by its caption, never a longer number", () => {
  const el = root(
    "<figure id='f21'><figcaption>Figure 21: other.</figcaption></figure>" +
      "<figure id='f2'><figcaption> Figure 2: plot.</figcaption></figure>" +
      "<figure id='t1'><figcaption>Table 1. Scores</figcaption></figure>",
  );
  expect(findLabel(el, "figure 2")?.id).toBe("f2");
  expect(findLabel(el, "TABLE 1")?.id).toBe("t1");
  expect(findLabel(el, "figure 3")).toBeNull();
});

test("a figure with subfigures is found by its own caption, not a panel's", () => {
  const el = root(
    "<figure id='f2'>" +
      "<figure class='ltx_figure_panel'><figcaption>(a) Left.</figcaption></figure>" +
      "<figure class='ltx_figure_panel'><figcaption>(b) Right.</figcaption></figure>" +
      "<figcaption>Figure 2: Both panels.</figcaption></figure>",
  );
  expect(findLabel(el, "figure 2")?.id).toBe("f2");
});

test("without context, a position hint picks the closest of several matches", () => {
  const el = root("<p>token mixing early</p><p>filler text in between</p><p>token mixing late</p>");
  expect(findText(el, "token mixing", { near: 0.95 })?.startContainer.parentElement).toBe(
    el.querySelectorAll("p")[2],
  );
  expect(findText(el, "token mixing", { near: 0.05 })?.startContainer.parentElement).toBe(
    el.querySelector("p"),
  );
});

test("context decides before the position hint", () => {
  const el = root("<p>first: token mixing</p><p>second: token mixing</p>");
  const range = findText(el, "token mixing", { prefix: "first:", near: 0.99 });
  expect(range?.startContainer.parentElement).toBe(el.querySelector("p"));
});

test("a short quote is found with its context, never alone", () => {
  const el = root("<p>We train a model, then we train it more.</p>");
  const range = findText(el, "train", { prefix: "then we ", suffix: " it more" });
  expect(range?.toString()).toBe("train");
  expect(range?.startOffset).toBe("We train a model, then we ".length);
  expect(findText(el, "train")).toBeNull();
  expect(findText(el, "train", { prefix: "nowhere ", suffix: " at all" })).toBeNull();
});

test("one flattened text serves many searches", () => {
  const el = root("<p>alpha beta gamma delta</p>");
  const flat = flattenText(el);
  expect(findIn(flat, "alpha beta")?.toString()).toBe("alpha beta");
  expect(findIn(flat, "gamma delta")?.toString()).toBe("gamma delta");
});

test("a page hint is the middle of the page's share of the document", () => {
  expect(nearOf(9, 10)).toBe(0.85);
  expect(nearOf(null, 10)).toBeUndefined();
  expect(nearOf(3, undefined)).toBeUndefined();
});
