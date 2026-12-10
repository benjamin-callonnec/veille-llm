"""Send the EPUB of a paper to the author's Kindle by e-mail (Amazon "Send to Kindle")."""

import logging
import smtplib
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager, nullcontext
from email.message import EmailMessage

from veille_llm.newsletter.smtp import Mailer, RecipientRefused, SmtpConfig, config_from_env
from veille_reader.epub import EpubError, epub_for
from veille_reader.storage import ReaderStore

log = logging.getLogger(__name__)

KINDLE_KEYS = ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "KINDLE_TO")


class KindleError(Exception):
    """The book was not sent: `reason` is a stable code, `missing` the unset key names."""

    def __init__(self, reason: str, missing: list[str] | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.missing = missing or []


def missing_keys(env: Mapping[str, str]) -> list[str]:
    return [name for name in KINDLE_KEYS if not env.get(name)]


def kindle_message(epub: bytes, filename: str, sender: str, to: str) -> EmailMessage:
    message = EmailMessage()
    message["From"] = sender
    message["To"] = to
    message["Subject"] = filename
    message.add_attachment(epub, maintype="application", subtype="epub+zip", filename=filename)
    return message


def send_to_kindle(
    store: ReaderStore,
    item_id: str,
    identifier: str,
    env: Mapping[str, str],
    mailer_factory: Callable[[SmtpConfig], Mailer],
) -> None:
    missing = missing_keys(env)
    if missing:
        raise KindleError("not_configured", missing)
    try:
        config = config_from_env(env)
    except ValueError:  # every key is set, so only the port can be unreadable
        raise KindleError("not_configured", ["SMTP_PORT"]) from None
    try:
        epub = epub_for(store, item_id, identifier)
    except EpubError as exc:
        raise KindleError(exc.reason) from None
    filename = identifier.replace("/", "_") + ".epub"  # old-style ids: hep-th/0101001
    try:
        message = kindle_message(epub, filename, config.user, env["KINDLE_TO"])
        mailer = mailer_factory(config)
        managed = mailer if isinstance(mailer, AbstractContextManager) else nullcontext(mailer)
        with managed:
            mailer.send(message)
    except (smtplib.SMTPException, OSError, RecipientRefused, UnicodeError, ValueError) as exc:
        # SMTP errors can echo addresses: the class name only, and no chained exception
        log.warning("Kindle send failed (%s)", type(exc).__name__)
        raise KindleError("send_failed") from None
