"""
Pydantic Schemas for Campaign Mapping
"""
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field
from typing import Literal

# Use string literals to match the database enum values
MatchTypeStr = Literal["exact", "contains", "starts_with", "ends_with", "regex"]
CampaignLanguageStr = Literal["es", "en"]
BudgetTypeStr = Literal["daily", "lifetime"]
ChangeCategoryStr = Literal[
    "budget",
    "offer",
    "creative",
    "status",
    "display_name",
    "language",
    "audience",
    "ad_copy",
    "schedule",
    "whatsapp",
    "other",
]


class CampaignMappingBase(BaseModel):
    """Base campaign mapping schema"""
    match_pattern: str = Field(..., min_length=1, max_length=255, description="Pattern to match in campaign name")
    match_type: MatchTypeStr = Field(default="contains", description="How to match the pattern")
    display_name: str = Field(..., min_length=1, max_length=255, description="Display name for frontend")
    targeting_message: Optional[str] = Field(
        None,
        max_length=2000,
        description="Targeting/audience description shown on hover in the UI",
    )
    language: CampaignLanguageStr = Field(
        default="es",
        description="Language for leads matching this campaign ('es' or 'en')",
    )
    dealership_id: Optional[UUID] = Field(None, description="Dealership for leads (overrides sync source default)")
    priority: int = Field(default=100, ge=0, le=1000, description="Priority for matching (lower = higher priority)")


class CampaignMappingCreate(CampaignMappingBase):
    """Schema for creating a campaign mapping (Super Admin only)"""
    is_active: bool = Field(default=True)


class CampaignMappingUpdate(BaseModel):
    """Schema for updating a campaign mapping (Super Admin only - full update)"""
    match_pattern: Optional[str] = Field(None, min_length=1, max_length=255)
    match_type: Optional[MatchTypeStr] = None
    display_name: Optional[str] = Field(None, min_length=1, max_length=255)
    targeting_message: Optional[str] = Field(None, max_length=2000)
    language: Optional[CampaignLanguageStr] = None
    dealership_id: Optional[UUID] = None
    priority: Optional[int] = Field(None, ge=0, le=1000)
    is_active: Optional[bool] = None


class CampaignMappingDisplayNameUpdate(BaseModel):
    """Schema for updating display name, targeting message, and language (Manager / BDC / Super Admin)"""
    display_name: str = Field(..., min_length=1, max_length=255, description="New display name")
    targeting_message: Optional[str] = Field(
        None,
        max_length=2000,
        description="Targeting/audience notes shown on lead details near the source",
    )
    language: Optional[CampaignLanguageStr] = Field(
        None,
        description="Language for leads matching this campaign ('es' or 'en')",
    )


class DealershipBrief(BaseModel):
    """Brief dealership info"""
    id: UUID
    name: str

    class Config:
        from_attributes = True


class UserBrief(BaseModel):
    """Brief user info"""
    id: UUID
    email: str
    first_name: str
    last_name: Optional[str] = None

    class Config:
        from_attributes = True


class SyncSourceBrief(BaseModel):
    """Brief sync source info"""
    id: UUID
    name: str
    display_name: str

    class Config:
        from_attributes = True


class CampaignMappingResponse(CampaignMappingBase):
    """Schema for campaign mapping response"""
    id: UUID
    sync_source_id: UUID
    is_active: bool
    leads_matched: int
    created_by: Optional[UUID] = None
    updated_by: Optional[UUID] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    
    # Nested objects
    dealership: Optional[DealershipBrief] = None
    creator: Optional[UserBrief] = None
    updater: Optional[UserBrief] = None
    sync_source: Optional[SyncSourceBrief] = None

    class Config:
        from_attributes = True


class CampaignMappingList(BaseModel):
    """List of campaign mappings"""
    items: List[CampaignMappingResponse]
    total: int


class WhatsAppTemplateBrief(BaseModel):
    """Brief WhatsApp template info for campaign mapping responses"""
    id: UUID
    content_sid: str
    name: str
    variable_names: List[str] = []

    class Config:
        from_attributes = True


class CampaignMappingVersionBrief(BaseModel):
    """One saved display name and targeting message."""
    id: UUID
    display_name: str
    targeting_message: Optional[str] = None
    created_at: datetime
    is_current: bool = False


