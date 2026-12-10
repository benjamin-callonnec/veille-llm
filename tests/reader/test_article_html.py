from veille_reader.article_html import CLEANER_VERSION, clean_article

BASE = "https://arxiv.org/html/2401.00001v2/"


def page(body: str, outside: str = "") -> str:
    return f"<html><body>{outside}<article class='ltx_document'>{body}</article></body></html>"


def test_keeps_only_the_article():
    raw = (
        "<html><body><header>Head</header><nav>Menu</nav>"
        "<article class='ltx_document'><h1 class='ltx_title'>T</h1><p>Body</p></article>"
        "<footer>Foot</footer></body></html>"
    )
    article = clean_article(raw, BASE)
    assert article is not None
    assert "<p>Body</p>" in article.html
    for text in ("Head", "Menu", "Foot"):
        assert text not in article.html
    assert article.title == "T"
    assert CLEANER_VERSION == 7


def test_keeps_structure_and_math():
    body = (
        "<section id='S1'><h2>Intro</h2><h3>a</h3><h4>b</h4><h5>c</h5><h6>d</h6>"
        "<p>Text <a href='https://example.org/x'>link</a></p>"
        "<ul><li>u</li></ul><ol><li>o</li></ol>"
        "<table id='T1'><thead><tr><th>h</th></tr></thead>"
        "<tbody><tr><td>c</td></tr></tbody></table>"
        "<figure id='F1'><figcaption>cap</figcaption></figure>"
        "<table id='E1' class='ltx_equation'><tr><td>"
        "<math display='block'><semantics><mrow><mi>x</mi><mo>=</mo><mn>1</mn><mspace/></mrow>"
        "<annotation-xml encoding='MathML-Content'><ci>x1</ci><p>esc</p></annotation-xml>"
        "<annotation encoding='application/x-tex'>x=\\frac{a}{b}</annotation>"
        "</semantics></math></td></tr></table></section>"
    )
    html = clean_article(page(body), BASE).html
    for fragment in (
        '<section id="S1">',
        "<h2>Intro</h2>",
        "<h6>d</h6>",
        "<ul><li>u</li></ul>",
        "<ol><li>o</li></ol>",
        '<table id="T1"><thead><tr><th>h</th></tr></thead>',
        "<tbody><tr><td>c</td></tr></tbody></table>",
        '<figure id="F1"><figcaption>cap</figcaption></figure>',
        '<table id="E1" class="ltx_equation">',
        '<math display="block"><semantics><mrow><mi>x</mi><mo>=</mo><mn>1</mn>'
        "<mspace></mspace></mrow></semantics></math>",
        'href="https://example.org/x"',
    ):
        assert fragment in html
    assert "x1" not in html
    assert "esc" not in html
    assert "annotation" not in html
    assert "frac" not in html


def test_hostile_markup_is_dropped():
    body = (
        "<p style='color:red'>ok</p><script>alert(1)</script><img src=x onerror=alert(1)>"
        "<a href='javascript:alert(1)'>bad</a><style>p{}</style><iframe src='https://evil'></iframe>"
        "<svg><script>alert(2)</script></svg><math href='javascript:x'><mi>y</mi></math>"
        "<div class='ltx_page_footer'>gone</div>"
    )
    html = clean_article(page(body), BASE).html
    for bad in ("script", "onerror", "javascript:", "<style", "<iframe", "style=", "alert", "gone"):
        assert bad not in html
    assert "<p>ok</p>" in html
    assert "<a>bad</a>" in html
    assert "<math><mi>y</mi></math>" in html


def test_text_is_escaped():
    body = "<p>a &lt; b &amp; \"c\"</p><span id='a&quot; onclick=&quot;x'>t</span>"
    html = clean_article(page(body), BASE).html
    assert "a &lt; b &amp; &quot;c&quot;" in html
    assert 'id="a&quot; onclick=&quot;x"' in html
    assert ' onclick="' not in html


