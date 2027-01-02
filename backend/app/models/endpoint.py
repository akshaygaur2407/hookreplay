from datetime import UTC, datetime, timedelta

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utcnow() -> datetime:
    # naive UTC, matches what the DB hands back
    return datetime.now(UTC).replace(tzinfo=None)


def default_expiry() -> datetime:
    return utcnow() + timedelta(hours=24)


class Endpoint(Base):
    __tablename__ = "endpoints"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String(32), unique=True, index=True)

    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, default=default_expiry)
    name: Mapped[str | None] = mapped_column(String(60), nullable=True)
    response_status: Mapped[int] = mapped_column(Integer, default=200, server_default="200")
    response_content_type: Mapped[str] = mapped_column(
        String(50), default="application/json", server_default="application/json"
    )
    response_body: Mapped[str | None] = mapped_column(Text, nullable=True)
    response_delay_ms: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    fail_remaining: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    fail_status: Mapped[int] = mapped_column(Integer, default=500, server_default="500")
    response_rules: Mapped[list | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    signature_provider: Mapped[str | None] = mapped_column(String(20), nullable=True)
    signature_secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    # where every captured request is forwarded; None means forwarding is off
    forward_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    forward_target_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    events = relationship(
        "Event",
        back_populates="endpoint",
        cascade="all, delete-orphan",
    )
