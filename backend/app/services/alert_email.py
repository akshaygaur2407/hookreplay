"""Emails for alerts. Anything that came from a user or a request is flattened or escaped first."""

from datetime import datetime
from email.message import EmailMessage
from email.utils import formataddr
from html import escape

from app import config
from app.services import mailer


def one_line(text: str, limit: int = 120) -> str:
    """Collapse all whitespace, line breaks included, and cut to a length."""
    return " ".join(text.split())[:limit]


def _utc(at: datetime) -> str:
    return at.strftime("%Y-%m-%d %H:%M UTC")


def _plural(n: int, one: str) -> str:
    return f"{n} {one if n == 1 else one + 's'}"


def build_alert_email(kind: str, label: str, info: dict) -> tuple[str, str, str]:
    """Returns (subject, plain text, html)."""
    label = one_line(label, 60) or "your endpoint"

    if kind == "failures":
        count, window = info["count"], info["window_min"]
        subject = f"[HookReplay] {_plural(count, 'forwarded request')} failed on {label}"
        paragraphs = [
            f"{_plural(count, 'forwarded request')} failed on {label} in the last {window} minutes.",
            (f"Your alert threshold is {info['threshold']}. The most recent problem: "
            f"{one_line(info.get('problem') or 'unknown', 200)}."),
            ("Open the request's Forward tab in HookReplay to see every attempt and what your "
            "server answered."),
        ]
        footer = "You get at most one failure alert per hour for an endpoint."
    elif kind == "quiet":
        hours = info["hours"]
        subject = f"[HookReplay] {label} has gone quiet"
        paragraphs = [
            f"No request has reached {label} for {_plural(hours, 'hour')}.",
            (f"The last one arrived at {_utc(info['last_received'])}. If you expected traffic, check "
            "that the sender still points at your capture URL and hasn't paused or removed the webhook."),
        ]
        footer = "This alert is sent once per quiet period. It arms again when the next request arrives."
    elif kind == "digest":
        subject = f"[HookReplay] Daily summary for {label}"
        paragraphs = [
            f"{_plural(info['total'], 'request')} reached {label} in the last 24 hours.",
            (f"Answered with an error status: {info['errors']}. "
             f"Failed forwarding: {info['failed']}."),
        ]
        footer = "Sent once a day, and only when something arrived."
    elif kind == "test":
        subject = "[HookReplay] Test alert"
        paragraphs = [
            f"This is a test alert for {label}. If you can read it, alerts for this endpoint will reach you."
        ]
        footer = "Nothing needs doing."
    else:
        raise ValueError(f"Unknown alert kind: {kind}")

    url = f"{config.PUBLIC_APP_URL}/app"
    closing = "Change or turn off alerts from the Alerts button on the endpoint."
    text = "\n\n".join([*paragraphs, f"Open HookReplay: {url}", footer, closing])

    body = "".join(
        f'<p style="margin:0 0 14px;color:#374151;font-size:14px;line-height:1.7;">{escape(p)}</p>'
        for p in paragraphs
    )
    html = f"""<!DOCTYPE html>
<html lang="en"><body style="margin:0;padding:32px 16px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
<tr><td style="padding:20px 28px;background:#111827;border-radius:12px 12px 0 0;color:#ffffff;font-size:18px;font-weight:700;">HookReplay</td></tr>
<tr><td style="padding:28px;">
{body}
<p style="margin:18px 0;"><a href="{escape(url, quote=True)}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;border-radius:8px;text-decoration:none;font-size:14px;">Open HookReplay</a></p>
<p style="margin:0 0 8px;color:#6b7280;font-size:12px;line-height:1.6;">{escape(footer)}</p>
<p style="margin:0;color:#9ca3af;font-size:12px;line-height:1.6;">{escape(closing)}</p>
</td></tr></table></td></tr></table></body></html>"""

    return subject, text, html


async def send_alert_email(to: str, subject: str, text: str, html: str) -> bool:
    """True when sent through SMTP. False when no SMTP server is set and it was printed instead."""
    if not mailer.enabled():
        print(f"\n[DEV] alert email to {to}\nSubject: {subject}\n\n{text}\n", flush=True)
        return False

    msg = EmailMessage()
    msg["From"] = formataddr(("HookReplay", config.SMTP_FROM))
    msg["To"] = to
    msg["Subject"] = one_line(subject, 200)
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")

    await mailer.send(
        msg,
        hostname=config.SMTP_HOST,
        port=config.SMTP_PORT,
        username=config.SMTP_USER,
        password=config.SMTP_PASSWORD,
        start_tls=True,
    )
    return True