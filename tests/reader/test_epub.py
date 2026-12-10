import hashlib
import io
import xml.etree.ElementTree as ET
import zipfile

import pytest

from veille_reader.epub import EpubError, build_epub, epub_for
from veille_reader.images import Image
from veille_reader.storage import ReaderStore

PNG = b"\x89PNG\r\n\x1a\nfake"
SVG = b"<svg xmlns='http://www.w3.org/2000/svg'/>"
PNG_ID = hashlib.sha256(PNG).hexdigest()
SVG_ID = hashlib.sha256(SVG).hexdigest()
MISSING_ID = "0" * 64
OPF = "{http://www.idpf.org/2007/opf}"
DC = "{http://purl.org/dc/elements/1.1/}"
XHTML = "{http://www.w3.org/1999/xhtml}"
MATHML = "{http://www.w3.org/1998/Math/MathML}"
HTML = (
    "<h1>Title</h1><section id='S1'><h2>Intro &amp; motivation</h2>"
    "<p>A&nbsp;b &lt; c<br>d</p>"
    f'<figure><img src="/api/items/a1/images/{PNG_ID}" alt="one"></figure>'
    f'<img src="/api/items/a1/images/{SVG_ID}">'
    '<math display="block"><mi>x</mi><mspace></mspace></math></section>'
    "<section><h2>Method</h2><p>m</p></section>"
)
IMAGES = {
    f"/api/items/a1/images/{PNG_ID}": (PNG, "image/png"),
    f"/api/items/a1/images/{SVG_ID}": (SVG, "image/svg+xml"),
}


def book(data: bytes) -> zipfile.ZipFile:
    return zipfile.ZipFile(io.BytesIO(data))


def opf(zf: zipfile.ZipFile) -> ET.Element:
    return ET.fromstring(zf.read("OEBPS/content.opf"))


@pytest.fixture
def epub() -> zipfile.ZipFile:
    return book(build_epub(identifier="2401.01234", title="A & B", html=HTML, images=IMAGES))


def test_mimetype_comes_first_uncompressed(epub):
    first = epub.infolist()[0]
    assert first.filename == "mimetype"
    assert first.compress_type == zipfile.ZIP_STORED
    assert epub.read("mimetype") == b"application/epub+zip"
    assert epub.testzip() is None


def test_container_points_at_opf(epub):
    container = ET.fromstring(epub.read("META-INF/container.xml"))
    rootfile = container.find(".//{urn:oasis:names:tc:opendocument:xmlns:container}rootfile")
    assert rootfile.get("full-path") == "OEBPS/content.opf"
    assert rootfile.get("media-type") == "application/oebps-package+xml"


def test_opf_metadata(epub):
    root = opf(epub)
    assert root.get("version") == "3.0"
    assert root.find(f".//{DC}title").text == "A & B"
    assert root.find(f".//{DC}identifier").text == "arxiv:2401.01234"
    assert root.find(f".//{DC}language").text == "en"
    modified = root.find(f".//{OPF}meta[@property='dcterms:modified']")
    assert modified is not None and modified.text.endswith("Z")


def test_opf_manifest_lists_every_file(epub):
    items = {i.get("href"): i for i in opf(epub).iter(f"{OPF}item")}
    assert items[f"images/{PNG_ID}.png"].get("media-type") == "image/png"
    assert items[f"images/{SVG_ID}.svg"].get("media-type") == "image/svg+xml"
    assert items["article.xhtml"].get("media-type") == "application/xhtml+xml"
    assert items["nav.xhtml"].get("properties") == "nav"
    assert items["style.css"].get("media-type") == "text/css"
    assert items["article.xhtml"].get("properties") == "mathml"
    for href in items:
        assert f"OEBPS/{href}" in epub.namelist()
    spine = [ref.get("idref") for ref in opf(epub).iter(f"{OPF}itemref")]
    assert spine == [items["article.xhtml"].get("id")]


def test_xhtml_is_well_formed(epub):
    root = ET.fromstring(epub.read("OEBPS/article.xhtml"))
    body = root.find(f"{XHTML}body")
    srcs = [img.get("src") for img in body.iter(f"{XHTML}img")]
    assert srcs == [f"images/{PNG_ID}.png", f"images/{SVG_ID}.svg"]
    alts = [img.get("alt") for img in body.iter(f"{XHTML}img")]
    assert alts == ["one", ""]
    assert "A\xa0b < c" in body.find(f".//{XHTML}p").text
    assert body.find(f".//{XHTML}br") is not None
    assert body.find(f".//{MATHML}math/{MATHML}mi").text == "x"
    assert epub.read(f"OEBPS/images/{PNG_ID}.png") == PNG


def test_nav_lists_h2_headings(epub):
    nav = ET.fromstring(epub.read("OEBPS/nav.xhtml"))
    links = [(a.text, a.get("href")) for a in nav.iter(f"{XHTML}a")]
    assert [text for text, _ in links] == ["Intro & motivation", "Method"]
    article = ET.fromstring(epub.read("OEBPS/article.xhtml"))
    ids = {h.get("id") for h in article.iter(f"{XHTML}h2")}
    for _, href in links:
        page, anchor = href.split("#")
        assert page == "article.xhtml" and anchor in ids


