import { renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { useArticle } from "./useArticle";

const reply = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status });

test("a 200 gives the article", async () => {
  const api = reply(200, { html: "<p>Hi</p>", title: "T", version: "v1" });
  const { result } = renderHook(() => useArticle("a1", api));
  expect(result.current.state).toBe("loading");
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(result.current.article).toEqual({ html: "<p>Hi</p>", title: "T" });
});

test.each([
  [404, { reason: "no_html" }],
  [502, { reason: "fetch_failed" }],
])("a %i means the article is missing", async (status, body) => {
  const { result } = renderHook(() => useArticle("a1", reply(status, body)));
  await waitFor(() => expect(result.current.state).toBe("missing"));
  expect(result.current.article).toBeUndefined();
});

test("a network failure means the article is missing", async () => {
  const api = async (): Promise<Response> => {
    throw new TypeError("offline");
  };
  const { result } = renderHook(() => useArticle("a1", api));
  await waitFor(() => expect(result.current.state).toBe("missing"));
});

test("the article is asked for the right item", async () => {
  const asked: string[] = [];
  const api = async (item: string) => {
    asked.push(item);
    return new Response("{}", { status: 404 });
  };
  renderHook(() => useArticle("a/1", api));
  await waitFor(() => expect(asked).toEqual(["a/1"]));
});
