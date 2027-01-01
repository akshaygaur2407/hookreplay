"""Send a built email: over Brevo's HTTPS API when BREVO_API_KEY is set, otherwise SMTP.
Render's free services block SMTP ports, so production there uses the API."""

from email.message import EmailMessage
from email.utils import parseaddr

import aiosmtplib
import httpx

from app import config

BREVO_URL = "https://api.brevo.com/v3/smtp/email"


def enabled() -> bool:
    return bool(config.BREVO_API_KEY or config.SMTP_HOST)


def brevo_payload(msg: EmailMessage) -> dict:
    name, address = parseaddr(msg["From"])
    return {
        "sender": {"name": name or "HookReplay", "email": address},
        "to": [{"email": msg["To"]}],
        "subject": msg["Subject"],
        "textContent": msg.get_body(("plain",)).get_content(),
        "htmlContent": msg.get_body(("html",)).get_content(),
    }


async def send(msg: EmailMessage, **smtp) -> None:
    if not config.BREVO_API_KEY:
        await aiosmtplib.send(msg, **smtp)
        return
    async with httpx.AsyncClient(timeout=15) as client:
        response = await client.post(
            BREVO_URL, json=brevo_payload(msg), headers={"api-key": config.BREVO_API_KEY}
        )
    response.raise_for_status()
