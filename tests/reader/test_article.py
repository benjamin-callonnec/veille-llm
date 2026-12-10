import hashlib
import threading
import urllib.error
from datetime import UTC, datetime, timedelta

import pytest

from veille_reader.article import (
    MAX_IMAGE_BYTES_ARTICLE,
    ArticleError,
    ensure_article,
    html_url,
)
from veille_reader.article_html import CLEANER_VERSION
from veille_reader.storage import ReaderStore

URL = "https://arxiv.org/abs/2401.01234"
PAGE_URL = "https://arxiv.org/html/2401.01234"
PNG = b"\x89PNG\r\n\x1a\nrest"
SVG = b'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'


def page(body: str) -> bytes:
    return f"<html><body><article><h1>Title</h1>{body}</article></body></html>".encode()


def not_found(url: str) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(url, 404, "Not Found", None, None)


class FakeFetcher:
    def __init__(self, responses: dict) -> None:
        self.responses = responses
        self.calls: list[str] = []

    def __call__(self, url: str) -> bytes:
        self.calls.append(url)
        answer = self.responses[url]
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture
def store(tmp_path):
    store = ReaderStore(tmp_path / "data")
    yield store
    store.close()


def test_html_url():
    assert html_url("2401.01234v2") == "https://arxiv.org/html/2401.01234v2"


def test_fetches_cleans_and_caches(store):
    fetch = FakeFetcher({PAGE_URL: page("<p>Body {{img:7}}</p>")})
    row = ensure_article(store, "a1", URL, fetch)
    assert row["status"] == "ok"
    assert row["title"] == "Title"
    assert row["cleaner"] == CLEANER_VERSION
    assert "<p>Body {{img:7}}</p>" in row["html"]
    assert ensure_article(store, "a1", URL, fetch) == row
    assert fetch.calls == [PAGE_URL]


def test_images_are_stored_and_rewritten(store):
    fetch = FakeFetcher(
        {
            PAGE_URL: page(
                "<img src='https://arxiv.org/html/2401.01234/x1.png' alt='one'>"
                "<img src='https://arxiv.org/html/2401.01234/x2.svg'>"
            ),
            "https://arxiv.org/html/2401.01234/x1.png": PNG,
            "https://arxiv.org/html/2401.01234/x2.svg": SVG,
        }
    )
    html = ensure_article(store, "a1", URL, fetch)["html"]
    png_id = hashlib.sha256(PNG).hexdigest()
    svg_id = hashlib.sha256(SVG).hexdigest()
    assert f'<img src="/api/items/a1/images/{png_id}" alt="one">' in html
    assert f'<img src="/api/items/a1/images/{svg_id}">' in html
    assert "{{img:" not in html
    assert store.image("a1", png_id) == (PNG, "image/png")
    assert store.image("a1", svg_id) == (SVG, "image/svg+xml")


def test_failed_image_keeps_article(store):
    big = b"\x89PNG\r\n\x1a\n" + b"0" * MAX_IMAGE_BYTES_ARTICLE
    fetch = FakeFetcher(
        {
            PAGE_URL: page(
                "<figure><img src='https://arxiv.org/x1.png'><figcaption>Cap</figcaption></figure>"
                "<img src='https://arxiv.org/x2.png'><img src='https://arxiv.org/x3.bin'>"
            ),
            "https://arxiv.org/x1.png": OSError("down"),
            "https://arxiv.org/x2.png": big,
            "https://arxiv.org/x3.bin": b"not an image",
        }
    )
    row = ensure_article(store, "a1", URL, fetch)
    assert row["status"] == "ok"
    assert "<img" not in row["html"]
    assert "<figcaption>Cap</figcaption>" in row["html"]


@pytest.mark.parametrize("answer", [not_found(PAGE_URL), b"<html><body>No HTML</body></html>"])
def test_unavailable_page_is_no_html(store, answer):
    with pytest.raises(ArticleError) as error:
        ensure_article(store, "a1", URL, FakeFetcher({PAGE_URL: answer}))
    assert error.value.reason == "no_html"
    assert store.article("a1")["status"] == "missing"


def test_missing_is_retried_after_seven_days(store):
    fetch = FakeFetcher({PAGE_URL: not_found(PAGE_URL)})
    with pytest.raises(ArticleError):
        ensure_article(store, "a1", URL, fetch)
    start = datetime.now(UTC)
    with pytest.raises(ArticleError) as error:
        ensure_article(store, "a1", URL, fetch, now=lambda: start + timedelta(days=6))
    assert error.value.reason == "no_html"
    assert len(fetch.calls) == 1
    fetch.responses[PAGE_URL] = page("<p>Now</p>")
    row = ensure_article(store, "a1", URL, fetch, now=lambda: start + timedelta(days=7))
    assert row["status"] == "ok"
    assert len(fetch.calls) == 2


def test_network_error_is_not_remembered(store):
    with pytest.raises(ArticleError) as error:
        ensure_article(store, "a1", URL, FakeFetcher({PAGE_URL: OSError("down")}))
    assert error.value.reason == "fetch_failed"
    assert store.article("a1") is None


@pytest.mark.parametrize("body", [b"", b"  \n\t"])
def test_empty_page_is_not_remembered(store, body):
    with pytest.raises(ArticleError) as error:
        ensure_article(store, "a1", URL, FakeFetcher({PAGE_URL: body}))
    assert error.value.reason == "fetch_failed"
    assert store.article("a1") is None


