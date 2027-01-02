from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.endpoint import utcnow


class AlertSetting(Base):
    """Which alerts an endpoint has switched on. No row means everything is off.

    No foreign keys: rows are removed by explicit code when an endpoint or account is deleted.
    """

    __tablename__ = "alert_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    endpoint_id: Mapped[int] = mapped_column(Integer, unique=True, index=True)
    failures_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    failures_threshold: Mapped[int] = mapped_column(Integer, default=5, server_default="5")
    failures_window_min: Mapped[int] = mapped_column(Integer, default=10, server_default="10")
    quiet_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    quiet_hours: Mapped[int] = mapped_column(Integer, default=6, server_default="6")
    digest_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Slack or Discord webhook URL, encrypted; the URL itself is a secret
    chat_webhook_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class AlertLog(Base):
    """One alert that was sent. The unique key doubles as the guard against duplicate emails:
    'failures' is keyed by the hour, 'quiet' by the id of the last request before the silence."""

    __tablename__ = "alert_logs"
    __table_args__ = (UniqueConstraint("endpoint_id", "kind", "bucket", name="uq_alert_once"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    endpoint_id: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str] = mapped_column(String(12))
    bucket: Mapped[int] = mapped_column(BigInteger)
    summary: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)