def test_images_are_collected():
    body = (
        "<img src='x1.png' alt='Fig'><img src='https://evil.example.org/x.png'>"
        "<img src='//arxiv.org.evil/y.png'><img src='https://arxiv.org@evil.example/x.png'>"
        "<img src='https://arxiv.org:1/x.png'>"
    )
    article = clean_article(page(body), BASE)
    assert article.images == ["https://arxiv.org/html/2401.00001v2/x1.png"]
    assert 'src="{{img:0}}"' in article.html
    assert 'alt="Fig"' in article.html
    assert article.html.count("<img") == 1


def test_external_links_open_outside():
    body = "<a href='https://example.org'>out</a><a href='#S2'>in</a>"
    html = clean_article(page(body), BASE).html
    assert '<a href="https://example.org" rel="noopener noreferrer" target="_blank">out</a>' in html
    assert '<a href="#S2">in</a>' in html


def test_only_ltx_classes_are_kept():
    html = clean_article(
        page("<p class='modal-overlay ltx_para'>a</p><p class='app'>b</p>"), BASE
    ).html
    assert '<p class="ltx_para">a</p><p>b</p>' in html


def test_version_is_read():
    unversioned = "https://arxiv.org/html/2401.00001/"
    linked = page(
        "<a href='https://arxiv.org/abs/2401.00001v3'>abs</a>",
        outside="<a href='https://arxiv.org/abs/1111.11111v9'>cited</a>",
    )
    assert clean_article(linked, unversioned).version == 3
    assert clean_article(linked, BASE).version == 2
    assert clean_article(page("<p>x</p>"), unversioned).version is None
    assert clean_article(linked, "https://example.org/").version is None


def test_no_article_is_none():
    assert clean_article("<html><body><p>nothing</p></body></html>", BASE) is None


def test_unclosed_tags_are_closed():
    html = clean_article("<article><p><em>open", BASE).html
    assert html == "<p><em>open</em></p>"


def test_drawings_are_rebuilt_from_a_whitelist():
    body = (
        "<svg viewBox='0 0 4 2' width='40' height='20'><g transform='translate(1,1)'>"
        "<path d='M 0 0 L 1 1' stroke='#000' onclick='x()' style='fill:red'/>"
        "<text x='1' font-size='9'>3</text><script>alert(1)</script></g></svg>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.html == (
        '<svg viewbox="0 0 4 2" width="40" height="20"><g transform="translate(1,1)">'
        '<path d="M 0 0 L 1 1" stroke="#000"></path><text x="1" font-size="9">3</text></g></svg>'
    )