class ApplyCampaignVersionResponse(BaseModel):
    updated_leads: int
    display_name: str
    targeting_message: Optional[str] = None


class CampaignMetricsBrief(BaseModel):
    """Live campaign-level analytics computed from leads, appointments, and spend."""
    total_leads: int = 0
    worked: int = 0
    worked_pct: float = 0.0
    interested: int = 0
    interested_pct: float = 0.0
    stips: int = 0
    stips_pct: float = 0.0
    partner_sent: int = 0
    appt_set: int = 0
    appt_set_pct: float = 0.0
    showed_up: int = 0
    show_rate_pct: float = 0.0
    no_show: int = 0
    converted: int = 0
    converted_pct: float = 0.0
    lost: int = 0
    lost_pct: float = 0.0
    first_lead_at: Optional[datetime] = None
    last_lead_at: Optional[datetime] = None
    total_spend: float = 0.0
    spend_estimated: bool = False
    daily_budget: Optional[float] = None
    active_days: int = 0
    impressions: int = 0
    clicks: int = 0
    cpl: Optional[float] = None
    cost_per_appt: Optional[float] = None
    cost_per_sale: Optional[float] = None


class CampaignMappingForDealership(BaseModel):
    """Campaign mapping view for Dealership Admin/Owner/BDC (view-only) & Super Admin (edit)."""
    id: UUID
    sync_source_id: UUID
    sync_source_name: str
    match_pattern: str
    match_type: MatchTypeStr
    display_name: str
    targeting_message: Optional[str] = None
    language: CampaignLanguageStr = "es"
    dealership_id: Optional[UUID] = None
    dealership_name: Optional[str] = None
    is_active: bool
    is_auto_mapped: bool = False
    # Live delivery status from Meta Ads. Present when the campaign is linked.
    meta_campaign_id: Optional[str] = None
    meta_status: Optional[str] = None
    meta_ad_account_name: Optional[str] = None
    meta_last_synced_at: Optional[datetime] = None
    leads_matched: int
    updated_at: Optional[datetime] = None
    # Optional advanced campaign settings
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    objective: Optional[str] = None
    owner_name: Optional[str] = None
    currency: str = "USD"
    budget_type: Optional[BudgetTypeStr] = None
    budget_amount: Optional[float] = None
    planned_total_budget: Optional[float] = None
    target_locations: Optional[str] = None
    offer_details: Optional[str] = None
    landing_page_url: Optional[str] = None
    ad_primary_text: Optional[str] = None
    ad_headline: Optional[str] = None
    form_details: Optional[str] = None
    # Live analytics summary
    metrics: CampaignMetricsBrief = Field(default_factory=CampaignMetricsBrief)
    # WhatsApp campaign fields
    whatsapp_template_id: Optional[UUID] = None
    whatsapp_template: Optional[WhatsAppTemplateBrief] = None
    whatsapp_auto_send: bool = False
    versions: List[CampaignMappingVersionBrief] = Field(default_factory=list)
    latest_change_log_id: Optional[UUID] = None
    
    class Config:
        from_attributes = True


class DealershipCampaignMappingList(BaseModel):
    """List of campaign mappings for a dealership"""
    dealership_id: UUID
    dealership_name: str
    items: List[CampaignMappingForDealership]
    total: int


class CampaignWhatsAppTemplateUpdate(BaseModel):
    """Schema for updating WhatsApp template assignment for a campaign"""
    whatsapp_template_id: Optional[UUID] = Field(None, description="WhatsApp template ID (null to remove)")
    whatsapp_auto_send: bool = Field(False, description="Auto-send template when new lead matches")


class CampaignStatusUpdate(BaseModel):
    """Toggle Active / Inactive on a campaign (Super Admin only)."""
    is_active: bool
    reason: Optional[str] = Field(None, max_length=1000)