def test_no_math_no_mathml_property():
    zf = book(build_epub(identifier="1", title="T", html="<p>x</p>", images={}))
    items = {i.get("href"): i for i in opf(zf).iter(f"{OPF}item")}
    assert items["article.xhtml"].get("properties") is None


def test_xhtml_root_has_language(epub):
    root = ET.fromstring(epub.read("OEBPS/article.xhtml"))
    assert root.get("{http://www.w3.org/XML/1998/namespace}lang") == "en"
    assert root.get("lang") == "en"


def test_webp_is_left_out():
    url = f"/api/items/a1/images/{PNG_ID}"
    html = f'<p>x<img src="{url}"></p>'
    zf = book(build_epub(identifier="1", title="T", html=html, images={url: (PNG, "image/webp")}))
    assert b"<img" not in zf.read("OEBPS/article.xhtml")
    assert not [n for n in zf.namelist() if n.startswith("OEBPS/images/")]
    assert "image/webp" not in zf.read("OEBPS/content.opf").decode()


def test_control_characters_are_stripped():
    html = '<p class="a\x0cb">form\x0cfeed\x01</p>'
    zf = book(build_epub(identifier="1", title="T\x0b", html=html, images={}))
    paragraph = ET.fromstring(zf.read("OEBPS/article.xhtml")).find(f".//{XHTML}p")
    assert paragraph.text == "formfeed"
    assert paragraph.get("class") == "ab"
    ET.fromstring(zf.read("OEBPS/nav.xhtml"))
    ET.fromstring(zf.read("OEBPS/content.opf"))


def nav_links(zf: zipfile.ZipFile) -> list[tuple[str, str]]:
    nav = ET.fromstring(zf.read("OEBPS/nav.xhtml"))
    return [(a.text, a.get("href")) for a in nav.iter(f"{XHTML}a")]


def test_h2_ids_kept_or_generated():
    html = '<h2 id="S1.T">Kept</h2><h2 id="">Empty id</h2><h2></h2>'
    zf = book(build_epub(identifier="1", title="T", html=html, images={}))
    ids = [h.get("id") for h in ET.fromstring(zf.read("OEBPS/article.xhtml")).iter(f"{XHTML}h2")]
    assert ids == ["S1.T", "nav-2", "nav-3"]
    assert nav_links(zf) == [
        ("Kept", "article.xhtml#S1.T"),
        ("Empty id", "article.xhtml#nav-2"),
        ("Section 3", "article.xhtml#nav-3"),
    ]


def test_nav_without_h2_lists_the_title():
    zf = book(build_epub(identifier="1", title="Only", html="<p>x</p>", images={}))
    assert nav_links(zf) == [("Only", "article.xhtml")]


def test_unknown_image_is_dropped():
    html = f'<p>x<img src="/api/items/a1/images/{MISSING_ID}" alt="gone"></p>'
    zf = book(build_epub(identifier="1", title="T", html=html, images={}))
    assert b"<img" not in zf.read("OEBPS/article.xhtml")


@pytest.fixture
def store(tmp_path):
    store = ReaderStore(tmp_path / "data")
    yield store
    store.close()


def test_epub_for_loads_article_and_images(store):
    store.save_image("a1", Image(id=PNG_ID, mime="image/png", data=PNG))
    html = (
        f'<h2>Intro</h2><img src="/api/items/a1/images/{PNG_ID}">'
        f'<img src="/api/items/a1/images/{MISSING_ID}">'
    )
    store.save_article("a1", html, "", 1, 1)
    zf = book(epub_for(store, "a1", "2401.01234"))
    assert opf(zf).find(f".//{DC}title").text == "2401.01234"
    assert zf.read(f"OEBPS/images/{PNG_ID}.png") == PNG
    assert MISSING_ID.encode() not in zf.read("OEBPS/article.xhtml")


def test_epub_for_without_article(store):
    with pytest.raises(EpubError) as missing:
        epub_for(store, "a1", "1")
    assert missing.value.reason == "no_html"
    store.mark_article_missing("a1")
    with pytest.raises(EpubError) as marked:
        epub_for(store, "a1", "1")
    assert marked.value.reason == "no_html"


def test_drawings_leave_only_the_html_of_their_boxes():
    html = (
        '<p>Before</p><svg viewbox="0 0 4 2"><g><path d="M 0 0"></path><text x="1">3</text>'
        '<foreignobject width="4" height="2"><span class="ltx_text">Prompt text</span>'
        "</foreignobject></g></svg><p>After</p>"
    )
    zf = book(build_epub(identifier="1", title="T", html=html, images={}))
    body = zf.read("OEBPS/article.xhtml").decode()
    ET.fromstring(body)
    assert '<p>Before</p><span class="ltx_text">Prompt text</span><p>After</p>' in body
    for gone in ("<svg", "<path", "<text", "foreignobject", ">3<"):
        assert gone not in body
