"""
Campaign Extension Models: Spend Entries, Change Logs, and Notes.
Attached to CampaignMapping so every sheet-synced campaign supports
budget/spend tracking, structured change history, and team notes.
"""
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, Numeric, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.timezone import utc_now
from app.db.database import Base

if TYPE_CHECKING:
    from app.models.campaign_mapping import CampaignMapping
    from app.models.user import User


class CampaignSpendEntry(Base):
    """Manual dated ad-spend entry for a campaign (enables CPL / Cost-per-Sale)."""
    __tablename__ = "campaign_spend_entries"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    campaign_mapping_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    spend_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    currency: Mapped[str] = mapped_column(String(10), nullable=False, default="USD", server_default="USD")
    impressions: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    clicks: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    reach: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    frequency: Mapped[Optional[Decimal]] = mapped_column(Numeric(8, 3), nullable=True)
    ctr: Mapped[Optional[Decimal]] = mapped_column(Numeric(8, 4), nullable=True)
    cpc: Mapped[Optional[Decimal]] = mapped_column(Numeric(10, 4), nullable=True)
    cpm: Mapped[Optional[Decimal]] = mapped_column(Numeric(10, 4), nullable=True)
    meta_leads: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    original_amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    original_currency: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    source: Mapped[str] = mapped_column(String(20), nullable=False, default="manual", server_default="manual", index=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )

    campaign_mapping: Mapped["CampaignMapping"] = relationship(
        "CampaignMapping", back_populates="spend_entries"
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by], lazy="selectin")


class CampaignPublication(Base):
    """A single push/publish event to Meta/ad platform grouping one or more changes."""
    __tablename__ = "campaign_publications"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    campaign_mapping_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    publication_number: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    title: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    published_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False, index=True
    )
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )

    campaign_mapping: Mapped["CampaignMapping"] = relationship(
        "CampaignMapping", back_populates="publications"
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by], lazy="selectin")
    changes: Mapped[List["CampaignChangeLog"]] = relationship(
        "CampaignChangeLog",
        back_populates="publication",
        cascade="all, delete-orphan",
        order_by="CampaignChangeLog.created_at.asc()",
    )


class CampaignChangeLog(Base):
    """Structured change history (auto-logged CRM edits + manual ad-manager tweaks)."""
    __tablename__ = "campaign_change_logs"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    campaign_mapping_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    publication_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("campaign_publications.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    category: Mapped[str] = mapped_column(String(50), nullable=False, default="other")
    scope: Mapped[str] = mapped_column(String(20), nullable=False, default="external", server_default="external")
    summary: Mapped[str] = mapped_column(String(255), nullable=False)
    previous_value: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    new_value: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    effective_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )
    review_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    actual_outcome: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    video_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    removed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    removal_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_manual: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    meta_event_key: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, index=True)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )

    campaign_mapping: Mapped["CampaignMapping"] = relationship(
        "CampaignMapping", back_populates="change_logs"
    )
    publication: Mapped[Optional["CampaignPublication"]] = relationship(
        "CampaignPublication", back_populates="changes"
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by], lazy="selectin")


class CampaignNote(Base):
    """Timestamped & optionally pinned team note on a campaign."""
    __tablename__ = "campaign_notes"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    campaign_mapping_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    content: Mapped[str] = mapped_column(Text, nullable=False)
    is_pinned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )
    updated_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=True
    )

    campaign_mapping: Mapped["CampaignMapping"] = relationship(
        "CampaignMapping", back_populates="notes_list"
    )
    creator: Mapped[Optional["User"]] = relationship("User", foreign_keys=[created_by], lazy="selectin")


class MetaAdCreative(Base):
    """Read-only synced Meta Ad / Video Creative snapshot & rolling performance."""
    __tablename__ = "meta_ad_creatives"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    campaign_mapping_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("campaign_mappings.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    meta_ad_account_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    meta_ad_account_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    meta_campaign_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    meta_campaign_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    meta_adset_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    meta_adset_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    meta_ad_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    ad_name: Mapped[str] = mapped_column(String(255), nullable=False)
    status: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    effective_status: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    creative_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    headline: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    primary_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    call_to_action: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    thumbnail_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    image_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    video_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    video_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_video: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    targeting_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    adset_daily_budget_usd: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    spend_usd: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0, server_default="0")
    impressions: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    reach: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    clicks: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    ctr: Mapped[Optional[Decimal]] = mapped_column(Numeric(8, 4), nullable=True)
    cpc: Mapped[Optional[Decimal]] = mapped_column(Numeric(10, 4), nullable=True)
    cpm: Mapped[Optional[Decimal]] = mapped_column(Numeric(10, 4), nullable=True)
    meta_leads: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    video_plays_3s: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # Per-day Meta insights keyed by YYYY-MM-DD (ad-account calendar). Used to honor
    # the analytics selected range (MTD / this month / custom) instead of a fixed window.
    daily_metrics: Mapped[Dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    # Every video Meta delivered inside this ad, with per-day spend and leads.
    # A single ad can rotate several videos; the creative record only stores one.
    video_assets: Mapped[Dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    # publisher_platform + platform_position, with per-day delivery.
    placement_metrics: Mapped[Dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    # Structured ad-set targeting: locations, age, lookalikes, saved audiences, and
    # the Meta delivery estimate of people that targeting can reach.
    targeting_detail: Mapped[Dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    audience_size_lower: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    audience_size_upper: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    quality_ranking: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    engagement_rate_ranking: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    conversion_rate_ranking: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    meta_updated_time: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
