# Reader reading view and Kindle delivery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show arXiv papers in a reflowed reading view (our typography, PDF as fallback) and send them to the author's Kindle as an EPUB by e-mail.

**Architecture:** The reader server fetches `arxiv.org/html/<id>`, rebuilds only the article from a whitelist of tags and attributes (stdlib `html.parser`, output generated from tokens, never passed through), downloads its images into the existing content-addressed image store, and caches the result in SQLite. The front inserts that clean HTML in an `ArticleView` styled by us, finds citations and highlights by their text (normalised like `locate.ts`), and paints highlights with the CSS Custom Highlight API (no DOM mutation). The same clean article becomes a hand-built EPUB, sent with the newsletter's SMTP code.

**Tech Stack:** Python 3.13, FastAPI, sqlite3, stdlib `html.parser` / `zipfile` / `email`; React + TypeScript + Vitest (Chrome: MathML and `CSS.highlights` native).

**Spec:** `docs/superpowers/specs/2026-12-10-reader-reading-view-kindle-design.md` (issue #51).

## Global Constraints

- Reading view typography: `max-width: 68ch`, `line-height: 1.65`, font size `1.05rem`, theme colours from `tokens.css`.
- Default view preference: "lecture"; the PDF is used whenever the article is missing (404 `no_html`, 502 `fetch_failed`) or the preference is "pdf".
- `GET /api/items/{id}/article` → 200 `{html, version, title}` | 404 `{"reason": "no_html"}` (known absence or non-arXiv item) | 502 `{"reason": "fetch_failed"}` (not remembered). A known absence is retried after **7 days**.
- The front never contacts arxiv.org: every image is served by `/api/items/{id}/images/{sha256}`. SVG is served with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff`.
- Kindle mail: `From` = `SMTP_USER`, `To` = `KINDLE_TO`. No address in git, fixtures, logs or API responses (the "missing settings" reply lists key names only).
- Existing PDF highlights keep drawing from their stored `rects`; a highlight is never deleted or moved because it was not found.
- Tasks 4 to 6 (view, citations, highlights) ship in the same release: do not merge `develop` into `main` between them.
- Tests never touch the network or SMTP (fake `Fetcher`, fake `Mailer`, hand-written HTML fixtures). TDD: failing test first.
- Commits on `develop`, `type(scope): subject`, one line, no trailer, no `--no-verify`, no push. Before each commit: tests of the touched files, then `pre-commit run --files <touched files>`. The reader is not in `RESULT_FILES`: no pipeline version bump.

**Deviations from the spec (my calls, flagged to the author):**
- Sanitiser: stdlib whitelist rebuilder instead of `nh3` (no dependency; `nh3`'s MathML support is unverified, and a token rebuilder cannot pass through anything it did not emit).
- arXiv version (spec point 6): the HTML is fetched at the version in the item URL when it has one, otherwise the latest; the version read from the page is stored with the article. Pinning to the cached PDF's version is impossible today because the PDF cache does not know its version either.
- Search in the reading view: our `SearchBar` is hidden and Chrome's native find (Cmd+F) is left to work, since the article is real DOM text.
- Highlights created in the reading view get a `page` computed server-side from the PDF text when found; they have no `rects`, so the PDF view lists them in the strip and jumps to them by quote, without painting them.

## Review Focus

- arXiv answers 200 with its "HTML is not available for this paper" page instead of a 404 → treated as `no_html`, remembered (Task 3: `test_unavailable_page_is_no_html`).
- Hostile HTML in the page (`<script>`, `onerror=`, `javascript:` href, `<svg><script>`, `<style>`, `<iframe>`, `<math href=javascript:…>`) → absent from the output (Task 1: `test_hostile_markup_is_dropped`).
- An image fails to download or is too large → the article still renders, that figure shows its caption only (Task 3: `test_failed_image_keeps_article`).
- A quote that appears twice in the article → the citation goes to the first match; a highlight with prefix/suffix goes to the right one (Task 5 and Task 6 tests).
- Opening the reader on an old `reader.db` with highlights → the migration keeps every row and its `rects` (Task 6: `test_migration_keeps_old_highlights`).

---

### Task 1: Article sanitiser

**Files:**
- Create: `src/veille_reader/article_html.py`
- Test: `tests/reader/test_article_html.py`

**Interfaces:**
- Produces: `CLEANER_VERSION: int = 1`; `@dataclass(frozen=True) class CleanArticle: html: str; title: str; images: list[str]; version: int | None`; `clean_article(raw: str, base_url: str) -> CleanArticle | None` (None when the page has no `<article>`). `images` are absolute https URLs on `arxiv.org`, in document order; in `html` each `<img src>` is the placeholder `"{{img:N}}"` (N = index in `images`) for Task 3 to rewrite.

- [ ] **Step 1: Write the failing tests** in `test_article_html.py`, with small hand-written LaTeXML-like pages:
  - `test_keeps_only_the_article`: page with `<header>`, `<nav>`, `<footer>` and `<article class="ltx_document"><h1 class="ltx_title">T</h1><p>Body</p></article>` → `html` contains `<p>Body</p>`, not the header/nav/footer text; `title == "T"`.
  - `test_keeps_structure_and_math`: `h1`–`h6`, `p`, `ul/ol/li`, `table/thead/tbody/tr/th/td`, `figure/figcaption`, `a href="https://…"`, `<math><mi>x</mi><mo>=</mo><mn>1</mn></math>` survive; `id` attributes on sections, figures, tables and equations survive.
  - `test_hostile_markup_is_dropped`: input with `<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`, `<a href="javascript:alert(1)">`, `<style>`, `<iframe>`, `<svg><script>`, `<math href="javascript:x">`, `style="…"` → output contains none of `script`, `onerror`, `javascript:`, `<style`, `<iframe`, `style=`.
  - `test_text_is_escaped`: text `a < b & "c"` comes out escaped; an attribute value with `"` cannot close the attribute.
  - `test_images_are_collected`: `<img src="x1.png" alt="Fig">` with `base_url="https://arxiv.org/html/2401.00001v2/"` → `images == ["https://arxiv.org/html/2401.00001v2/x1.png"]` and `html` contains `src="{{img:0}}"` and `alt="Fig"`; an `img` whose resolved URL leaves `arxiv.org` is dropped.
  - `test_external_links_open_outside`: `<a href="https://example.org">` gets `rel="noopener noreferrer" target="_blank"`; `<a href="#S2">` stays an in-page link.
  - `test_version_is_read`: a page linking `https://arxiv.org/abs/2401.00001v3` → `version == 3`; none → `None`.
  - `test_no_article_is_none`.
- [ ] **Step 2: Run** `uv run pytest tests/reader/test_article_html.py -n0 --no-cov` → FAIL (module missing).
- [ ] **Step 3: Implement** `clean_article` as an `html.parser.HTMLParser` subclass: start emitting inside the first `<article>`, emit only whitelisted tags (HTML text/table/figure set above plus MathML presentation elements: `math semantics annotation mrow mi mo mn ms mtext mspace msub msup msubsup mfrac msqrt mroot mover munder munderover mtable mtr mtd mstyle mpadded mphantom menclose`), whitelisted attributes only (`id`, `class`, `colspan`, `rowspan`, `alt`, `href` (http(s) or `#` only), `src` (img only), `display`, `mathvariant`, `stretchy`, `fence`, `separator`, `lspace`, `rspace`, `encoding`), drop the whole subtree of `script style iframe object embed form svg noscript template button` and of any element with class `ltx_page_header`, `ltx_page_footer`, `ltx_role_report` or `ltx_dates`. Every text and attribute is re-escaped with `html.escape`. Void elements are emitted without closing tags; unclosed whitelisted tags are closed at the end of the article.
- [ ] **Step 4: Run** the tests → PASS; `uv run ruff check src/veille_reader/article_html.py`.
- [ ] **Step 5: Commit** `feat(reader): arXiv article sanitiser`.

### Task 2: Article storage and SVG images

**Files:**
- Modify: `src/veille_reader/storage.py` (new migration, methods), `src/veille_reader/images.py` (`EXTENSIONS`)
- Test: `tests/reader/test_storage.py`

**Interfaces:**
- Consumes: `CLEANER_VERSION` (Task 1).
- Produces: `ReaderStore.save_article(item_id: str, html: str, title: str, version: int | None, cleaner: int) -> None`; `ReaderStore.mark_article_missing(item_id: str) -> None`; `ReaderStore.article(item_id: str) -> dict | None` returning `{"status": "ok" | "missing", "html", "title", "version", "cleaner", "checked_at"}`; `ARTICLE_EXTENSIONS = {**EXTENSIONS, "image/svg+xml": "svg"}` used by `ReaderStore.save_image` and `ReaderStore.image` (chat image validation keeps `EXTENSIONS`, so pasted SVG stays refused).

- [ ] **Step 1: Failing tests:** `test_article_round_trip`, `test_missing_article_is_remembered` (status `missing`, `checked_at` set), `test_save_article_replaces_missing`, `test_svg_image_round_trip` (`save_image` then `image()` returns `(bytes, "image/svg+xml")`).
- [ ] **Step 2: Run** them → FAIL.
- [ ] **Step 3: Implement:** append a migration creating `articles (item_id TEXT PRIMARY KEY, status TEXT NOT NULL, html TEXT, title TEXT, version INTEGER, cleaner INTEGER, checked_at TEXT NOT NULL)`; the three methods; `ARTICLE_EXTENSIONS` in `images.py`, used by the store's image methods.
- [ ] **Step 4: Run** `uv run pytest tests/reader/test_storage.py tests/reader/test_images.py -n0 --no-cov` → PASS.
- [ ] **Step 5: Commit** `feat(reader): store cleaned articles`.

### Task 3: Fetch the article and serve it

**Files:**
- Create: `src/veille_reader/article.py`
- Modify: `src/veille_reader/server.py` (endpoint, SVG headers on `item_image`)
- Test: `tests/reader/test_article.py`, `tests/reader/test_server.py`

**Interfaces:**
- Consumes: `clean_article`, `CleanArticle`, `CLEANER_VERSION` (Task 1); store methods (Task 2); `arxiv_id`, `Fetcher`, `default_fetcher`, `_lock_for`, `MAX_BYTES` from `pdf.py`; `Image` from `images.py`.
- Produces: `class ArticleError(Exception)` with `.reason in {"no_html", "fetch_failed"}`; `RETRY_AFTER = timedelta(days=7)`; `MAX_IMAGE_BYTES_ARTICLE = 10 * 1024 * 1024`; `ensure_article(store: ReaderStore, item_id: str, item_url: str, fetch: Fetcher = default_fetcher, now: Callable[[], datetime] = ...) -> dict` returning the stored row (`status == "ok"`); `html_url(identifier: str) -> str` = `https://arxiv.org/html/<identifier>`. Endpoint `GET /api/items/{item_id}/article` → `{"html", "title", "version"}` or the 404/502 of Global Constraints. In the stored `html`, image placeholders are already rewritten to `/api/items/{item_id}/images/{sha256}`.

- [ ] **Step 1: Failing tests** in `test_article.py` (fake fetcher mapping URL → bytes or exception):
  - `test_fetches_cleans_and_caches`: second call does not fetch again.
  - `test_images_are_stored_and_rewritten`: `src` becomes `/api/items/<id>/images/<sha256 of bytes>`; `store.image` returns the bytes with the MIME sniffed from the bytes (png magic, svg by `<svg` prefix after optional XML prolog).
  - `test_failed_image_keeps_article`: one image raises → article saved, that `<img>` removed.
  - `test_unavailable_page_is_no_html`: 404 (fetcher raises `urllib.error.HTTPError` 404) and a 200 page without `<article>` both → `ArticleError("no_html")` and `status == "missing"`.
  - `test_missing_is_retried_after_seven_days`: at +6 days no fetch, at +7 days a fetch.
  - `test_network_error_is_not_remembered`: `OSError` → `ArticleError("fetch_failed")`, no row stored.
  - `test_old_cleaner_is_rebuilt`: row with `cleaner = CLEANER_VERSION - 1` → refetched.
  - `test_non_arxiv_item_is_no_html`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `ensure_article` following `ensure_pdf` (lock per identifier, check-under-lock); the page is decoded as UTF-8 with `errors="replace"`; images fetched with the same fetcher and kept only if ≤ `MAX_IMAGE_BYTES_ARTICLE` and of a known type.
- [ ] **Step 4: Server:** add the endpoint (404 unknown item as today); in `item_image`, when the MIME is `image/svg+xml`, add the CSP header of Global Constraints. Tests in `test_server.py`: `test_article_endpoint_ok`, `test_article_endpoint_no_html_404`, `test_article_endpoint_fetch_failed_502`, `test_svg_image_has_csp`.
- [ ] **Step 5: Run** `uv run pytest tests/reader/test_article.py tests/reader/test_server.py -n0 --no-cov` → PASS.
- [ ] **Step 6: Commit** `feat(reader): serve arXiv article`.

### Task 4: Reading view and view preference

**Files:**
- Create: `web/src/reader/ArticleView.tsx`, `web/src/reader/useArticle.ts`, `web/src/lib/readerView.ts`, `web/src/styles/article.css` (imported by the reader entry)
- Modify: `web/src/reader/ReaderPage.tsx` (choose the view), `web/src/components/SettingsMenu.tsx` (choice), `web/src/reader/SearchBar.tsx` caller in `PdfViewer` stays as is (only rendered with the PDF)
- Test: `web/src/reader/ArticleView.test.tsx`, `web/src/reader/useArticle.test.ts`, `web/src/lib/readerView.test.ts`, `web/src/components/SettingsMenu.test.tsx`, `web/src/reader/ReaderPage.test.tsx`

**Interfaces:**
- Consumes: `GET /api/items/{id}/article` (Task 3).
- Produces: `type ReaderView = "lecture" | "pdf"`; `loadReaderView(storage: Pick<Storage,"getItem"> | null): ReaderView` (default `"lecture"`, key `"veille-reader-view"`), `saveReaderView(storage: Pick<Storage,"setItem"> | null, v: ReaderView): void`; `useArticle(itemId: string, api?: ArticleApi): {state: "loading" | "ready" | "missing", article?: {html: string; title: string}}` (`missing` for 404 and 502); `ArticleView` props `{ html: string; onSelection(sel: ArticleSelection | null): void; highlights: ArticleHighlight[]; target?: ArticleTarget; onTargetDone?(): void }` (types defined in Tasks 5 and 6; in this task `highlights=[]`, no target).

- [ ] **Step 1: Failing tests:** `loadReaderView` default and round trip; `useArticle` maps 200/404/502; `SettingsMenu` shows "Vue lecture / Vue PDF" and saving "Vue PDF" persists; `ReaderPage` shows `ArticleView` when the article is ready and the preference is "lecture", shows the PDF when the article is `missing` or the preference is "pdf", and shows a loading state (no PDF flash) while `loading`.
- [ ] **Step 2: Run** `cd web && npx vitest run <those files>` → FAIL.
- [ ] **Step 3: Implement.** `ArticleView` renders `<article className="article-view" dangerouslySetInnerHTML={{__html: html}} />` (HTML already sanitised by the server). `article.css` holds the Global Constraints typography, figures and tables `overflow-x: auto`, images `max-width: 100%`. `ReaderPage` reads the preference once (`loadReaderView(defaultStorage())`) and listens to the settings change the same way the theme does. The outline menu is built from the article's `h2`/`h3` (text + `id`) when the reading view is shown.
- [ ] **Step 4: Run** the tests → PASS; `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 5: Commit** `feat(reader): reading view`.

### Task 5: Agent citations in the reading view

**Files:**
- Create: `web/src/reader/lib/textRange.ts`
- Modify: `web/src/reader/ArticleView.tsx`, `web/src/reader/ReaderPage.tsx` (`cite` targets the article when shown)
- Test: `web/src/reader/lib/textRange.test.ts`, `web/src/reader/ArticleView.test.tsx`

**Interfaces:**
- Consumes: `normalise` from `lib/locate.ts`.
- Produces: `findText(root: HTMLElement, quote: string, context?: {prefix?: string; suffix?: string}): Range | null` (first match by normalised text, or the match whose surrounding text best equals prefix/suffix; `null` under 8 normalised chars, same threshold as `MIN_CHARS`); `findLabel(root: HTMLElement, label: string): HTMLElement | null` (`"figure 2"` / `"table 1"` → the `figure` whose `figcaption` starts with "Figure 2" / "Table 1", case-insensitive); `type ArticleTarget = { quote?: string; label?: string; page?: number; pageCount?: number; nonce: number }`. `ArticleView` scrolls the found range to about a third of the viewport and flashes it (CSS highlight `flash`, same duration as `PdfViewer`'s `flashMs`); with neither found, scrolls to `(page - 1) / pageCount` of the article height and shows the hint "Position approchée".

- [ ] **Step 1: Failing tests:** `findText` across element boundaries (`<p>large <em>language</em> model</p>` finds "large language model"), ignores hyphens and case, returns the first of two matches, and with prefix picks the second; `findLabel` finds "figure 2"; `ArticleView` with a target scrolls (`scrollTo` spy) and calls `onTargetDone`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `findText` by walking text nodes (`TreeWalker`), building the normalised string with a map from each normalised char to `(node, offset)`, and converting the match back to a DOM `Range`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(reader): citations in reading view`.

### Task 6: Highlights in both views

**Files:**
- Modify: `src/veille_reader/storage.py` (migration rebuilding `highlights`), `src/veille_reader/server.py` (`HighlightIn`, page lookup), `web/src/reader/useHighlights.ts`, `web/src/reader/ArticleView.tsx`, `web/src/reader/HighlightsStrip.tsx`, `web/src/reader/ReaderPage.tsx`, `web/src/reader/PdfViewer.tsx` (skip highlights without rects when painting)
- Test: `tests/reader/test_storage.py`, `tests/reader/test_server.py`, `web/src/reader/ArticleView.test.tsx`, `web/src/reader/HighlightsStrip.test.tsx`, `web/src/reader/useHighlights.test.tsx`

**Interfaces:**
- Consumes: `findText` (Task 5); `store.paper_text(item_id)` pages (existing).
- Produces: highlight row `{id, page: int | null, color, text, rects: Rect[] | null, prefix: str | null, suffix: str | null, created_at}`; `HighlightIn`: `page: int | None = Field(default=None, ge=1)`, `rects: ... | None = None`, `prefix: str | None = Field(default=None, max_length=200)`, `suffix` idem; when `page` is None the server sets it to the first PDF page whose normalised text contains the normalised `text` (pages from `paper_text`, normalised like `citations.py`), else leaves it None. Front: `Highlight` gets the same optional fields; `type ArticleHighlight = { id: number; color: string; text: string; prefix: string | null; suffix: string | null }`; `type ArticleSelection = { text: string; prefix: string; suffix: string; anchor: { x: number; y: number } }` (30 chars of context each side). `HighlightsStrip` takes `missing: Set<number>` and shows "introuvable dans cette vue" on those rows.

- [ ] **Step 1: Failing tests (server):** `test_migration_keeps_old_highlights` (a db at the previous `user_version` with two highlights → same rows, same rects, `prefix`/`suffix` null); `test_highlight_without_rects` (POST with text/prefix/suffix only → 201, `rects` null, `page` found from paper text); `test_highlight_page_unknown_stays_null`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the migration as `CREATE TABLE highlights_new (... page INTEGER, rects TEXT, prefix TEXT, suffix TEXT ...)`, `INSERT ... SELECT`, `DROP`, `ALTER TABLE highlights_new RENAME TO highlights`, recreate the index; `ORDER BY page IS NULL, page, id`. **Step 4: Run** → PASS. **Step 5: Commit** `feat(reader): text-anchored highlights`.
- [ ] **Step 6: Failing tests (front):** selecting text in `ArticleView` calls `onSelection` with text/prefix/suffix; given highlights, `ArticleView` registers one `Highlight` per colour in `CSS.highlights` (stubbed in the test) and reports the ids it could not place through `onMissing(ids: number[])`; `HighlightsStrip` marks missing rows; `PdfViewer` does not paint a highlight with `rects === null`; clicking such a row in the PDF view goes to `{page, quote: text}` when `page` is known.
- [ ] **Step 7: Run** → FAIL. **Step 8: Implement:** reuse `SelectionBox` for colour choice; paint with `CSS.highlights.set("hl-yellow", new Highlight(...ranges))` and matching `::highlight(hl-yellow)` rules in `article.css`. **Step 9: Run** → PASS, plus `npx tsc --noEmit`, `npm run lint`. **Step 10: Commit** `feat(reader): highlights in reading view`.

### Task 7: EPUB

**Files:**
- Create: `src/veille_reader/epub.py`
- Test: `tests/reader/test_epub.py`

**Interfaces:**
- Consumes: the stored article (Task 3) and `store.image`.
- Produces: `build_epub(*, identifier: str, title: str, html: str, images: dict[str, tuple[bytes, str]], language: str = "en") -> bytes` where `images` maps each `/api/items/.../images/<sha>` URL found in `html` to `(bytes, mime)`; image URLs are rewritten to `images/<sha>.<ext>` inside the book. `epub_for(store: ReaderStore, item_id: str, identifier: str) -> bytes` loads the article and its images and calls `build_epub`.

- [ ] **Step 1: Failing tests:** the result is a valid zip; first entry is `mimetype`, stored uncompressed, content `application/epub+zip`; `META-INF/container.xml` points at `OEBPS/content.opf`; the OPF lists every image and the XHTML with correct media types and has `dc:title`, `dc:identifier` (`arxiv:<id>`), `dc:language`; `nav.xhtml` lists the `h2` headings; the XHTML parses as XML (`xml.etree.ElementTree.fromstring`), so void elements are self-closed and HTML entities are numeric; MathML keeps the `http://www.w3.org/1998/Math/MathML` namespace.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** with `zipfile` (`ZIP_STORED` for `mimetype`, `ZIP_DEFLATED` for the rest) and one XHTML file. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(reader): build EPUB from article`.

### Task 8: Send to Kindle

**Files:**
- Create: `src/veille_reader/kindle.py`
- Modify: `src/veille_reader/env.py` (`ALLOWED_KEYS` + docstring), `src/veille_reader/server.py` (endpoint, mailer factory injectable in `create_app`), `web/src/reader/ReaderPage.tsx` (button), reader README or `setup/README.md` (key names, Amazon approved sender, "Vérifiez votre document Kindle" mail)
- Test: `tests/reader/test_kindle.py`, `tests/reader/test_env.py`, `tests/reader/test_server.py`, `web/src/reader/ReaderPage.test.tsx`

**Interfaces:**
- Consumes: `SmtpConfig`, `config_from_env`, `SmtpMailer`, `Mailer` from `veille_llm.newsletter.smtp`; `epub_for` (Task 7).
- Produces: `KINDLE_KEYS = ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "KINDLE_TO")`; `missing_keys(env: Mapping[str, str]) -> list[str]`; `kindle_message(epub: bytes, filename: str, sender: str, to: str) -> EmailMessage` (subject = file name, one `application/epub+zip` attachment); `send_to_kindle(store, item_id, identifier, env, mailer_factory: Callable[[SmtpConfig], Mailer]) -> None` raising `KindleError(reason in {"not_configured", "no_html", "send_failed"})`. Endpoint `POST /api/items/{id}/kindle` → 204 | 409 `{"reason": "not_configured", "missing": [names]}` | 404 `{"reason": "no_html"}` | 502 `{"reason": "send_failed"}`. `ALLOWED_KEYS` gains `KINDLE_KEYS`.

- [ ] **Step 1: Failing tests:** `missing_keys` lists only absent names; `kindle_message` has `From`/`To` from the arguments and one EPUB attachment named `<identifier>.epub`; `send_to_kindle` calls the fake mailer once; SMTP exception → `send_failed` and the logged/returned text contains no address (assert the fake addresses are absent from `caplog.text` and the response body); endpoint codes above; `load_env_file` now loads `KINDLE_TO`; front: button "Envoyer à ma Kindle" disabled while sending and when the article is missing, shows "Envoyé. Amazon peut demander une confirmation par e-mail." on 204 and the missing key names on 409.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS, plus `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 5: Commit** `feat(reader): send paper to Kindle`.
- [ ] **Step 6: Manual check with the author:** fill `.env` (`KINDLE_TO`, SMTP keys), send a recent arXiv paper with formulas and one with SVG figures, check rendering on the Kindle; record the result in issue #51 (no address in the comment).

### Task 9: Whole-branch check

- [ ] `make check` passes; front: `npm run test:run`, `npx tsc --noEmit`, `npm run lint` in `web/`.
- [ ] `make reader`, open three papers (recent with HTML, old without HTML, non-arXiv): reading view, PDF fallback, no PDF; toggle the setting; one highlight created in each view survives a reload.
- [ ] Tick the boxes of issue #51.
