"""Resolve a catalogue item to its cleaned arXiv HTML article, with its figures stored locally."""

import hashlib
import re
import urllib.error
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

from veille_reader.article_html import CLEANER_VERSION, clean_article
from veille_reader.images import Image, sniff
from veille_reader.pdf import ARXIV_HOST, Fetcher, _lock_for, arxiv_id, default_fetcher
from veille_reader.storage import ReaderStore

RETRY_AFTER = timedelta(days=7)
_VERSIONED = re.compile(r"v(\d+)$")
MAX_IMAGE_BYTES_ARTICLE = 10 * 1024 * 1024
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


def _cached(row: dict | None, now: datetime, version: int | None) -> dict | None:
    """The row when it still answers, raising for a recent known absence; None to refetch."""
    if row is None:
        return None
    if row["status"] == "ok":
        current = row["cleaner"] == CLEANER_VERSION and version in (None, row["version"])
        return row if current else None
    if now - datetime.fromisoformat(row["checked_at"]) < RETRY_AFTER:
        raise ArticleError("no_html")
    return None


def ensure_article(
    store: ReaderStore,
    item_id: str,
    item_url: str,
    fetch: Fetcher = default_fetcher,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
    version: int | None = None,
) -> dict:
    """`version` is the one of the cached PDF, so the article says what the PDF says."""
    identifier = arxiv_id(item_url)
    if identifier is None:
        raise ArticleError("no_html")
    if pinned := _VERSIONED.search(identifier):  # the item url names its version: it wins
        version = int(pinned.group(1))
    elif version is not None:
        identifier = f"{identifier}v{version}"
    if (row := _cached(store.article(item_id), now(), version)) is not None:
        return row
    with _lock_for(identifier.replace("/", "_") + ".html"):
        if (row := _cached(store.article(item_id), now(), version)) is not None:
            return row
        url = html_url(identifier)
        try:
            raw = fetch(url)
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise ArticleError("fetch_failed") from exc
            raw = None
        except Exception as exc:
            raise ArticleError("fetch_failed") from exc
        if raw is not None and not raw.strip():  # an empty 200 is a glitch, not a known absence
            raise ArticleError("fetch_failed")
        article = clean_article(raw.decode("utf-8", errors="replace"), url) if raw else None
        if article is None:
            store.mark_article_missing(item_id)
            raise ArticleError("no_html")
        ids = [_store_image(store, item_id, src, fetch) for src in article.images]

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