def test_boxes_keep_their_html_text_and_pictures():
    body = (
        "<svg viewBox='0 0 10 5'><foreignObject width='10' height='5' style='font-size:10pt'>"
        "<span class='ltx_text app'>Prompt</span><img src='figs/scene.png' alt='Scene'>"
        "<p onclick='x()'>P</p><rect width='1'/></foreignObject></svg>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.images == ["https://arxiv.org/html/2401.00001v2/figs/scene.png"]
    assert result.html == (
        '<svg viewbox="0 0 10 5"><foreignobject width="10" height="5">'
        '<span class="ltx_text">Prompt</span><img src="{{img:0}}" alt="Scene"><p>P</p>'
        "</foreignobject></svg>"
    )


def test_hostile_drawings_are_neutralised():
    body = (
        "<svg><a href='javascript:x()'><circle r='1'/></a><image href='https://evil.example.org/x'/>"
        "<use href='#c'/><animate attributeName='href' to='javascript:x()'/>"
        "<rect fill='url(https://evil.example.org/x)' clip-path='url(#c1)' stroke='javascript:x'/>"
        "<foreignObject><svg><script>alert(1)</script></svg>"
        "<iframe src='x'></iframe></foreignObject>"
        "</svg>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    for bad in ("javascript", "evil", "<image", "<use", "<animate", "<script", "<iframe", "<a "):
        assert bad not in result.html
    assert '<rect clip-path="url(#c1)"></rect>' in result.html
    assert '<circle r="1"></circle>' in result.html


def test_a_picture_arxiv_could_not_convert_becomes_a_marker():
    body = (
        "<figure><img src='' class='ltx_graphics ltx_missing ltx_missing_image' alt='x'></figure>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.images == []
    assert result.html == '<figure><span class="ltx_missing_image"></span></figure>'


def test_image_inside_other_dropped_markup_stays_dropped():
    body = "<noscript><img src='a.png'></noscript><svg><noscript><img src='b.png'></noscript></svg>"
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.images == []
    assert "<img" not in result.html


def test_svg_figure_file_becomes_an_image():
    body = (
        "<figure id='F1'><object type='image/svg+xml' data='fig/plot.svg' class='ltx_graphics'"
        " width='698' height='288'><p>fallback</p></object></figure>"
        "<object type='application/x-shockwave-flash' data='x.swf'></object>"
        "<object type='image/svg+xml' data='https://evil.example.org/x.svg'></object>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.images == ["https://arxiv.org/html/2401.00001v2/fig/plot.svg"]
    assert (
        result.html == '<figure id="F1"><img src="{{img:0}}" class="ltx_graphics" alt=""></figure>'
    )


def test_prescripts_are_kept():
    body = (
        "<math><mmultiscripts><mi>X</mi><none></none><mi>a</mi>"
        "<mprescripts></mprescripts><mi>b</mi><none></none></mmultiscripts></math>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert "<mmultiscripts><mi>X</mi><none></none>" in result.html
    assert "<mprescripts></mprescripts>" in result.html


def test_footnote_marks_take_the_focus():
    body = "<p>Text<span class='ltx_note'><sup class='ltx_note_mark'>1</sup></span></p>"
    result = clean_article(page(body), BASE)
    assert result is not None
    assert '<sup class="ltx_note_mark" tabindex="0">1</sup>' in result.html


def test_css_escapes_never_reach_a_drawing():
    body = (
        "<svg><rect fill='u\\rl(https://evil.example/x#p)'"
        " clip-path='u\\72 l(https://e/c#c)' x='1'/></svg>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.html == '<svg><rect x="1"></rect></svg>'


def test_html_markers_never_land_inside_a_drawing():
    body = (
        "<svg><g><img class='ltx_missing_image'><object type='image/svg+xml' data='a.svg'></object>"
        "<path d='M 0 0'/></g></svg>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.html == '<svg><g><path d="M 0 0"></path></g></svg>'
    assert result.images == []


def test_only_the_text_colour_survives_a_style():
    body = (
        "<p><span class='ltx_text ltx_font_bold' style='--ltx-fg-color:#163466;'>RLVB</span>"
        "<span style='--ltx-fg-color:#163466; background:url(https://evil.example/x)'>a</span>"
        "<span style='--ltx-fg-color:red'>b</span>"
        "<span style='color:#fff;--ltx-fg-color:#000'>c</span></p>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.html == (
        '<p><span class="ltx_text ltx_font_bold" style="--ltx-fg-color:#163466">RLVB</span>'
        "<span>a</span><span>b</span>"
        '<span style="--ltx-fg-color:#000">c</span></p>'
    )


def test_a_coloured_box_keeps_its_background_with_its_text_colour():
    body = (
        "<span style='--ltx-fg-color:#FFFFFF;--ltx-bg-color:#0000FF'>box</span>"
        "<span style='--ltx-fg-color:#fff;background:#00f'>plain</span>"
        "<span style='--ltx-fg-color:#000;--ltx-fg-color:#c00'>last</span>"
        "<span style='--ltx-fg-color:#12345'>bad</span>"
    )
    result = clean_article(page(body), BASE)
    assert result is not None
    assert result.html == (
        '<span style="--ltx-fg-color:#FFFFFF;--ltx-bg-color:#0000FF">box</span>'
        "<span>plain</span>"  # a background it cannot keep: the text colour goes too
        '<span style="--ltx-fg-color:#c00">last</span><span>bad</span>'
    )
