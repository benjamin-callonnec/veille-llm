import logging
import smtplib

import pytest

from veille_reader.kindle import (
    KINDLE_KEYS,
    KindleError,
    kindle_message,
    missing_keys,
    send_to_kindle,
)
from veille_reader.storage import ReaderStore

SENDER = "you@example.org"
KINDLE = "name@kindle.example.org"
ENV = {
    "SMTP_HOST": "smtp.example.org",
    "SMTP_PORT": "587",
    "SMTP_USER": SENDER,
    "SMTP_PASSWORD": "hunter2-secret",
    "KINDLE_TO": KINDLE,
}


class FakeMailer:
    def __init__(self, error: Exception | None = None) -> None:
        self.sent = []
        self.configs = []
        self.closed = False
        self.error = error

    def __call__(self, config):
        self.configs.append(config)
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.closed = True

    def send(self, message):
        if self.error is not None:
            raise self.error
        self.sent.append(message)


@pytest.fixture
def store(tmp_path):
    store = ReaderStore(tmp_path / "data")
    store.save_article("a1", "<h1>Paper</h1><p>Body</p>", "Paper", 1, 1)
    return store


def test_missing_keys_lists_only_absent_names():
    assert KINDLE_KEYS == ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "KINDLE_TO")
    assert missing_keys(ENV) == []
    assert missing_keys({"SMTP_HOST": "h", "SMTP_USER": ""}) == [
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASSWORD",
        "KINDLE_TO",
    ]


def test_kindle_message_has_one_epub_attachment():
    message = kindle_message(b"PK-epub", "2401.01234.epub", SENDER, KINDLE)
    assert message["From"] == SENDER
    assert message["To"] == KINDLE
    assert message["Subject"] == "2401.01234.epub"
    attachments = list(message.iter_attachments())
    assert len(attachments) == 1
    assert attachments[0].get_content_type() == "application/epub+zip"
    assert attachments[0].get_filename() == "2401.01234.epub"
    assert attachments[0].get_content() == b"PK-epub"


def test_send_to_kindle_sends_once(store):
    mailer = FakeMailer()
    send_to_kindle(store, "a1", "2401.01234", ENV, mailer)
    assert len(mailer.sent) == 1 and mailer.closed
    assert mailer.configs[0].host == "smtp.example.org" and mailer.configs[0].port == 587
    sent = mailer.sent[0]
    assert sent["To"] == KINDLE
    # the Kindle shows the file name or the subject: both carry the paper's title
    assert sent["Subject"] == "Paper"
    assert next(sent.iter_attachments()).get_filename() == "Paper.epub"


def test_a_mailer_without_context_manager_is_used_directly(store):
    class Plain:
        def __init__(self):
            self.sent = []

        def send(self, message):
            self.sent.append(message)

    plain = Plain()
    send_to_kindle(store, "a1", "2401.01234", ENV, lambda config: plain)
    assert len(plain.sent) == 1


def test_not_configured_names_the_missing_keys(store):
    mailer = FakeMailer()
    with pytest.raises(KindleError) as caught:
        send_to_kindle(store, "a1", "x", {**ENV, "KINDLE_TO": ""}, mailer)
    assert caught.value.reason == "not_configured"
    assert caught.value.missing == ["KINDLE_TO"]
    assert mailer.configs == []


def test_a_bad_port_is_not_configured(store):
    with pytest.raises(KindleError) as caught:
        send_to_kindle(store, "a1", "x", {**ENV, "SMTP_PORT": "abc"}, FakeMailer())
    assert caught.value.reason == "not_configured"
    assert caught.value.missing == ["SMTP_PORT"]


def test_no_article_is_no_html(tmp_path):
    store = ReaderStore(tmp_path / "data")
    with pytest.raises(KindleError) as caught:
        send_to_kindle(store, "a1", "x", ENV, FakeMailer())
    assert caught.value.reason == "no_html"


@pytest.mark.parametrize(
    "error",
    [
        smtplib.SMTPRecipientsRefused({KINDLE: (550, b"no " + KINDLE.encode())}),
        smtplib.SMTPAuthenticationError(535, f"bad login for {SENDER}".encode()),
        OSError(f"connection to {SENDER} refused"),
        UnicodeEncodeError("ascii", "pässword", 1, 2, "ordinal not in range(128)"),
        ValueError(f"bad address {KINDLE}"),
    ],
)
def test_send_failure_leaks_no_address(store, caplog, error):
    caplog.set_level(logging.DEBUG)
    with pytest.raises(KindleError) as caught:
        send_to_kindle(store, "a1", "x", ENV, FakeMailer(error))
    assert caught.value.reason == "send_failed"
    assert caught.value.__cause__ is None and caught.value.__suppress_context__
    assert "send failed" in caplog.text
    for secret in (SENDER, KINDLE, ENV["SMTP_PASSWORD"]):
        assert secret not in caplog.text
        assert secret not in str(caught.value)


def test_a_title_becomes_a_safe_file_name_and_an_untitled_paper_its_identifier(store):
    store.save_article("a1", "<p>Body</p>", 'A/B: "Why?" <test>', 1, 1)
    mailer = FakeMailer()
    send_to_kindle(store, "a1", "2401.01234", ENV, mailer)
    assert next(mailer.sent[0].iter_attachments()).get_filename() == "A B Why test.epub"
    store.save_article("a1", "<p>Body</p>", "", 1, 1)
    send_to_kindle(store, "a1", "hep-th/0101001", ENV, mailer)
    assert mailer.sent[1]["Subject"] == "hep-th/0101001"
    assert next(mailer.sent[1].iter_attachments()).get_filename() == "hep-th_0101001.epub"


def test_a_title_on_several_lines_is_one_subject_line(store):
    store.save_article("a1", "<p>Body</p>", "Long\n  title", 1, 1)
    mailer = FakeMailer()
    send_to_kindle(store, "a1", "2401.01234", ENV, mailer)
    assert mailer.sent[0]["Subject"] == "Long title"
