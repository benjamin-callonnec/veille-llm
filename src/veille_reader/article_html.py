"""arXiv HTML article sanitiser: the page is rebuilt from a whitelist, nothing is passed through."""

import re
from dataclasses import dataclass
from html import escape
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

CLEANER_VERSION: int = 5

HTML_TAGS = set(
    "section div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table caption thead tbody tfoot"
    " tr th td figure figcaption a img br em strong b i sub sup cite"
    " blockquote pre code small".split()
)
MATH_TAGS = set(
    "math semantics mrow mi mo mn ms mtext mspace msub msup msubsup mfrac msqrt"
    " mroot mover munder munderover mtable mtr mtd mstyle mpadded mphantom menclose"
    " mmultiscripts mprescripts none".split()
)
ALLOWED_TAGS = HTML_TAGS | MATH_TAGS
VOID_TAGS = set("img br hr col wbr input meta link source area base embed param".split())
ATTRIBUTES = set(
    "id class colspan rowspan alt display mathvariant stretchy fence separator lspace rspace"
    " encoding".split()
)
DROPPED_TAGS = set(
    "script style iframe object embed form svg noscript template button"
    " annotation annotation-xml".split()
)
DROPPED_CLASSES = {"ltx_page_header", "ltx_page_footer", "ltx_role_report", "ltx_dates"}
PAPER_ID = re.compile(r"/html/(\d{4}\.\d{4,5}|[a-z-]+/\d{7})(?:v(\d+))?")


@dataclass(frozen=True)
class CleanArticle:
    html: str
    title: str
    images: list[str]
    version: int | None


class _Cleaner(HTMLParser):
    def __init__(self, base_url: str) -> None:
        super().__init__()
        self.base_url = base_url
        self.found = False
        self.done = False
        # Open elements inside the article: (tag, emitted, dropped subtree).
        self.stack: list[tuple[str, bool, bool]] = []
        self.out: list[str] = []
        self.images: list[str] = []
        self.title: list[str] = []
        self.in_title = False
        self.title_done = False

    def _dropping(self) -> bool:
        return any(dropped for _, _, dropped in self.stack)

    def _only_in_drawings(self) -> bool:
        """Dropped only by svg ancestors: a figure LaTeXML overlaid with TikZ labels."""
        return all(name == "svg" for name, _, dropped in self.stack if dropped)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self.done:
            return
        if not self.found:
            if tag == "article":
                self.found = True
                self.stack.append((tag, False, False))
            return
        if tag == "object" and self._only_in_drawings():
            self._svg_object(attrs)
        classes = set((dict(attrs).get("class") or "").split())
        dropped = tag in DROPPED_TAGS or bool(classes & DROPPED_CLASSES)
        emitted = not dropped and not self._dropping() and tag in ALLOWED_TAGS
        if tag == "img" and not dropped and self._only_in_drawings():
            emitted = True  # keep the picture of a drawing, never the drawing itself
        if emitted:
            emitted = self._emit_start(tag, attrs)
        if tag not in VOID_TAGS:
            self.stack.append((tag, emitted, dropped))
            if tag == "h1" and emitted and not self.title_done:
                self.in_title = True

    def _svg_object(self, attrs: list[tuple[str, str | None]]) -> None:
        """LaTeXML includes an SVG figure file as an <object>: show it as an <img>.

        An SVG loaded by <img> never runs a script.
        """
        values = dict(attrs)
        if values.get("type") == "image/svg+xml" and values.get("data"):
            kept = [(name, value) for name, value in attrs if name in ("id", "class")]
            self._emit_start("img", [*kept, ("alt", ""), ("src", values["data"])])

    def _emit_start(self, tag: str, attrs: list[tuple[str, str | None]]) -> bool:
        kept = [(name, value) for name, value in attrs if name in ATTRIBUTES and value is not None]
        # Only LaTeXML classes, so a paper cannot apply the app's own CSS classes.
        kept = [
            (
                name,
                " ".join(c for c in value.split() if c.startswith("ltx_"))
                if name == "class"
                else value,
            )
            for name, value in kept
        ]
        kept = [(name, value) for name, value in kept if value or name != "class"]
        if tag == "sup" and "ltx_note_mark" in dict(kept).get("class", "").split():
            kept.append(("tabindex", "0"))  # a tap or Tab opens the footnote bubble
        if tag == "img":
            src = dict(attrs).get("src")
            url = urljoin(self.base_url, src) if src else ""
            parts = urlsplit(url)
            if parts.scheme != "https" or parts.netloc != "arxiv.org":
                return False
            kept.insert(0, ("src", f"{{{{img:{len(self.images)}}}}}"))
            self.images.append(url)
        if tag == "a":
            href = (dict(attrs).get("href") or "").strip()
            if href.startswith("#"):
                kept.insert(0, ("href", href))
            elif href.lower().startswith(("http://", "https://")):
                kept[:0] = [("href", href), ("rel", "noopener noreferrer"), ("target", "_blank")]
        rendered = "".join(f' {name}="{escape(value)}"' for name, value in kept)
        self.out.append(f"<{tag}{rendered}>")
        return True

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag not in VOID_TAGS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        if not self.found or self.done or tag not in (name for name, _, _ in self.stack):
            return
        while self.stack:
            name, emitted, _ = self.stack.pop()
            if emitted:
                self.out.append(f"</{name}>")
            if name == "h1" and self.in_title:
                self.in_title, self.title_done = False, True
            if name == tag:
                break
        if not self.stack:
            self.done = True

    def handle_data(self, data: str) -> None:
        if not self.found or self.done or self._dropping():
            return
        self.out.append(escape(data))
        if self.in_title:
            self.title.append(data)

    def close(self) -> None:
        super().close()
        if self.stack:
            self.handle_endtag("article")


def _version(raw: str, base_url: str) -> int | None:
    """The version in base_url, else the one of the paper's own abs link (never a cited paper's)."""
    paper = PAPER_ID.search(base_url)
    if paper is None:
        return None
    if paper.group(2):
        return int(paper.group(2))
    own = re.search(rf"arxiv\.org/abs/{re.escape(paper.group(1))}v(\d+)\b", raw)
    return int(own.group(1)) if own else None


def clean_article(raw: str, base_url: str) -> CleanArticle | None:
    """Rebuild the first `<article>` of an arXiv HTML page; None when there is none."""
    cleaner = _Cleaner(base_url)
    cleaner.feed(raw)
    cleaner.close()
    if not cleaner.found:
        return None
    version = _version(raw, base_url)
    return CleanArticle(
        html="".join(cleaner.out),
        title=" ".join("".join(cleaner.title).split()),
        images=cleaner.images,
        version=version,
    )
