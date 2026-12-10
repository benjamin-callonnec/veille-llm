"""arXiv HTML article sanitiser: the page is rebuilt from a whitelist, nothing is passed through."""

import re
from dataclasses import dataclass
from html import escape
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

CLEANER_VERSION: int = 7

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
    "script style iframe object embed form noscript template button"
    " annotation annotation-xml".split()
)
# Drawings (TikZ, pgfplots, boxed text) are inline svg: shapes and text only, never a link, a
# script, an external image, an animation or a style; a url() may only point inside the drawing.
SVG_TAGS = set(
    "svg g path rect circle ellipse line polyline polygon text tspan defs clippath"
    " lineargradient radialgradient stop foreignobject".split()
)
SVG_ATTRIBUTES = set(
    "id class viewbox preserveaspectratio width height x y x1 y1 x2 y2 cx cy r rx ry d points"
    " transform fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin"
    " stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity opacity clip-path"
    " clip-rule clippathunits font-size font-family font-weight font-style text-anchor"
    " dominant-baseline offset stop-color stop-opacity gradientunits gradienttransform"
    " overflow version".split()
)
SVG_URL = re.compile(r"url\(#[\w.:-]+\)")
# The only parts of a style kept: LaTeX's text and box colours, plain hex values the reader's CSS
# uses. A text colour goes with any other background, which would leave it unreadable alone.
COLOUR = re.compile(
    r"\s*--ltx-(fg|bg)-color\s*:\s*(#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8}))\s*"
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

    def _in_drawing(self) -> bool:
        """Inside an svg, but not in the html of one of its foreignObjects."""
        for name, _, _ in reversed(self.stack):
            if name in ("svg", "foreignobject"):
                return name == "svg"
        return False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self.done:
            return
        if not self.found:
            if tag == "article":
                self.found = True
                self.stack.append((tag, False, False))
            return
        classes = set((dict(attrs).get("class") or "").split())
        if not self._dropping() and not self._in_drawing():  # html never breaks an svg open
            if tag == "object":
                self._svg_object(attrs)
            elif tag == "img" and "ltx_missing_image" in classes:
                # a picture arXiv could not convert: a marker the reader offers to see in the PDF
                self.out.append('<span class="ltx_missing_image"></span>')
                return
        dropped = tag in DROPPED_TAGS or bool(classes & DROPPED_CLASSES)
        drawing = self._in_drawing() or tag == "svg"
        allowed = SVG_TAGS if drawing else ALLOWED_TAGS
        emitted = not dropped and not self._dropping() and tag in allowed
        if emitted:
            emitted = self._emit_svg(tag, attrs) if drawing else self._emit_start(tag, attrs)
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

    @staticmethod
    def _kept(attrs: list[tuple[str, str | None]], allowed: set[str]) -> list[tuple[str, str]]:
        kept = [(name, value) for name, value in attrs if name in allowed and value is not None]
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
        return [(name, value) for name, value in kept if value or name != "class"]

    def _emit_svg(self, tag: str, attrs: list[tuple[str, str | None]]) -> bool:
        def safe(value: str) -> bool:
            low = value.lower()
            if "javascript:" in low or "expression(" in low or "\\" in value:
                return False  # a CSS escape (u\rl) would hide a url() from the check below
            return "url(" not in low or bool(SVG_URL.fullmatch(value.strip()))

        kept = [(name, value) for name, value in self._kept(attrs, SVG_ATTRIBUTES) if safe(value)]
        rendered = "".join(f' {name}="{escape(value)}"' for name, value in kept)
        self.out.append(f"<{tag}{rendered}>")
        return True

    @staticmethod
    def _colours(style: str) -> str:
        colours: dict[str, str] = {}
        for declaration in style.split(";"):
            if match := COLOUR.fullmatch(declaration):
                colours[match.group(1)] = match.group(2)  # the last one wins, as in CSS
            elif "background" in declaration.lower():
                colours["other-bg"] = ""
        if "other-bg" in colours and "bg" not in colours:
            return ""
        return ";".join(f"--ltx-{k}-color:{colours[k]}" for k in ("fg", "bg") if k in colours)

    def _emit_start(self, tag: str, attrs: list[tuple[str, str | None]]) -> bool:
        kept = self._kept(attrs, ATTRIBUTES)
        if style := self._colours(dict(attrs).get("style") or ""):
            kept.append(("style", style))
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
