"""
Dealership outbound/inbound DID pool.

Each customer is sticky-assigned one active number so callbacks and SMS
land on the same DID that called them.
"""
import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.timezone import utc_now
from app.db.database import Base

if TYPE_CHECKING:
    from app.models.dealership import Dealership

STATUS_ACTIVE = "active"
STATUS_PAUSED = "paused"
STATUS_SPAM = "spam"
POOL_STATUSES = {STATUS_ACTIVE, STATUS_PAUSED, STATUS_SPAM}


class DealershipVoiceNumber(Base):
    """One Twilio DID in a dealership's calling/SMS pool."""

    __tablename__ = "dealership_voice_numbers"
    __table_args__ = (
        UniqueConstraint("phone_number", name="uq_dealership_voice_numbers_phone"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    dealership_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("dealerships.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    phone_number: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    twilio_sid: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    label: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=STATUS_ACTIVE, server_default=STATUS_ACTIVE)
    spam_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    spam_marked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=datetime.utcnow, nullable=False
    )

    dealership: Mapped["Dealership"] = relationship("Dealership", lazy="noload")

    def __repr__(self) -> str:
        return f"<DealershipVoiceNumber {self.phone_number} ({self.status})>"
