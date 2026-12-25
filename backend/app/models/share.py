from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, false, true
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.models.endpoint import utcnow


class SharedLink(Base):
    __tablename__ = "shared_links"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # No foreign keys on these two: requests are pruned and endpoints deleted by explicit code,
    # which removes the links that point at them.
    endpoint_id: Mapped[int] = mapped_column(Integer, index=True)
    event_id: Mapped[int] = mapped_column(Integer, index=True)
    # only a hash of the link's token is stored, so the link can't be recovered from the database
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    redact_secrets: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    include_ip: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    include_body: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    view_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_viewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)