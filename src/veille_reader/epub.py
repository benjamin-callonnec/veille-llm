"""EPUB 3 book of a cleaned article: one XHTML page, its images, a nav and a small stylesheet."""

import io
import re
import zipfile
from datetime import UTC, datetime
from html import escape
from html.parser import HTMLParser

from veille_reader.article_html import VOID_TAGS
from veille_reader.images import ARTICLE_EXTENSIONS
from veille_reader.storage import ReaderStore

IMAGE_URL = re.compile(r'src="(/api/items/[^"]*/images/([0-9a-f]{64}))"')
MATHML_NS = "http://www.w3.org/1998/Math/MathML"
# Kindle renders only these; other figures (WebP) are left out of the book.
KINDLE_IMAGES = {"image/png", "image/jpeg", "image/gif", "image/svg+xml"}
MATHML_PROPERTY = ' properties="mathml"'
XML_INVALID = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
STYLE = """body { font-family: serif; line-height: 1.5; margin: 0 4%; }
figure { margin: 1em 0; text-align: center; page-break-inside: avoid; }
img { max-width: 100%; height: auto; }
figcaption { font-size: 0.9em; margin-top: 0.4em; }
table { border-collapse: collapse; margin: 1em auto; font-size: 0.9em; }
th, td { padding: 0.2em 0.5em; vertical-align: top; }
math[display="block"] { display: block; margin: 0.8em 0; }
pre { white-space: pre-wrap; }
"""
CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles></container>"""


def _xml(text: str, quote: bool = True) -> str:
    """Escaped text without the control characters XML 1.0 forbids."""
    return escape(XML_INVALID.sub("", text), quote=quote)


class EpubError(Exception):
    """No book can be built: `reason` is a stable code."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class _Xhtml(HTMLParser):
    """Re-serialise sanitised HTML as XHTML: self-closed voids, escaped text, MathML namespace,
    image URLs rewritten (or dropped when unknown) and an id on every h2 for the nav."""

    def __init__(self, image_paths: dict[str, str]) -> None:
        super().__init__()
        self.image_paths = image_paths
        self.out: list[str] = []
        self.headings: list[tuple[str, list[str]]] = []
        self.in_h2 = False
        self.has_math = False
        # Inline drawings stay out of the book (Kindle handles svg poorly): only the html of their
        # foreignObjects (boxed text, pictures) is kept, and it reflows like the rest.
        self.drawing: list[str] = []

    def _hidden(self) -> bool:
        return bool(self.drawing) and self.drawing[-1] == "svg"

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("svg", "foreignobject"):
            self.drawing.append(tag)
            return
        if self._hidden():
            return
        values = {name: value or "" for name, value in attrs}
        if tag == "img":
            path = self.image_paths.get(values.get("src", ""))
            if path is None:
                return
            values["src"] = path
            values.setdefault("alt", "")
        if tag == "math":
            values["xmlns"] = MATHML_NS
            self.has_math = True
        if tag == "h2":
            if not values.get("id"):
                values["id"] = f"nav-{len(self.headings) + 1}"
            self.headings.append((values["id"], []))
            self.in_h2 = True
        rendered = "".join(f' {name}="{_xml(value)}"' for name, value in values.items())
        self.out.append(f"<{tag}{rendered}{' /' if tag in VOID_TAGS else ''}>")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag not in VOID_TAGS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        if tag in ("svg", "foreignobject"):
            if self.drawing:
                self.drawing.pop()
            return
        if tag in VOID_TAGS or self._hidden():
            return
        if tag == "h2":
            self.in_h2 = False
        self.out.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if self._hidden():
            return
        self.out.append(_xml(data, quote=False))
        if self.in_h2:
            self.headings[-1][1].append(data)


def _page(title: str, body: str, language: str, head: str = "") -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
        f' xml:lang="{_xml(language)}" lang="{_xml(language)}">'
        f'<head><meta charset="utf-8" /><title>{_xml(title)}</title>{head}</head>'
        f"<body>{body}</body></html>"
    )


def build_epub(
    *,
    identifier: str,
    title: str,
    html: str,
    images: dict[str, tuple[bytes, str]],
    language: str = "en",
) -> bytes:
    """An EPUB 3 of the article; `images` maps the image URLs of `html` to (bytes, mime)."""
    files: dict[str, bytes] = {}
    manifest: list[str] = []
    paths: dict[str, str] = {}
    for url, (data, mime) in images.items():
        if mime not in KINDLE_IMAGES:
            continue
        sha = url.rsplit("/", 1)[-1]
        path = f"images/{sha}.{ARTICLE_EXTENSIONS[mime]}"
        if path not in files:
            files[path] = data
            manifest.append(f'<item id="img-{sha}" href="{path}" media-type="{mime}"/>')
        paths[url] = path
    parser = _Xhtml(paths)
    parser.feed(html)
    parser.close()
    css = '<link rel="stylesheet" type="text/css" href="style.css" />'
    files["article.xhtml"] = _page(title, "".join(parser.out), language, css).encode()
    entries = [
        (anchor, " ".join("".join(text).split()) or f"Section {n}")
        for n, (anchor, text) in enumerate(parser.headings, 1)
    ] or [("", title)]
    toc = "".join(
        f'<li><a href="article.xhtml{"#" + _xml(anchor) if anchor else ""}">{_xml(label)}</a></li>'
        for anchor, label in entries
    )
    nav = f'<nav epub:type="toc" id="toc"><h1>{_xml(title)}</h1><ol>{toc}</ol></nav>'
    files["nav.xhtml"] = _page(title, nav, language).encode()
    files["style.css"] = STYLE.encode()
    modified = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    package = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f'<dc:identifier id="uid">arxiv:{_xml(identifier)}</dc:identifier>'
        f"<dc:title>{_xml(title)}</dc:title><dc:language>{_xml(language)}</dc:language>"
        f'<meta property="dcterms:modified">{modified}</meta></metadata>'
        '<manifest><item id="article" href="article.xhtml" media-type="application/xhtml+xml"'
        f"{MATHML_PROPERTY if parser.has_math else ''}/>"
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        f'<item id="style" href="style.css" media-type="text/css"/>{"".join(manifest)}</manifest>'
        '<spine><itemref idref="article"/></spine></package>'
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/container.xml", CONTAINER)
        zf.writestr("OEBPS/content.opf", package)
        for path, data in files.items():
            zf.writestr(f"OEBPS/{path}", data)
    return buffer.getvalue()


def epub_for(store: ReaderStore, item_id: str, identifier: str) -> bytes:
    """The EPUB of an item's stored article; EpubError("no_html") when there is none."""
    article = store.article(item_id)
    if article is None or article["status"] != "ok":
        raise EpubError("no_html")
    images = {}
    for url, sha in IMAGE_URL.findall(article["html"]):
        found = store.image(item_id, sha)
        if found is not None:
            images[url] = found
    return build_epub(
        identifier=identifier,
        title=article["title"] or identifier,
        html=article["html"],
        images=images,
    )