def test_svg_with_doctype_and_comment_is_kept(store):
    svg = (
        b'<?xml version="1.0" encoding="utf-8" standalone="no"?>\n'
        b'<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"\n'
        b'  "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n'
        b"<!-- Created with matplotlib (https://matplotlib.org/) -->\n"
        b'<svg xmlns="http://www.w3.org/2000/svg"></svg>'
    )
    fetch = FakeFetcher(
        {
            PAGE_URL: page("<img src='https://arxiv.org/html/2401.01234/x1.svg'>"),
            "https://arxiv.org/html/2401.01234/x1.svg": svg,
        }
    )
    ensure_article(store, "a1", URL, fetch)
    assert store.image("a1", hashlib.sha256(svg).hexdigest()) == (svg, "image/svg+xml")


def test_server_error_is_not_remembered(store):
    failure = urllib.error.HTTPError(PAGE_URL, 503, "Unavailable", None, None)
    with pytest.raises(ArticleError) as error:
        ensure_article(store, "a1", URL, FakeFetcher({PAGE_URL: failure}))
    assert error.value.reason == "fetch_failed"
    assert store.article("a1") is None


def test_old_cleaner_is_rebuilt(store):
    store.save_article("a1", "<p>old</p>", "Old", None, CLEANER_VERSION - 1)
    fetch = FakeFetcher({PAGE_URL: page("<p>New</p>")})
    row = ensure_article(store, "a1", URL, fetch)
    assert "<p>New</p>" in row["html"]
    assert row["cleaner"] == CLEANER_VERSION
    assert fetch.calls == [PAGE_URL]


def test_non_arxiv_item_is_no_html(store):
    fetch = FakeFetcher({})
    with pytest.raises(ArticleError) as error:
        ensure_article(store, "b1", "https://example.org/post", fetch)
    assert error.value.reason == "no_html"
    assert fetch.calls == []


def test_relative_image_resolves_like_arxiv(store):
    # arXiv serves /html/<id> with figures as `<id>v<n>/<file>`, relative to /html/
    fetch = FakeFetcher(
        {
            PAGE_URL: page("<img src='2401.01234v1/x1.png'>"),
            "https://arxiv.org/html/2401.01234v1/x1.png": PNG,
        }
    )
    html = ensure_article(store, "a1", URL, fetch)["html"]
    assert f"/api/items/a1/images/{hashlib.sha256(PNG).hexdigest()}" in html


def test_the_pdf_version_is_fetched_only_when_the_cache_misses(store):
    fetch = FakeFetcher({PAGE_URL + "v1": page("<p>First</p>")})
    asked = []

    def version():
        asked.append(1)
        return 1

    assert "First" in ensure_article(store, "a1", URL, fetch, version=version)["html"]
    assert ensure_article(store, "a1", URL, fetch, version=version)["version"] == 1
    assert fetch.calls == [PAGE_URL + "v1"]
    assert asked == [1]  # the cached article never reads the PDF again


def test_a_missing_versioned_page_falls_back_to_the_latest(store):
    fetch = FakeFetcher(
        {PAGE_URL + "v1": not_found(PAGE_URL + "v1"), PAGE_URL: page("<p>Latest</p>")}
    )
    row = ensure_article(store, "a1", URL, fetch, version=lambda: 1)
    assert "Latest" in row["html"]
    assert fetch.calls == [PAGE_URL + "v1", PAGE_URL]


def test_a_versioned_item_url_wins_over_the_pdf_version(store):
    fetch = FakeFetcher({PAGE_URL + "v3": page("<p>Third</p>")})
    row = ensure_article(store, "a1", URL + "v3", fetch, version=lambda: 1)
    assert "Third" in row["html"]


def test_figures_download_together(store):
    # three figures wait for one another: only a parallel download lets all three arrive
    together = threading.Barrier(3, timeout=2)
    pictures = {f"https://arxiv.org/html/2401.01234/x{i}.png" for i in range(3)}

    def fetch(url):
        if url in pictures:
            together.wait()
            return PNG + url.encode()
        return page("".join(f"<img src='{u}'>" for u in sorted(pictures)))

    html = ensure_article(store, "a1", URL, fetch)["html"]
    assert html.count("<img") == 3


def test_a_figure_that_fails_once_is_asked_again(store):
    tries = []

    def fetch(url):
        if url.endswith("x1.png"):
            tries.append(url)
            if len(tries) == 1:
                raise OSError("429 Too Many Requests")
            return PNG
        return page("<img src='https://arxiv.org/html/2401.01234/x1.png'>")

    html = ensure_article(store, "a1", URL, fetch)["html"]
    assert html.count("<img") == 1
    assert len(tries) == 2


def test_an_old_article_stays_when_the_rebuild_cannot_fetch(store):
    store.save_article("a1", "<p>Old</p>", "Title", 1, CLEANER_VERSION - 1)
    down = FakeFetcher({PAGE_URL: OSError("offline")})
    assert "Old" in ensure_article(store, "a1", URL, down)["html"]
    gone = FakeFetcher({PAGE_URL: not_found(PAGE_URL)})
    assert "Old" in ensure_article(store, "a1", URL, gone)["html"]
    assert store.article("a1")["status"] == "ok"
