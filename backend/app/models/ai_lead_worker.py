"""State for the Azure OpenAI worker that qualifies a lead from chat."""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.timezone import utc_now
from app.db.database import Base


class AiLeadWorkerState(Base):
    """One row per lead. Tracks what the chat worker still needs and when to nudge."""

    __tablename__ = "ai_lead_worker_states"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    lead_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("leads.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    channel: Mapped[str] = mapped_column(String(16), nullable=False, default="sms")
    reply_to: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    worked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    stopped_reason: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    last_inbound_sid: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    handling_sid: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    last_question: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_outbound_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    nudge_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_nudge_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    credit_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
