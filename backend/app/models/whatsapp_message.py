"""
Bulk WhatsApp template send tracking.

Official Twilio sends are stored on WhatsAppLog. This table only tracks
admin bulk template jobs (Content SID campaigns).
"""
import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base
from app.core.timezone import utc_now

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.dealership import Dealership


class WhatsAppBulkSend(Base):
    """
    Tracks bulk Twilio Content Template sends.
    """
    __tablename__ = "whatsapp_bulk_sends"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )
    dealership_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("dealerships.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )
    name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    message_template: Mapped[str] = mapped_column(Text, nullable=False)
    filter_criteria: Mapped[dict] = mapped_column(
        JSONB,
        default=dict,
        nullable=False
    )

    total_recipients: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    sent_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    delivered_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    failed_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    # Status: pending, in_progress, completed, cancelled
    status: Mapped[str] = mapped_column(
        String(20),
        default="pending",
        nullable=False,
        index=True
    )
    started_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True
    )
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utc_now,
        nullable=False,
        index=True
    )

    user: Mapped["User"] = relationship("User", lazy="noload")
    dealership: Mapped[Optional["Dealership"]] = relationship("Dealership", lazy="noload")

    def __repr__(self) -> str:
        return f"<WhatsAppBulkSend {self.status} recipients={self.total_recipients}>"
