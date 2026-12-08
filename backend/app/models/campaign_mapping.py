"""
Campaign Mapping Model - Maps raw campaign names to display names and dealerships.
Super Admin creates mappings, Dealership Admin/Owner can edit display names.
"""
import uuid
from datetime import datetime
from decimal import Decimal
from enum import Enum
from typing import TYPE_CHECKING, List, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID, ENUM as PgENUM
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base
from app.core.timezone import utc_now

if TYPE_CHECKING:
    from app.models.lead_sync_source import LeadSyncSource
    from app.models.dealership import Dealership
    from app.models.user import User
    from app.models.campaign_mapping_version import CampaignMappingVersion
    from app.models.campaign_extensions import CampaignPublication, CampaignSpendEntry, CampaignChangeLog, CampaignNote
    from app.models.whatsapp_template import WhatsAppTemplate


class MatchType(str, Enum):
    """How to match the campaign pattern"""
    EXACT = "exact"
    CONTAINS = "contains"
    STARTS_WITH = "starts_with"
    ENDS_WITH = "ends_with"
    REGEX = "regex"


class CampaignMapping(Base):
    """
    Maps raw campaign names from sheets to display names and dealerships.
    - Super Admin creates mappings with pattern, display name, and dealership
    - Dealership Admin/Owner can edit only the display_name for their dealership
    """
    __tablename__ = "campaign_mappings"

    __table_args__ = (
        UniqueConstraint('sync_source_id', 'match_pattern', name='uq_campaign_mapping_source_pattern'),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )

    # Link to sync source
    sync_source_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("lead_sync_sources.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )

    # Pattern matching
    match_pattern: Mapped[str] = mapped_column(
        String(255), nullable=False,
        comment="Raw campaign name pattern to match (e.g., 'Toyota |Updated')"
    )
    match_type: Mapped[str] = mapped_column(
        PgENUM('exact', 'contains', 'starts_with', 'ends_with', 'regex', name='matchtype', create_type=False),
        nullable=False,
        default='contains',
        comment="How to match: contains, exact, starts_with, ends_with"
    )

    # Display name (editable by Dealership Admin/Owner)
    display_name: Mapped[str] = mapped_column(
        String(255), nullable=False,
        comment="Display name shown in frontend (editable by dealership admin)"
    )

    # Optional audience / targeting notes (hover on display name in UI)
    targeting_message: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True,
        comment="Targeting or audience description shown on hover in campaign mappings UI"
    )

    # Language for leads arriving from this campaign ('es' = Spanish, 'en' = English)
    language: Mapped[str] = mapped_column(
        String(10), nullable=False, default="es", server_default="es",
        comment="Language for leads matching this campaign ('es' or 'en')"
    )

    # Dealership assignment (override sync source default)
    dealership_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("dealerships.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
        comment="Dealership for leads matching this campaign (overrides sync source default)"
    )

    # Priority for matching (lower = higher priority)
    priority: Mapped[int] = mapped_column(
        Integer, default=100, nullable=False,
        comment="Priority for pattern matching (lower = higher priority)"
    )

    # Whether this mapping is active
    is_active: Mapped[bool] = mapped_column(
        Boolean, default=True, nullable=False
    )
    is_auto_mapped: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False,
        comment="True when auto-created from sheet sync until reviewed"
    )

    # Optional advanced campaign settings (schedule, identity, budget, audience, ad copy)
    started_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True,
        comment="Campaign start date (auto-filled from earliest lead, editable)"
    )
    ended_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True,
        comment="Optional campaign end date (null = ongoing)"
    )
    objective: Mapped[Optional[str]] = mapped_column(
        String(150), nullable=True,
        comment="Campaign objective (e.g. Lead Gen, Spanish SUV)"
    )
    owner_name: Mapped[Optional[str]] = mapped_column(
        String(150), nullable=True,
        comment="Campaign owner / media buyer"
    )
    currency: Mapped[str] = mapped_column(
        String(10), nullable=False, default="USD", server_default="USD",
        comment="Reporting currency"
    )
    budget_type: Mapped[Optional[str]] = mapped_column(
        String(20), nullable=True,
        comment="Budget cadence: daily or lifetime"
    )
    budget_amount: Mapped[Optional[Decimal]] = mapped_column(
        Numeric(12, 2), nullable=True,
        comment="Configured daily or lifetime budget amount"
    )
    planned_total_budget: Mapped[Optional[Decimal]] = mapped_column(
        Numeric(12, 2), nullable=True,
        comment="Planned total campaign budget"
    )
    target_locations: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True,
        comment="Target cities, ZIP codes, or radius"
    )
    offer_details: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True,
        comment="Vehicle or offer being promoted"
    )
    landing_page_url: Mapped[Optional[str]] = mapped_column(
        String(500), nullable=True,
        comment="Destination URL or form link"
    )
    ad_primary_text: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True,
        comment="Ad copy shown on Facebook/Instagram"
    )
    ad_headline: Mapped[Optional[str]] = mapped_column(
        String(255), nullable=True,
        comment="Ad headline"
    )
    form_details: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True,
        comment="Instant Form intro, questions, and consent summary"
    )

    # WhatsApp template assignment for campaign outreach
    whatsapp_template_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("whatsapp_templates.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
        comment="Default WhatsApp template for leads in this campaign"
    )
    whatsapp_auto_send: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False,
        comment="Auto-send WhatsApp template when new lead matches this campaign"
    )

    # Meta Marketing API read-only sync link
    meta_campaign_id: Mapped[Optional[str]] = mapped_column(
        String(64), nullable=True, index=True,
        comment="Linked Meta Ads campaign ID (read-only sync)"
    )
    meta_ad_account_id: Mapped[Optional[str]] = mapped_column(
        String(64), nullable=True, index=True,
        comment="Linked Meta Ad Account ID (e.g. act_1068808419242899)"
    )
    meta_ad_account_name: Mapped[Optional[str]] = mapped_column(
        String(255), nullable=True,
        comment="Friendly name of the linked Meta Ad Account"
    )
    meta_status: Mapped[Optional[str]] = mapped_column(
        String(50), nullable=True,
        comment="Live effective_status from Meta (ACTIVE, PAUSED, etc.)"
    )
    meta_last_synced_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True,
        comment="Timestamp of last successful Meta read-only sync"
    )

    # Statistics
    leads_matched: Mapped[int] = mapped_column(
        Integer, default=0, nullable=False,
        comment="Number of leads matched by this mapping"
    )

    # Audit trail
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        comment="Super Admin who created this mapping"
    )
    updated_by: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        comment="Last user who updated (could be dealership admin for display name)"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )
    updated_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=datetime.utcnow, nullable=True
    )

    # Relationships
    sync_source: Mapped["LeadSyncSource"] = relationship(
        "LeadSyncSource",
        back_populates="campaign_mappings",
        lazy="selectin"
    )
    dealership: Mapped[Optional["Dealership"]] = relationship(
        "Dealership",
        foreign_keys=[dealership_id],
        lazy="selectin"
    )
    creator: Mapped[Optional["User"]] = relationship(
        "User",
        foreign_keys=[created_by],
        lazy="selectin"
    )
    updater: Mapped[Optional["User"]] = relationship(
        "User",
        foreign_keys=[updated_by],
        lazy="selectin"
    )
    whatsapp_template: Mapped[Optional["WhatsAppTemplate"]] = relationship(
        "WhatsAppTemplate",
        foreign_keys=[whatsapp_template_id],
        lazy="selectin"
    )
    versions: Mapped[List["CampaignMappingVersion"]] = relationship(
        "CampaignMappingVersion",
        back_populates="campaign_mapping",
        lazy="noload",
        order_by="CampaignMappingVersion.created_at.desc()",
    )
    spend_entries: Mapped[List["CampaignSpendEntry"]] = relationship(
        "CampaignSpendEntry",
        back_populates="campaign_mapping",
        lazy="noload",
        cascade="all, delete-orphan",
        order_by="CampaignSpendEntry.spend_date.desc()",
    )
    publications: Mapped[List["CampaignPublication"]] = relationship(
        "CampaignPublication",
        back_populates="campaign_mapping",
        lazy="noload",
        cascade="all, delete-orphan",
        order_by="CampaignPublication.published_at.desc(), CampaignPublication.publication_number.desc()",
    )
    change_logs: Mapped[List["CampaignChangeLog"]] = relationship(
        "CampaignChangeLog",
        back_populates="campaign_mapping",
        lazy="noload",
        cascade="all, delete-orphan",
        order_by="CampaignChangeLog.effective_at.desc()",
    )
    notes_list: Mapped[List["CampaignNote"]] = relationship(
        "CampaignNote",
        back_populates="campaign_mapping",
        lazy="noload",
        cascade="all, delete-orphan",
        order_by="CampaignNote.is_pinned.desc(), CampaignNote.created_at.desc()",
    )

    def matches(self, campaign_name: str) -> bool:
        """Check if a campaign name matches this mapping's pattern"""
        if not campaign_name or not self.match_pattern:
            return False
        
        campaign_clean = campaign_name.strip()
        pattern_clean = self.match_pattern.strip()
        campaign_lower = campaign_clean.lower()
        pattern_lower = pattern_clean.lower()
        
        if self.match_type == 'exact':
            return campaign_lower == pattern_lower
        elif self.match_type == 'starts_with':
            return campaign_lower.startswith(pattern_lower)
        elif self.match_type == 'ends_with':
            return campaign_lower.endswith(pattern_lower)
        elif self.match_type == 'regex':
            import re
            try:
                return bool(re.search(pattern_clean, campaign_clean, re.IGNORECASE))
            except re.error:
                return False
        else:  # 'contains' (default)
            return pattern_lower in campaign_lower

    def __repr__(self) -> str:
        return f"<CampaignMapping '{self.match_pattern}' -> '{self.display_name}'>"