class CampaignAdvancedSettingsUpdate(BaseModel):
    """Update basic + optional advanced campaign settings (Super Admin only)."""
    display_name: Optional[str] = Field(None, min_length=1, max_length=255)
    targeting_message: Optional[str] = Field(None, max_length=2000)
    language: Optional[CampaignLanguageStr] = None
    dealership_id: Optional[UUID] = None
    is_active: Optional[bool] = None
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    objective: Optional[str] = Field(None, max_length=150)
    owner_name: Optional[str] = Field(None, max_length=150)
    currency: Optional[str] = Field(None, max_length=10)
    budget_type: Optional[BudgetTypeStr] = None
    budget_amount: Optional[Decimal] = None
    planned_total_budget: Optional[Decimal] = None
    target_locations: Optional[str] = Field(None, max_length=2000)
    offer_details: Optional[str] = Field(None, max_length=2000)
    landing_page_url: Optional[str] = Field(None, max_length=500)
    ad_primary_text: Optional[str] = Field(None, max_length=5000)
    ad_headline: Optional[str] = Field(None, max_length=255)
    form_details: Optional[str] = Field(None, max_length=4000)
    internal_note: Optional[str] = Field(None, max_length=5000)
    change_reason: Optional[str] = Field(None, max_length=1000)
    change_scope: Optional[Literal["external", "internal"]] = None
    effective_at: Optional[datetime] = None
    review_date: Optional[date] = None
    video_url: Optional[str] = Field(None, max_length=10000)
    pending_video_upload: Optional[bool] = None


class CampaignSpendEntryCreate(BaseModel):
    spend_date: date
    amount: Decimal = Field(..., ge=0)
    currency: str = Field(default="USD", max_length=10)
    impressions: Optional[int] = Field(None, ge=0)
    clicks: Optional[int] = Field(None, ge=0)
    notes: Optional[str] = Field(None, max_length=1000)


class CampaignSpendEntryResponse(BaseModel):
    id: UUID
    campaign_mapping_id: UUID
    spend_date: date
    amount: float
    currency: str
    impressions: Optional[int] = None
    clicks: Optional[int] = None
    notes: Optional[str] = None
    created_by_name: Optional[str] = None
    created_at: datetime


class CampaignChangeLogCreate(BaseModel):
    publication_id: Optional[UUID] = None
    category: ChangeCategoryStr = "other"
    scope: Literal["external", "internal"] = "external"
    summary: str = Field(..., min_length=1, max_length=255)
    previous_value: Optional[str] = Field(None, max_length=2000)
    new_value: Optional[str] = Field(None, max_length=2000)
    reason: Optional[str] = Field(None, max_length=2000)
    effective_at: Optional[datetime] = None
    review_date: Optional[date] = None
    video_url: Optional[str] = Field(None, max_length=10000)
    removed_at: Optional[datetime] = None
    removal_reason: Optional[str] = Field(None, max_length=2000)


class CampaignChangeLogUpdate(BaseModel):
    publication_id: Optional[UUID] = None
    category: Optional[ChangeCategoryStr] = None
    scope: Optional[Literal["external", "internal"]] = None
    summary: Optional[str] = Field(None, min_length=1, max_length=255)
    previous_value: Optional[str] = Field(None, max_length=2000)
    new_value: Optional[str] = Field(None, max_length=2000)
    review_date: Optional[date] = None
    actual_outcome: Optional[str] = Field(None, max_length=2000)
    reason: Optional[str] = Field(None, max_length=2000)
    video_url: Optional[str] = Field(None, max_length=10000)
    removed_at: Optional[datetime] = None
    removal_reason: Optional[str] = Field(None, max_length=2000)


class CampaignChangeLogResponse(BaseModel):
    id: UUID
    campaign_mapping_id: UUID
    publication_id: Optional[UUID] = None
    category: str
    scope: str = "external"
    summary: str
    previous_value: Optional[str] = None
    new_value: Optional[str] = None
    reason: Optional[str] = None
    effective_at: datetime
    review_date: Optional[date] = None
    actual_outcome: Optional[str] = None
    video_url: Optional[str] = None
    removed_at: Optional[datetime] = None
    removal_reason: Optional[str] = None
    is_manual: bool = False
    created_by_name: Optional[str] = None
    created_at: datetime


class CampaignPublicationChangeItemCreate(BaseModel):
    category: ChangeCategoryStr = "other"
    summary: str = Field(..., min_length=1, max_length=255)
    previous_value: Optional[str] = Field(None, max_length=2000)
    new_value: Optional[str] = Field(None, max_length=2000)
    reason: Optional[str] = Field(None, max_length=2000)
    video_url: Optional[str] = Field(None, max_length=10000)
    review_date: Optional[date] = None


