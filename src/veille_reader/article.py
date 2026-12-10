"""Resolve a catalogue item to its cleaned arXiv HTML article, with its figures stored locally."""

import hashlib
import re
import urllib.error
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

from veille_reader.article_html import CLEANER_VERSION, clean_article
from veille_reader.images import Image, sniff
from veille_reader.pdf import ARXIV_HOST, Fetcher, _lock_for, arxiv_id, default_fetcher
from veille_reader.storage import ReaderStore

RETRY_AFTER = timedelta(days=7)
_VERSIONED = re.compile(r"v(\d+)$")
MAX_IMAGE_BYTES_ARTICLE = 10 * 1024 * 1024
IMAGE_WORKERS = 4  # figures arrive together, without hammering arXiv
# The cleaner emits `src` first on every kept <img>, and escapes text, so this only matches its own.
_PLACEHOLDER_IMG = re.compile(r'<img src="\{\{img:(\d+)\}\}"([^>]*)>')
# matplotlib SVGs open with an XML prolog, a DOCTYPE and a comment before the root element.
_SVG = re.compile(
    rb"^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!DOCTYPE[^>]*>\s*)?(?:<!--.*?-->\s*)*<svg[\s>]", re.DOTALL
)


class ArticleError(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def html_url(identifier: str) -> str:
    return f"https://{ARXIV_HOST}/html/{identifier}"


def _mime(data: bytes) -> str | None:
    return sniff(data) or ("image/svg+xml" if _SVG.match(data) else None)


def _store_image(store: ReaderStore, item_id: str, url: str, fetch: Fetcher) -> str | None:
    """The stored image id, None when the figure cannot be kept (the article stays readable)."""
    try:
        data = fetch(url)
    except Exception:  # noqa: BLE001 - a missing figure must never cost the article
        return None
    mime = _mime(data)
    if len(data) > MAX_IMAGE_BYTES_ARTICLE or mime is None:
        return None
    image = Image(hashlib.sha256(data).hexdigest(), mime, data)
    store.save_image(item_id, image)
    return image.id


def _cached(row: dict | None, now: datetime) -> dict | None:
    """The row when it still answers, raising for a recent known absence; None to refetch."""
    if row is None:
        return None
    if row["status"] == "ok":
        return row if row["cleaner"] == CLEANER_VERSION else None
    if now - datetime.fromisoformat(row["checked_at"]) < RETRY_AFTER:
        raise ArticleError("no_html")
    return None


def ensure_article(
    store: ReaderStore,
    item_id: str,
    item_url: str,
    fetch: Fetcher = default_fetcher,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
    version: Callable[[], int | None] | None = None,
) -> dict:
    """`version` gives the cached PDF's version, read only when the article must be fetched, so
    the article says what the PDF says (the latest one when arXiv has no page for it)."""
    identifier = arxiv_id(item_url)
    if identifier is None:
        raise ArticleError("no_html")
    if (row := _cached(store.article(item_id), now())) is not None:
        return row
    with _lock_for(identifier.replace("/", "_") + ".html"):
        if (row := _cached(store.article(item_id), now())) is not None:
            return row
        # an article built by an older cleaner still reads: it stays when the rebuild cannot happen
        stale = store.article(item_id)
        stale = stale if stale and stale["status"] == "ok" else None
        try:
            return _build(store, item_id, identifier, fetch, version, keep=stale is not None)
        except ArticleError:
            if stale is None:
                raise
            return stale


def _build(
    store: ReaderStore,
    item_id: str,
    identifier: str,
    fetch: Fetcher,
    version: Callable[[], int | None] | None,
    keep: bool,
) -> dict:
    """Fetch, clean and store the article; `keep`: an older one is stored, never mark it missing."""
    urls = [html_url(identifier)]
    wanted = None if _VERSIONED.search(identifier) or version is None else version()
    if wanted is not None:  # the item url names no version: the PDF's one, else the latest
        urls.insert(0, html_url(f"{identifier}v{wanted}"))
    raw = url = None
    for url in urls:
        try:
            raw = fetch(url)
            break
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise ArticleError("fetch_failed") from exc
        except Exception as exc:
            raise ArticleError("fetch_failed") from exc
    if raw is not None and not raw.strip():  # an empty 200 is a glitch, not a known absence
        raise ArticleError("fetch_failed")
    article = clean_article(raw.decode("utf-8", errors="replace"), url) if raw else None
    if article is None:
        if not keep:
            store.mark_article_missing(item_id)
        raise ArticleError("no_html")
    with ThreadPoolExecutor(max_workers=IMAGE_WORKERS) as pool:
        ids = list(pool.map(lambda src: _store_image(store, item_id, src, fetch), article.images))
    # a refusal under load (429, 503) is often passing: each missing figure is asked once more
    ids = [
        image_id or _store_image(store, item_id, src, fetch)
        for image_id, src in zip(ids, article.images, strict=True)
    ]

    def rewrite(match: re.Match) -> str:
        index = int(match.group(1))
        image_id = ids[index] if index < len(ids) else None
        if image_id is None:
            return ""
        src = f"/api/items/{quote(item_id, safe='')}/images/{image_id}"
        return f'<img src="{src}"{match.group(2)}>'

    html = _PLACEHOLDER_IMG.sub(rewrite, article.html)
    store.save_article(item_id, html, article.title, article.version, CLEANER_VERSION)
    return store.article(item_id)