class CampaignPublicationCreate(BaseModel):
    title: Optional[str] = Field(None, max_length=255)
    notes: Optional[str] = Field(None, max_length=2000)
    published_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    changes: List[CampaignPublicationChangeItemCreate] = Field(..., min_length=1)


class CampaignPublicationUpdate(BaseModel):
    title: Optional[str] = Field(None, max_length=255)
    notes: Optional[str] = Field(None, max_length=2000)
    published_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None


class CampaignPublicationMetrics(BaseModel):
    leads: int = 0
    share_pct: float = 0.0
    daily_budget: Optional[float] = None
    spend: float = 0.0
    spend_estimated: bool = False
    cpl: Optional[float] = None
    worked: int = 0
    worked_pct: float = 0.0
    interested: int = 0
    interested_pct: float = 0.0
    stips: int = 0
    stips_pct: float = 0.0
    partner_sent: int = 0
    partner_sent_pct: float = 0.0
    appt_set: int = 0
    appt_set_pct: float = 0.0
    showed_up: int = 0
    show_rate_pct: float = 0.0
    no_show: int = 0
    no_show_pct: float = 0.0
    converted: int = 0
    converted_pct: float = 0.0
    lost: int = 0
    lost_pct: float = 0.0
    is_baseline: bool = False
    vs_publication_number: Optional[int] = None
    leads_delta: Optional[int] = None
    daily_budget_delta: Optional[float] = None
    spend_delta: Optional[float] = None
    cpl_delta: Optional[float] = None
    worked_pct_delta: Optional[float] = None
    interested_pct_delta: Optional[float] = None
    stips_pct_delta: Optional[float] = None
    partner_sent_pct_delta: Optional[float] = None
    appt_set_pct_delta: Optional[float] = None
    show_rate_pct_delta: Optional[float] = None
    no_show_pct_delta: Optional[float] = None
    converted_pct_delta: Optional[float] = None
    lost_pct_delta: Optional[float] = None


class CampaignPublicationResponse(BaseModel):
    id: UUID
    campaign_mapping_id: UUID
    publication_number: int
    title: Optional[str] = None
    notes: Optional[str] = None
    published_at: datetime
    ended_at: Optional[datetime] = None
    effective_end_at: Optional[datetime] = None
    created_by_name: Optional[str] = None
    created_at: datetime
    changes: List[CampaignChangeLogResponse] = Field(default_factory=list)
    metrics: Optional[CampaignPublicationMetrics] = None


class CampaignNoteCreate(BaseModel):
    content: str = Field(..., min_length=1, max_length=5000)
    is_pinned: bool = False


class CampaignNoteUpdate(BaseModel):
    content: Optional[str] = Field(None, min_length=1, max_length=5000)
    is_pinned: Optional[bool] = None


class CampaignNoteResponse(BaseModel):
    id: UUID
    campaign_mapping_id: UUID
    content: str
    is_pinned: bool
    created_by_name: Optional[str] = None
    created_at: datetime
    updated_at: Optional[datetime] = None


class ChangeComparisonPeriod(BaseModel):
    period_label: str
    start_date: str
    end_date: str
    spend: float = 0.0
    spend_estimated: bool = False
    leads: int = 0
    cpl: Optional[float] = None


class CampaignChangeComparison(BaseModel):
    change_log_id: UUID
    summary: str
    category: str
    effective_date: str
    before: ChangeComparisonPeriod
    after: ChangeComparisonPeriod


class CampaignLeadIntake(BaseModel):
    is_receiving: bool = False
    status_label: str = "Paused"
    last_lead_at: Optional[datetime] = None
    sync_source_id: Optional[UUID] = None
    sync_source_name: str = "Unknown"
    last_synced_at: Optional[datetime] = None
    last_sync_error: Optional[str] = None
    meta_status: Optional[str] = None
    sheet_sync_active: bool = False


class CampaignDetailAnalyticsResponse(BaseModel):
    summary: CampaignMetricsBrief
    daily_trend: List[Dict[str, Any]] = Field(default_factory=list)
    stage_breakdown: List[Dict[str, Any]] = Field(default_factory=list)
    leads: List[Dict[str, Any]] = Field(default_factory=list)
    leads_total: int = 0
    change_comparisons: List[CampaignChangeComparison] = Field(default_factory=list)
    lead_intake: Optional[CampaignLeadIntake] = None
