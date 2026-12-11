"""
Lead Cohort & BDC Productivity Analytics Service.

Computes:
1. Lead Cohort Analysis for leads arriving in a selected date/range:
   - End-to-end funnel with counts, % of total, and step-to-step %
   - Campaign performance matrix
   - Pipeline stage breakdown
   - Appointment & show-up outcome matrix
   - Partner store performance matrix
2. BDC Agent Productivity Matrix:
   - Supports two modes:
     - "activity": all work done by each BDC agent in the date range
       (leads worked, calls, connected calls, notes, appts set, arrived, no-show, sold)
     - "cohort": each BDC agent's work strictly on the leads that arrived in the date range
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from statistics import median
from typing import Any, Dict, List, Optional, Set, Tuple
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.activity import Activity, ActivityType
from app.models.appointment import Appointment, AppointmentStatus
from app.models.call_log import CallDirection, CallLog, CallStatus
from app.models.campaign_extensions import (
    CampaignChangeLog,
    CampaignPublication,
    CampaignSpendEntry,
    MetaAdCreative,
)
from app.models.campaign_mapping import CampaignMapping
from app.models.campaign_mapping_version import CampaignMappingVersion
from app.models.customer import Customer
from app.models.customer_stip_document import CustomerStipDocument
from app.models.follow_up import FollowUp
from app.models.lead import Lead, LeadSource
from app.models.lead_campaign import LeadCampaign
from app.models.lead_stage import LeadStage
from app.models.lead_stip_document import LeadStipDocument
from app.models.partner_store import PartnerStore
from app.models.user import User, UserRole
from app.models.user_dealership_access import UserDealershipAccess
from app.services.campaign_analytics_service import (
    _ensure_utc,
    _is_daily_budget_rate_change,
    _parse_money_value,
    apply_publication_deltas,
    compute_campaign_window_spend,
    compute_publication_windows,
    resolve_campaign_active_bounds,
)

# Status groups for appointments
APPT_SET_STATUSES = {
    AppointmentStatus.SCHEDULED,
    AppointmentStatus.CONFIRMED,
    AppointmentStatus.ARRIVED,
    AppointmentStatus.IN_SHOWROOM,
    AppointmentStatus.IN_PROGRESS,
    AppointmentStatus.COMPLETED,
    AppointmentStatus.NO_SHOW,
    AppointmentStatus.SOLD,
}

APPT_SHOWED_STATUSES = {
    AppointmentStatus.ARRIVED,
    AppointmentStatus.IN_SHOWROOM,
    AppointmentStatus.IN_PROGRESS,
    AppointmentStatus.COMPLETED,
    AppointmentStatus.SOLD,
}

APPT_STATUS_LABELS: Dict[str, str] = {
    "scheduled": "Scheduled",
    "confirmed": "Confirmed",
    "arrived": "Arrived",
    "in_showroom": "In Showroom",
    "in_progress": "In Progress",
    "completed": "Completed",
    "sold": "Sold",
    "no_show": "No Show",
    "cancelled": "Cancelled",
    "rescheduled": "Rescheduled",
}

APPT_STATUS_ORDER = [
    "scheduled",
    "confirmed",
    "arrived",
    "in_showroom",
    "in_progress",
    "completed",
    "sold",
    "no_show",
    "cancelled",
    "rescheduled",
]

INTERESTED_STAGE_NAMES = {
    "interested",
    "in_showroom",
    "negotiation",
    "qualified",
    "converted",
}

LOST_STAGE_NAMES = {
    "lost",
    "not_interested",
    "couldnt_qualify",
}

WORK_ACTIVITY_TYPES = (
    ActivityType.NOTE_ADDED,
    ActivityType.CALL_LOGGED,
    ActivityType.EMAIL_SENT,
    ActivityType.SMS_SENT,
    ActivityType.WHATSAPP_SENT,
    ActivityType.APPOINTMENT_SCHEDULED,
    ActivityType.FOLLOW_UP_SCHEDULED,
)

SOURCE_LABELS: Dict[str, str] = {
    "google_sheets": "Google Sheets",
    "meta_ads": "Meta Ads",
    "manual": "Manual",
    "website": "Website",
    "referral": "Referral",
    "walk_in": "Walk-in",
    "whatsapp_inbound": "WhatsApp Inbound",
    "sms_inbound": "SMS Inbound",
}


def _pct(numerator: int, denominator: int) -> float:
    if denominator <= 0:
        return 0.0
    return round((numerator / denominator) * 100.0, 1)


def _status_str(val: Any) -> str:
    return val.value if hasattr(val, "value") else str(val)


def _normalize_status_key(val: Any) -> str:
    if not val:
        return ""
    return str(val).strip().lower().replace(" ", "_").replace("'", "")


class CohortDrillLead(BaseModel):
    id: str
    name: str
    phone: Optional[str] = None
    email: Optional[str] = None
    outcome: Optional[str] = None
    stage: Optional[str] = None
    source: Optional[str] = None
    created_at: Optional[datetime] = None
    last_inbound_at: Optional[datetime] = None
    repeat_submission: bool = False


class CohortDrillResponse(BaseModel):
    metric: str
    label: str
    total: int
    leads: List[CohortDrillLead]


COHORT_DRILL_LABELS: Dict[str, str] = {
    "total": "Total Leads",
    "worked": "Worked / Contacted",
    "interested": "Interested / Engaged",
    "stips": "Stips Uploaded",
    "partner_sent": "Sent to Partner Store",
    "appt_set": "Appointment Set",
    "showed_up": "Showed Up (Arrived)",
    "no_show": "No Show",
    "converted": "Converted / Sold",
    "untouched": "Untouched Leads",
    "lost": "Lost",
    "active": "Active",
}


class CohortFunnelStep(BaseModel):
    key: str
    label: str
    count: int
    pct_of_total: float
    pct_of_prev: Optional[float] = None


class CohortSummary(BaseModel):
    total_leads: int
    worked_leads: int
    worked_pct: float
    untouched_leads: int
    untouched_pct: float
    interested_leads: int
    interested_pct: float
    interested_of_worked_pct: float
    stips_leads: int
    stips_pct: float
    stips_of_interested_pct: float
    partner_sent_leads: int
    partner_sent_pct: float
    appointment_set_leads: int
    appointment_set_pct: float
    showed_up_leads: int
    showed_up_pct: float
    show_rate_pct: float
    no_show_leads: int
    no_show_pct: float
    converted_leads: int
    converted_pct: float
    close_rate_of_showed_pct: float
    lost_leads: int
    lost_pct: float
    active_leads: int
    active_pct: float
    median_speed_to_lead_minutes: Optional[float] = None
    avg_days_to_appointment: Optional[float] = None


class CampaignStoreSoldRow(BaseModel):
    partner_store_name: str
    count: int


def _lead_meta_platform(lead: Any) -> Optional[str]:
    """Facebook or Instagram, from the lead Meta sent. Not Reels vs Feed."""
    data = getattr(lead, "meta_data", None) or {}
    if not isinstance(data, dict):
        return None
    raw = str(data.get("meta_platform") or "").strip().lower()
    return {
        "fb": "Facebook",
        "facebook": "Facebook",
        "ig": "Instagram",
        "instagram": "Instagram",
        "an": "Audience Network",
        "audience_network": "Audience Network",
    }.get(raw)


class CampaignCustomerRow(BaseModel):
    lead_id: str
    customer_name: str
    stage_name: str
    converted: bool = False
    appt_set: bool = False
    showed_up: bool = False
    partner_store_name: Optional[str] = None
    meta_platform: Optional[str] = None


class CampaignChangeLeadSummary(BaseModel):
    lead_id: str
    customer_name: str
    stage_name: str
    stage_color: Optional[str] = None
    partner_store_name: Optional[str] = None
    worked: bool = False
    interested: bool = False
    stips: bool = False
    partner_sent: bool = False
    appt_set: bool = False
    showed_up: bool = False
    no_show: bool = False
    converted: bool = False
    lost: bool = False


class CampaignChangeMatrixRow(BaseModel):
    change_log_id: str
    category: str
    scope: str = "external"
    summary: str
    previous_value: Optional[str] = None
    new_value: Optional[str] = None
    reason: Optional[str] = None
    effective_at: datetime
    removed_at: Optional[datetime] = None
    removal_reason: Optional[str] = None
    video_url: Optional[str] = None
    created_by_name: Optional[str] = None
    lead_ids: List[str] = []
    leads: int = 0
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
    daily_budget: Optional[float] = None
    spend: float = 0.0
    spend_estimated: bool = False
    cpl: Optional[float] = None


class CampaignPublicationChangeItem(BaseModel):
    change_log_id: str
    category: str
    summary: str
    previous_value: Optional[str] = None
    new_value: Optional[str] = None
    reason: Optional[str] = None
    video_url: Optional[str] = None
    effective_at: datetime
    created_by_name: Optional[str] = None


class CampaignPublicationMatrixRow(BaseModel):
    publication_id: str
    publication_number: int
    title: Optional[str] = None
    notes: Optional[str] = None
    published_at: datetime
    effective_end_at: Optional[datetime] = None
    changes: List[CampaignPublicationChangeItem] = []
    # Creative that was live for this publication window (carried forward across pubs)
    creative_video_url: Optional[str] = None
    creative_thumbnail_url: Optional[str] = None
    creative_ad_name: Optional[str] = None
    leads: int = 0
    meta_leads: int = 0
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
    customers: List[CampaignCustomerRow] = []


class CampaignOptionBrief(BaseModel):
    name: str
    is_active: bool = True


class CampaignVideoDailyPoint(BaseModel):
    date: str
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0
    plays_3s: int = 0
    plays_p25: int = 0
    plays_p50: int = 0
    plays_p75: int = 0
    plays_p100: int = 0


class CampaignVideoAssetRow(BaseModel):
    video_id: str
    video_name: str
    thumbnail_url: Optional[str] = None
    video_url: Optional[str] = None
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0
    plays_3s: int = 0
    plays_p25: int = 0
    plays_p50: int = 0
    plays_p75: int = 0
    plays_p100: int = 0
    daily: List[CampaignVideoDailyPoint] = []


class CampaignPlacementDailyPoint(BaseModel):
    date: str
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0


class CampaignPlacementRow(BaseModel):
    key: str
    label: str
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0
    daily: List[CampaignPlacementDailyPoint] = []


class CampaignDailyPoint(BaseModel):
    date: str
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0


class CampaignAudienceName(BaseModel):
    id: Optional[str] = None
    name: str


class CampaignAudienceRow(BaseModel):
    meta_adset_id: str
    adset_name: str
    summary: Optional[str] = None
    age_min: Optional[int] = None
    age_max: Optional[int] = None
    genders: List[str] = []
    locations: List[str] = []
    languages: List[str] = []
    lookalikes: List[CampaignAudienceName] = []
    specific_audiences: List[CampaignAudienceName] = []
    excluded_audiences: List[CampaignAudienceName] = []
    interests: List[str] = []
    advantage_audience: bool = False
    audience_size_lower: Optional[int] = None
    audience_size_upper: Optional[int] = None


class CampaignAdRankingRow(BaseModel):
    ad_name: str
    quality_ranking: Optional[str] = None
    engagement_rate_ranking: Optional[str] = None
    conversion_rate_ranking: Optional[str] = None
    thru_plays: int = 0
    avg_watch_seconds: Optional[float] = None


class CampaignMatrixRow(BaseModel):
    campaign_mapping_id: Optional[str] = None
    campaign_name: str
    is_active: bool = True
    meta_status: Optional[str] = None
    started_at: Optional[datetime] = None
    brand_category: str = "General"
    targeting_message: Optional[str] = None
    currency: str = "USD"
    budget_type: Optional[str] = None
    daily_budget: Optional[float] = None
    total_spend: float = 0.0
    spend_estimated: bool = False
    cpl: Optional[float] = None
    cost_per_appt: Optional[float] = None
    cost_per_sale: Optional[float] = None
    meta_leads: int = 0
    meta_cpl: Optional[float] = None
    impressions: int = 0
    clicks: int = 0
    reach: int = 0
    leads: int
    share_pct: float
    worked: int
    worked_pct: float
    interested: int
    interested_pct: float
    stips: int
    stips_pct: float
    partner_sent: int
    partner_sent_pct: float
    appt_set: int
    appt_set_pct: float
    showed_up: int
    show_rate_pct: float
    no_show: int
    no_show_pct: float
    converted: int
    converted_pct: float
    lost: int
    lost_pct: float
    stores_sold: List[CampaignStoreSoldRow] = []
    customers: List[CampaignCustomerRow] = []
    publications: List[CampaignPublicationMatrixRow] = []
    videos: List[CampaignVideoAssetRow] = []
    placements: List[CampaignPlacementRow] = []
    daily_series: List[CampaignDailyPoint] = []
    audiences: List[CampaignAudienceRow] = []
    ad_rankings: List[CampaignAdRankingRow] = []
    change_history: List[CampaignChangeMatrixRow] = []
    change_leads_map: Dict[str, CampaignChangeLeadSummary] = {}


class StageMatrixRow(BaseModel):
    stage_id: str
    stage_name: str
    display_name: str
    color: Optional[str] = None
    is_terminal: bool
    count: int
    pct_of_total: float


class AppointmentStatusMatrixRow(BaseModel):
    status: str
    label: str
    count: int
    pct_of_appointments: float


class AppointmentsSummary(BaseModel):
    total_appointments: int
    active_outcome_denominator: int
    showed_up: int
    show_rate_pct: float
    no_show: int
    no_show_rate_pct: float
    cancelled: int
    cancel_rate_pct: float
    rescheduled: int
    # Same definition as CohortSummary.converted_leads: cohort leads marked converted.
    sold_leads: int
    by_status: List[AppointmentStatusMatrixRow]


class PartnerStoreMatrixRow(BaseModel):
    partner_store_id: Optional[str] = None
    partner_store_name: str
    leads_sent: int
    share_pct: float
    appt_set: int
    appt_set_pct: float
    showed_up: int
    show_rate_pct: float
    no_show: int
    no_show_pct: float
    cancelled: int
    sold: int
    close_rate_of_showed_pct: float
    sold_of_sent_pct: float


class BdcAgentProductivityRow(BaseModel):
    user_id: str
    user_name: str
    email: Optional[str] = None
    role: Optional[str] = None
    leads_worked: int
    calls_made: int
    connected_calls: int
    connect_rate_pct: float
    avg_call_duration_seconds: float
    notes_added: int
    touches_total: int
    avg_touches_per_lead: float
    median_speed_to_lead_minutes: Optional[float] = None
    stips_leads: int
    appts_scheduled: int
    appt_set_rate_pct: float
    appts_arrived: int
    show_rate_pct: float
    appts_no_show: int
    no_show_rate_pct: float
    appts_cancelled: int
    sold_leads: int
    sold_rate_pct: float


class LeadCohortAnalysisResponse(BaseModel):
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    dealership_id: Optional[str] = None
    bdc_mode: str = "activity"
    include_returning: bool = False
    current_stage_only: bool = False
    available_campaigns: List[str] = []
    available_campaign_options: List[CampaignOptionBrief] = []
    available_brands: List[str] = []
    summary: CohortSummary
    funnel: List[CohortFunnelStep]
    campaigns: List[CampaignMatrixRow]
    stages: List[StageMatrixRow]
    appointments: AppointmentsSummary
    partner_stores: List[PartnerStoreMatrixRow]
    bdc_agents: List[BdcAgentProductivityRow]
    bdc_totals: BdcAgentProductivityRow


_BRAND_KEYWORDS: List[tuple[str, tuple[str, ...]]] = [
    ("Toyota", ("toyota", "tacoma", "camry", "corolla", "rav4", "tundra", "highlander")),
    ("Ford", ("ford", "f-150", "f150", "explorer", "mustang", "bronco", "escape", "krause")),
    ("Honda", ("honda", "civic", "accord", "cr-v", "crv", "pilot", "odyssey")),
    ("Chevrolet", ("chevy", "chevrolet", "silverado", "tahoe", "equinox", "malibu")),
    ("GMC", ("gmc", "sierra", "yukon", "acadia")),
    ("Kia", ("kia", "telluride", "sportage", "sorento", "forte")),
    ("Hyundai", ("hyundai", "elantra", "sonata", "tucson", "santa fe")),
    ("Nissan", ("nissan", "altima", "rogue", "sentra", "frontier")),
    ("Carvamanos", ("carvamanos", "carvamonos", "carbominos")),
]


def _infer_brand_category(campaign_name: str) -> str:
    lower = (campaign_name or "").lower()
    for brand, keywords in _BRAND_KEYWORDS:
        if any(k in lower for k in keywords):
            return brand
    return "General"


def _resolve_campaign_name(
    lead: Lead,
    version_names: Dict[UUID, str],
    mapping_names: Dict[UUID, str],
) -> str:
    # Always prefer the campaign's current display_name so renames reflect immediately
    # in Leads Analysis and don't split one campaign into multiple rows.
    if lead.campaign_mapping_id and lead.campaign_mapping_id in mapping_names:
        name = mapping_names[lead.campaign_mapping_id].strip()
        if name:
            return name
    if lead.campaign_version_id and lead.campaign_version_id in version_names:
        name = version_names[lead.campaign_version_id].strip()
        if name:
            return name
    raw = (lead.source_campaign_raw or "").strip()
    if raw:
        return raw
    meta = lead.meta_data or {}
    for key in ("campaign_display", "campaign_name", "campaign"):
        val = str(meta.get(key) or "").strip()
        if val:
            return val
    src = _status_str(lead.source) if lead.source else ""
    return SOURCE_LABELS.get(src, src.replace("_", " ").title() if src else "Unattributed")


PRODUCTIVITY_ROLES = (
    UserRole.BDC,
    UserRole.SALESPERSON,
    UserRole.DEALERSHIP_ADMIN,
    UserRole.DEALERSHIP_OWNER,
    UserRole.SUPER_ADMIN,
)

ROLE_LABELS: Dict[UserRole, str] = {
    UserRole.BDC: "BDC",
    UserRole.SALESPERSON: "Salesperson",
    UserRole.DEALERSHIP_ADMIN: "Manager",
    UserRole.DEALERSHIP_OWNER: "Owner",
    UserRole.SUPER_ADMIN: "Super Admin",
}


async def _get_bdc_users(
    db: AsyncSession,
    dealership_id: Optional[UUID],
    selected_user_ids: Optional[List[UUID]] = None,
) -> List[User]:
    users_by_id: Dict[UUID, User] = {}

    if dealership_id:
        direct_res = await db.execute(
            select(User).where(
                User.role.in_(PRODUCTIVITY_ROLES),
                User.is_active == True,
                User.dealership_id == dealership_id,
            )
        )
        for u in direct_res.scalars().all():
            users_by_id[u.id] = u

        access_res = await db.execute(
            select(User)
            .join(UserDealershipAccess, UserDealershipAccess.user_id == User.id)
            .where(
                UserDealershipAccess.dealership_id == dealership_id,
                User.role.in_(PRODUCTIVITY_ROLES),
                User.is_active == True,
            )
        )
        for u in access_res.scalars().all():
            users_by_id[u.id] = u
    else:
        all_res = await db.execute(
            select(User).where(User.role.in_(PRODUCTIVITY_ROLES), User.is_active == True)
        )
        for u in all_res.scalars().all():
            users_by_id[u.id] = u

    selected_ids = list(dict.fromkeys(aid for aid in (selected_user_ids or []) if aid))
    if selected_ids:
        selected: List[User] = []
        missing: List[UUID] = []
        for aid in selected_ids:
            user = users_by_id.get(aid)
            if user:
                selected.append(user)
            else:
                missing.append(aid)
        if missing:
            missing_res = await db.execute(select(User).where(User.id.in_(missing)))
            missing_by_id = {u.id: u for u in missing_res.scalars().all()}
            for aid in missing:
                if aid in missing_by_id:
                    selected.append(missing_by_id[aid])
        return sorted(
            selected,
            key=lambda u: f"{u.first_name or ''} {u.last_name or ''}".strip().lower(),
        )

    return sorted(
        users_by_id.values(),
        key=lambda u: f"{u.first_name or ''} {u.last_name or ''}".strip().lower(),
    )


def _in_window(moment: Optional[datetime], start: Optional[datetime], end: Optional[datetime]) -> bool:
    if moment is None:
        return False
    if start is not None and moment < start:
        return False
    if end is not None and moment > end:
        return False
    return True


async def _cohort_drill_response(
    db: AsyncSession,
    metric: str,
    leads: List[Lead],
    stages_by_id: Dict[UUID, LeadStage],
    date_from: Optional[datetime],
    date_to: Optional[datetime],
) -> CohortDrillResponse:
    from app.models.customer import Customer

    customer_ids = [lead.customer_id for lead in leads if lead.customer_id]
    customers: Dict[UUID, Customer] = {}
    if customer_ids:
        result = await db.execute(select(Customer).where(Customer.id.in_(customer_ids)))
        customers = {customer.id: customer for customer in result.scalars().all()}

    rows: List[CohortDrillLead] = []
    for lead in leads:
        customer = customers.get(lead.customer_id) if lead.customer_id else None
        name = " ".join(
            part for part in (
                (customer.first_name if customer else None) or "",
                (customer.last_name if customer else None) or "",
            ) if part
        ).strip() or "Unknown"
        stage = stages_by_id.get(lead.stage_id) if lead.stage_id else None
        created_in = _in_window(lead.created_at, date_from, date_to)
        inbound_in = _in_window(lead.last_inbound_at, date_from, date_to)
        rows.append(
            CohortDrillLead(
                id=str(lead.id),
                name=name,
                phone=customer.phone if customer else None,
                email=customer.email if customer else None,
                outcome=lead.outcome,
                stage=stage.display_name if stage else None,
                source=_status_str(lead.source) if lead.source else None,
                created_at=lead.created_at,
                last_inbound_at=lead.last_inbound_at,
                repeat_submission=inbound_in and not created_in,
            )
        )
    rows.sort(
        key=lambda row: (row.last_inbound_at or row.created_at or datetime.min.replace(tzinfo=None)).timestamp()
        if (row.last_inbound_at or row.created_at) is not None
        else 0,
        reverse=True,
    )
    return CohortDrillResponse(
        metric=metric,
        label=COHORT_DRILL_LABELS.get(metric, metric),
        total=len(rows),
        leads=rows,
    )


async def build_lead_cohort_analysis(
    db: AsyncSession,
    *,
    dealership_id: Optional[UUID],
    date_from: Optional[datetime],
    date_to: Optional[datetime],
    assigned_to: Optional[List[UUID]] = None,
    bdc_agent_id: Optional[List[UUID]] = None,
    source: Optional[List[str]] = None,
    stage_id: Optional[List[UUID]] = None,
    partner_store_id: Optional[List[UUID]] = None,
    campaign: Optional[List[str]] = None,
    has_stip: Optional[str] = None,
    include_returning: bool = False,
    current_stage_only: bool = False,
    bdc_mode: str = "activity",
    drill_metric: Optional[str] = None,
    analytics_timezone: Optional[str] = None,
) -> Any:
    """Build the full lead cohort + BDC productivity report."""
    mode = "cohort" if bdc_mode == "cohort" else "activity"
    from app.utils.timezone import DEFAULT_DEALERSHIP_TIMEZONE, local_today, resolve_dealership_timezone
    tz_name = resolve_dealership_timezone(analytics_timezone) if analytics_timezone else DEFAULT_DEALERSHIP_TIMEZONE
    if analytics_timezone is None and dealership_id is not None:
        try:
            from app.models.dealership import Dealership
            tz_row = (
                await db.execute(select(Dealership.timezone).where(Dealership.id == dealership_id))
            ).scalar_one_or_none()
            tz_name = resolve_dealership_timezone(tz_row)
        except Exception:
            pass

    # 1. Build base lead query for the cohort
    lead_conds = []
    if dealership_id:
        lead_conds.append(Lead.dealership_id == dealership_id)
    assigned_ids = list(dict.fromkeys(aid for aid in (assigned_to or []) if aid))
    source_values: List[LeadSource] = []
    for raw_source in source or []:
        try:
            source_values.append(LeadSource(raw_source))
        except ValueError:
            continue
    if source_values:
        lead_conds.append(Lead.source.in_(list(dict.fromkeys(source_values))))
    stage_ids = list(dict.fromkeys(sid for sid in (stage_id or []) if sid))
    if stage_ids:
        lead_conds.append(Lead.stage_id.in_(stage_ids))
    partner_store_ids = list(dict.fromkeys(pid for pid in (partner_store_id or []) if pid))
    if partner_store_ids:
        lead_conds.append(
            or_(
                Lead.partner_store_id.in_(partner_store_ids),
                Lead.sold_partner_store_id.in_(partner_store_ids),
            )
        )

    if date_from is not None or date_to is not None:
        created_conds = []
        inbound_conds = []
        if date_from is not None:
            created_conds.append(Lead.created_at >= date_from)
            inbound_conds.append(Lead.last_inbound_at >= date_from)
        if date_to is not None:
            created_conds.append(Lead.created_at <= date_to)
            inbound_conds.append(Lead.last_inbound_at <= date_to)
        created_expr = and_(*created_conds)
        if include_returning:
            lead_conds.append(or_(created_expr, and_(Lead.last_inbound_at.isnot(None), *inbound_conds)))
        else:
            lead_conds.append(created_expr)

    leads_stmt = select(Lead)
    if lead_conds:
        leads_stmt = leads_stmt.where(and_(*lead_conds))
    all_period_leads: List[Lead] = list((await db.execute(leads_stmt)).scalars().all())

    # Resolve campaign names and track which campaign mappings are active
    # Also inspect lead_campaigns so returning/repeat leads that re-entered via a
    # newer active campaign (when Lead.campaign_mapping_id is NULL or older) are
    # attributed to their active campaign in the matrix.
    effective_mapping_id_by_lead: Dict[UUID, Optional[UUID]] = {
        l.id: l.campaign_mapping_id for l in all_period_leads
    }
    if all_period_leads:
        lc_stmt = (
            select(LeadCampaign.lead_id, LeadCampaign.campaign_mapping_id, LeadCampaign.added_at)
            .where(
                LeadCampaign.lead_id.in_([l.id for l in all_period_leads]),
                LeadCampaign.campaign_mapping_id.isnot(None),
            )
            .order_by(LeadCampaign.added_at.desc())
        )
        lc_rows = (await db.execute(lc_stmt)).all()
        in_period_lc: Dict[UUID, UUID] = {}
        latest_lc: Dict[UUID, UUID] = {}
        for lid, mid, added_at in lc_rows:
            if lid not in latest_lc:
                latest_lc[lid] = mid
            in_range = True
            if date_from is not None and added_at is not None and added_at < date_from:
                in_range = False
            if date_to is not None and added_at is not None and added_at > date_to:
                in_range = False
            if in_range and lid not in in_period_lc:
                in_period_lc[lid] = mid
        for l in all_period_leads:
            if l.id in in_period_lc:
                effective_mapping_id_by_lead[l.id] = in_period_lc[l.id]
            elif effective_mapping_id_by_lead[l.id] is None and l.id in latest_lc:
                effective_mapping_id_by_lead[l.id] = latest_lc[l.id]

    version_ids = {l.campaign_version_id for l in all_period_leads if l.campaign_version_id}
    mapping_ids = {
        mid for mid in effective_mapping_id_by_lead.values() if mid is not None
    } | {l.campaign_mapping_id for l in all_period_leads if l.campaign_mapping_id}
    version_names: Dict[UUID, str] = {}
    mapping_names: Dict[UUID, str] = {}
    mapping_messages: Dict[UUID, Optional[str]] = {}
    campaign_messages: Dict[str, Optional[str]] = {}
    active_mapping_ids: Set[UUID] = set()

    if version_ids:
        v_res = await db.execute(
            select(CampaignMappingVersion.id, CampaignMappingVersion.display_name).where(
                CampaignMappingVersion.id.in_(version_ids)
            )
        )
        version_names = {row[0]: row[1] for row in v_res.all()}
    # Load all campaign mappings (active AND paused/inactive) for this scope so
    # paused campaigns can still be selected in the filter and shown in the matrix.
    all_mappings_q = select(
        CampaignMapping.id,
        CampaignMapping.display_name,
        CampaignMapping.is_active,
        CampaignMapping.meta_status,
        CampaignMapping.targeting_message,
        CampaignMapping.started_at,
        CampaignMapping.ended_at,
        CampaignMapping.budget_type,
        CampaignMapping.budget_amount,
        CampaignMapping.currency,
    )
    if dealership_id:
        all_mappings_q = all_mappings_q.where(
            or_(
                CampaignMapping.dealership_id == dealership_id,
                CampaignMapping.dealership_id.is_(None),
                CampaignMapping.id.in_(mapping_ids) if mapping_ids else False,
            )
        )
    m_res = await db.execute(all_mappings_q)
    campaign_is_active_by_name: Dict[str, bool] = {}
    campaign_meta_status_by_name: Dict[str, str] = {}
    campaign_started_at_by_name: Dict[str, datetime] = {}
    mapping_budget_meta: Dict[UUID, Dict[str, Any]] = {}
    for mid, dname, is_act, meta_status, tmsg, started_at_val, ended_at_val, b_type, b_amt, curr in m_res.all():
        clean_name = (dname or "").strip()
        if not clean_name:
            continue
        meta_status_clean = (meta_status or "").strip()
        # A linked Meta campaign follows effective_status. Manual campaigns
        # keep the local Active switch.
        effective_active = (
            meta_status_clean.upper() == "ACTIVE" if meta_status_clean else bool(is_act)
        )
        mapping_names[mid] = clean_name
        mapping_messages[mid] = tmsg
        mapping_budget_meta[mid] = {
            "started_at": started_at_val,
            "ended_at": ended_at_val,
            "is_active": effective_active,
            "budget_type": b_type,
            "budget_amount": float(b_amt) if b_amt is not None else None,
            "currency": curr or "USD",
        }
        if started_at_val and clean_name not in campaign_started_at_by_name:
            campaign_started_at_by_name[clean_name] = started_at_val
        if meta_status_clean:
            campaign_meta_status_by_name[clean_name] = meta_status_clean
        if effective_active:
            active_mapping_ids.add(mid)
            campaign_is_active_by_name[clean_name] = True
        else:
            campaign_is_active_by_name.setdefault(clean_name, False)
        if tmsg and clean_name not in campaign_messages:
            campaign_messages[clean_name] = tmsg

    lead_campaign_map: Dict[UUID, str] = {}
    for l in all_period_leads:
        eff_mid = effective_mapping_id_by_lead.get(l.id)
        if eff_mid and eff_mid in mapping_names and mapping_names[eff_mid].strip():
            lead_campaign_map[l.id] = mapping_names[eff_mid].strip()
        else:
            lead_campaign_map[l.id] = _resolve_campaign_name(l, version_names, mapping_names)

    # Include ALL campaigns (active + paused + past/historical unmapped campaigns)
    # in the filter dropdown and matrix. Active campaigns appear first with green dot;
    # paused/past campaigns appear below in grey marked "Inactive".
    for l in all_period_leads:
        cname = (lead_campaign_map.get(l.id) or "").strip()
        if not cname or cname.lower() == "unattributed":
            continue
        eff_mid = effective_mapping_id_by_lead.get(l.id)
        if eff_mid and eff_mid in active_mapping_ids:
            campaign_is_active_by_name[cname] = True
        else:
            campaign_is_active_by_name.setdefault(cname, False)

    available_campaign_options = sorted(
        [
            CampaignOptionBrief(name=name, is_active=is_act)
            for name, is_act in campaign_is_active_by_name.items()
        ],
        key=lambda o: (0 if o.is_active else 1, o.name.lower()),
    )
    available_campaigns = [o.name for o in available_campaign_options]

    # Filter by any of the selected campaigns (supports both active and paused campaigns)
    leads = all_period_leads
    campaign_targets = {
        name.strip().lower()
        for name in (campaign or [])
        if name and name.strip()
    }
    if campaign_targets:
        leads = [
            l
            for l in leads
            if lead_campaign_map[l.id].lower() in campaign_targets
        ]

    bdc_agent_ids = list(dict.fromkeys(aid for aid in (bdc_agent_id or []) if aid))
    actor_filter_ids = list(dict.fromkeys([*assigned_ids, *bdc_agent_ids]))
    actor_filter_set = set(actor_filter_ids)

    # Stip document detection for cohort leads
    lead_ids_pre = [l.id for l in leads]
    customer_ids_pre = {
        cid
        for l in leads
        for cid in (l.customer_id, l.secondary_customer_id)
        if cid is not None
    }
    leads_with_stip_doc: Set[UUID] = set()
    customers_with_stip_doc: Set[UUID] = set()
    if lead_ids_pre:
        lsd_conds = [LeadStipDocument.lead_id.in_(lead_ids_pre)]
        if actor_filter_ids:
            lsd_conds.append(LeadStipDocument.uploaded_by.in_(actor_filter_ids))
        lsd_res = await db.execute(
            select(LeadStipDocument.lead_id)
            .where(and_(*lsd_conds))
            .distinct()
        )
        leads_with_stip_doc = {row[0] for row in lsd_res.all()}
    if customer_ids_pre:
        csd_conds = [CustomerStipDocument.customer_id.in_(customer_ids_pre)]
        if actor_filter_ids:
            csd_conds.append(CustomerStipDocument.uploaded_by.in_(actor_filter_ids))
        csd_res = await db.execute(
            select(CustomerStipDocument.customer_id)
            .where(and_(*csd_conds))
            .distinct()
        )
        customers_with_stip_doc = {row[0] for row in csd_res.all()}

    def _lead_has_stip(l: Lead) -> bool:
        return bool(
            l.id in leads_with_stip_doc
            or l.customer_id in customers_with_stip_doc
            or (l.secondary_customer_id and l.secondary_customer_id in customers_with_stip_doc)
        )

    if has_stip == "yes":
        leads = [l for l in leads if _lead_has_stip(l)]
    elif has_stip == "no":
        leads = [l for l in leads if not _lead_has_stip(l)]

    # If filtering by Salesperson / Manager, include leads assigned to OR worked by any selected user
    if assigned_ids and leads:
        candidate_ids = [l.id for l in leads]
        assigned_id_set = set(assigned_ids)
        sp_acted_ids: Set[UUID] = set()
        sp_act_res = await db.execute(
            select(Activity.lead_id)
            .where(
                Activity.lead_id.in_(candidate_ids),
                Activity.user_id.in_(assigned_ids),
                Activity.type.in_(WORK_ACTIVITY_TYPES),
            )
            .distinct()
        )
        sp_acted_ids.update(row[0] for row in sp_act_res.all() if row[0])
        sp_call_res = await db.execute(
            select(CallLog.lead_id)
            .where(CallLog.lead_id.in_(candidate_ids), CallLog.user_id.in_(assigned_ids))
            .distinct()
        )
        sp_acted_ids.update(row[0] for row in sp_call_res.all() if row[0])
        sp_appt_res = await db.execute(
            select(Appointment.lead_id)
            .where(
                Appointment.lead_id.in_(candidate_ids),
                or_(
                    Appointment.scheduled_by.in_(assigned_ids),
                    Appointment.assigned_to.in_(assigned_ids),
                ),
            )
            .distinct()
        )
        sp_acted_ids.update(row[0] for row in sp_appt_res.all() if row[0])
        sp_fu_res = await db.execute(
            select(FollowUp.lead_id)
            .where(FollowUp.lead_id.in_(candidate_ids), FollowUp.assigned_to.in_(assigned_ids))
            .distinct()
        )
        sp_acted_ids.update(row[0] for row in sp_fu_res.all() if row[0])
        leads = [
            l for l in leads
            if l.assigned_to in assigned_id_set
            or l.secondary_salesperson_id in assigned_id_set
            or l.id in sp_acted_ids
        ]

    # If filtering by BDC agents, include leads assigned to OR worked by any selected agent
    if bdc_agent_ids and leads:
        candidate_ids = [l.id for l in leads]
        bdc_agent_id_set = set(bdc_agent_ids)
        acted_ids: Set[UUID] = set()
        act_res = await db.execute(
            select(Activity.lead_id)
            .where(
                Activity.lead_id.in_(candidate_ids),
                Activity.user_id.in_(bdc_agent_ids),
                Activity.type.in_(WORK_ACTIVITY_TYPES),
            )
            .distinct()
        )
        acted_ids.update(row[0] for row in act_res.all() if row[0])
        call_res = await db.execute(
            select(CallLog.lead_id)
            .where(CallLog.lead_id.in_(candidate_ids), CallLog.user_id.in_(bdc_agent_ids))
            .distinct()
        )
        acted_ids.update(row[0] for row in call_res.all() if row[0])
        appt_res = await db.execute(
            select(Appointment.lead_id)
            .where(Appointment.lead_id.in_(candidate_ids), Appointment.scheduled_by.in_(bdc_agent_ids))
            .distinct()
        )
        acted_ids.update(row[0] for row in appt_res.all() if row[0])
        leads = [
            l for l in leads
            if l.bdc_assigned_to_id in bdc_agent_id_set or l.id in acted_ids
        ]

    lead_ids = [l.id for l in leads]
    lead_by_id: Dict[UUID, Lead] = {l.id: l for l in leads}
    total_leads = len(leads)

    # 2. Load stages, partner stores, appointments, calls, and work activities for cohort leads
    stage_ids = {l.stage_id for l in leads if l.stage_id}
    stages_by_id: Dict[UUID, LeadStage] = {}
    if stage_ids:
        st_res = await db.execute(select(LeadStage).where(LeadStage.id.in_(stage_ids)))
        stages_by_id = {s.id: s for s in st_res.scalars().all()}

    partner_stores_res = await db.execute(select(PartnerStore).order_by(PartnerStore.name))
    partner_stores_by_id: Dict[UUID, PartnerStore] = {
        ps.id: ps for ps in partner_stores_res.scalars().all()
    }

    cohort_appointments: List[Appointment] = []
    worked_lead_ids: Set[UUID] = set()
    first_touch_at_by_lead: Dict[UUID, datetime] = {}

    last_converted_actor_by_lead: Dict[UUID, Optional[UUID]] = {}
    last_lost_actor_by_lead: Dict[UUID, Optional[UUID]] = {}
    interested_by_actor_leads: Set[UUID] = set()
    partner_sent_by_actor_leads: Set[UUID] = set()

    if lead_ids:
        appt_conds = [Appointment.lead_id.in_(lead_ids)]
        # When filtered to specific Salesperson/Manager or BDC user(s), count only appointments they themselves scheduled
        if actor_filter_ids:
            appt_conds.append(Appointment.scheduled_by.in_(actor_filter_ids))
        appt_res = await db.execute(
            select(Appointment).where(and_(*appt_conds))
        )
        cohort_appointments = list(appt_res.scalars().all())

        # Any work activity or call counts a lead as "worked" (scoped to selected user(s) when filtered)
        act_min_conds = [
            Activity.lead_id.in_(lead_ids),
            Activity.type.in_(WORK_ACTIVITY_TYPES),
        ]
        if actor_filter_ids:
            act_min_conds.append(Activity.user_id.in_(actor_filter_ids))
        act_min_res = await db.execute(
            select(Activity.lead_id, func.min(Activity.created_at))
            .where(and_(*act_min_conds))
            .group_by(Activity.lead_id)
        )
        for lid, ts in act_min_res.all():
            if lid:
                worked_lead_ids.add(lid)
                if ts:
                    first_touch_at_by_lead[lid] = ts

        call_min_conds = [CallLog.lead_id.in_(lead_ids)]
        if actor_filter_ids:
            call_min_conds.append(CallLog.user_id.in_(actor_filter_ids))
        call_min_res = await db.execute(
            select(CallLog.lead_id, func.min(CallLog.started_at))
            .where(and_(*call_min_conds))
            .group_by(CallLog.lead_id)
        )
        for lid, ts in call_min_res.all():
            if lid:
                worked_lead_ids.add(lid)
                if ts and (lid not in first_touch_at_by_lead or ts < first_touch_at_by_lead[lid]):
                    first_touch_at_by_lead[lid] = ts

        # Load status-change & partner-store update activities for strict per-user attribution
        if actor_filter_ids:
            attr_res = await db.execute(
                select(Activity.lead_id, Activity.user_id, Activity.type, Activity.description, Activity.meta_data)
                .where(
                    Activity.lead_id.in_(lead_ids),
                    Activity.type.in_((ActivityType.STATUS_CHANGED, ActivityType.LEAD_UPDATED)),
                )
                .order_by(Activity.created_at.asc())
            )
            for lid, uid, atype, desc, meta in attr_res.all():
                if not lid:
                    continue
                m = meta if isinstance(meta, dict) else {}
                if atype == ActivityType.STATUS_CHANGED:
                    new_st = _normalize_status_key(m.get("new_status"))
                    outcome_val = _normalize_status_key(m.get("outcome"))
                    if new_st == "converted" or outcome_val == "sold":
                        last_converted_actor_by_lead[lid] = uid
                    if new_st in LOST_STAGE_NAMES:
                        last_lost_actor_by_lead[lid] = uid
                    if uid in actor_filter_set and (new_st in INTERESTED_STAGE_NAMES or outcome_val == "sold"):
                        interested_by_actor_leads.add(lid)
                elif atype == ActivityType.LEAD_UPDATED:
                    if uid in actor_filter_set:
                        has_partner_meta = bool(
                            m.get("partner_store_id")
                            or m.get("sent_to_partner_store_id")
                            or m.get("sold_to_partner_store_id")
                        )
                        if has_partner_meta or (desc and "partner" in desc.lower()):
                            partner_sent_by_actor_leads.add(lid)

    if not actor_filter_ids:
        for l in leads:
            if l.first_contacted_at:
                worked_lead_ids.add(l.id)
                if l.id not in first_touch_at_by_lead or l.first_contacted_at < first_touch_at_by_lead[l.id]:
                    first_touch_at_by_lead[l.id] = l.first_contacted_at

    # Group cohort appointments by lead_id
    appts_by_lead: Dict[UUID, List[Appointment]] = defaultdict(list)
    for a in cohort_appointments:
        if a.lead_id:
            appts_by_lead[a.lead_id].append(a)
            worked_lead_ids.add(a.lead_id)
            if actor_filter_set and a.partner_store_id:
                partner_sent_by_actor_leads.add(a.lead_id)

    # Helper classifiers per lead (when filtered to specific user(s), attribute strictly to who performed the change)
    def _is_converted(l: Lead) -> bool:
        st = stages_by_id.get(l.stage_id)
        is_conv_state = (l.outcome or "").lower() == "converted" or (st is not None and st.name.lower() == "converted")
        if not is_conv_state:
            return False
        if not actor_filter_set:
            return True
        if l.id in last_converted_actor_by_lead:
            return last_converted_actor_by_lead[l.id] in actor_filter_set
        return l.assigned_to in actor_filter_set

    def _is_lost(l: Lead) -> bool:
        st = stages_by_id.get(l.stage_id)
        is_lost_state = (l.outcome or "").lower() == "lost" or (st is not None and st.name.lower() in LOST_STAGE_NAMES)
        if not is_lost_state:
            return False
        if not actor_filter_set:
            return True
        if l.id in last_lost_actor_by_lead:
            return last_lost_actor_by_lead[l.id] in actor_filter_set
        return l.assigned_to in actor_filter_set

    def _reached_interested(l: Lead) -> bool:
        """Ever marked interested, unless the report is pinned to the current stage."""
        st = stages_by_id.get(l.stage_id)
        st_name = st.name.lower() if st else ""
        in_stage_now = st_name in INTERESTED_STAGE_NAMES
        if current_stage_only:
            return in_stage_now or _is_converted(l)
        if l.interested_at is not None or in_stage_now:
            return True
        return _is_converted(l)

    def _is_interested(l: Lead) -> bool:
        if not _reached_interested(l):
            return False
        if not actor_filter_set:
            return True
        if _is_converted(l):
            return True
        return l.id in interested_by_actor_leads

    def _has_appt_set(lid: UUID) -> bool:
        return any(a.status in APPT_SET_STATUSES for a in appts_by_lead.get(lid, []))

    def _has_showed_up(lid: UUID) -> bool:
        return any(a.status in APPT_SHOWED_STATUSES for a in appts_by_lead.get(lid, []))

    def _has_no_show_only(lid: UUID) -> bool:
        appts = appts_by_lead.get(lid, [])
        return any(a.status == AppointmentStatus.NO_SHOW for a in appts) and not _has_showed_up(lid)

    # 3. Compute Cohort Summary & Funnel
    worked_count = 0
    interested_count = 0
    stips_count = 0
    partner_sent_count = 0
    appt_set_count = 0
    showed_up_count = 0
    no_show_lead_count = 0
    converted_count = 0
    converted_lead_ids: Set[UUID] = set()
    lost_count = 0
    active_count = 0

    speed_minutes: List[float] = []
    days_to_appt: List[float] = []
    drill_leads: List[Lead] = []

    # Buckets for Campaign, Stage, Partner Store
    campaign_buckets: Dict[str, Dict[str, int]] = defaultdict(lambda: defaultdict(int))
    campaign_first_lead_at: Dict[str, datetime] = {}
    campaign_last_lead_at: Dict[str, datetime] = {}
    campaign_stores_sold: Dict[str, Dict[str, int]] = defaultdict(lambda: defaultdict(int))
    campaign_customers: Dict[str, List[CampaignCustomerRow]] = defaultdict(list)
    stage_counts: Dict[UUID, int] = defaultdict(int)
    store_buckets: Dict[Optional[UUID], Dict[str, int]] = defaultdict(lambda: defaultdict(int))

    # Batch load customer names for campaign drill-down
    cust_ids = {l.customer_id for l in leads if l.customer_id}
    customer_names_by_id: Dict[UUID, str] = {}
    if cust_ids:
        c_res = await db.execute(
            select(Customer.id, Customer.first_name, Customer.last_name).where(Customer.id.in_(cust_ids))
        )
        for cid, fn, ln in c_res.all():
            customer_names_by_id[cid] = f"{fn or ''} {ln or ''}".strip() or "Customer"

    for l in leads:
        eff_mid = effective_mapping_id_by_lead.get(l.id)
        resolved_cname = (lead_campaign_map.get(l.id) or "").strip()
        cb: Optional[Dict[str, int]] = None
        c_name: Optional[str] = None
        if resolved_cname and resolved_cname.lower() != "unattributed":
            c_name = resolved_cname
            cb = campaign_buckets[c_name]
            cb["leads"] += 1
            if l.created_at and (c_name not in campaign_first_lead_at or l.created_at < campaign_first_lead_at[c_name]):
                campaign_first_lead_at[c_name] = l.created_at
            ev_ts = l.last_inbound_at or l.created_at
            if ev_ts and (c_name not in campaign_last_lead_at or ev_ts > campaign_last_lead_at[c_name]):
                campaign_last_lead_at[c_name] = ev_ts
            if eff_mid and c_name not in campaign_messages and mapping_messages.get(eff_mid):
                campaign_messages[c_name] = mapping_messages[eff_mid]

        if l.stage_id:
            stage_counts[l.stage_id] += 1

        is_worked = l.id in worked_lead_ids
        is_int = _is_interested(l)
        has_st = _lead_has_stip(l)
        is_conv = _is_converted(l)
        is_lst = _is_lost(l) and not is_conv
        has_appt = _has_appt_set(l.id)
        has_show = _has_showed_up(l.id)
        has_ns = _has_no_show_only(l.id)
        eff_store_id = l.sold_partner_store_id if is_conv and l.sold_partner_store_id else l.partner_store_id
        if not eff_store_id:
            # Check if any appointment on this lead has a partner store
            for a in appts_by_lead.get(l.id, []):
                if a.partner_store_id:
                    eff_store_id = a.partner_store_id
                    break
        is_sent = (eff_store_id is not None) and (not actor_filter_set or l.id in partner_sent_by_actor_leads)

        is_active_open = bool(l.is_active and not is_conv and not is_lst)
        if drill_metric:
            matched = (
                drill_metric == "total"
                or (drill_metric == "worked" and is_worked)
                or (drill_metric == "interested" and is_int)
                or (drill_metric == "stips" and has_st)
                or (drill_metric == "partner_sent" and is_sent)
                or (drill_metric == "appt_set" and has_appt)
                or (drill_metric == "showed_up" and has_show)
                or (drill_metric == "no_show" and has_ns)
                or (drill_metric == "converted" and is_conv)
                or (drill_metric == "untouched" and not is_worked)
                or (drill_metric == "lost" and is_lst)
                or (drill_metric == "active" and is_active_open)
            )
            if matched:
                drill_leads.append(l)

        if is_active_open:
            active_count += 1
        if is_worked:
            worked_count += 1
            if cb is not None:
                cb["worked"] += 1
            ft = first_touch_at_by_lead.get(l.id)
            if ft and l.created_at and ft >= l.created_at:
                diff_min = (ft - l.created_at).total_seconds() / 60.0
                # Ignore extreme outliers (> 30 days) for clean median
                if 0 <= diff_min <= 43200:
                    speed_minutes.append(diff_min)
        if is_int:
            interested_count += 1
            if cb is not None:
                cb["interested"] += 1
        if has_st:
            stips_count += 1
            if cb is not None:
                cb["stips"] += 1
        if is_sent:
            partner_sent_count += 1
            if cb is not None:
                cb["partner_sent"] += 1
        if has_appt:
            appt_set_count += 1
            if cb is not None:
                cb["appt_set"] += 1
            earliest_appt = min(
                (a.created_at for a in appts_by_lead[l.id] if a.status in APPT_SET_STATUSES and a.created_at),
                default=None,
            )
            if earliest_appt and l.created_at and earliest_appt >= l.created_at:
                days_to_appt.append((earliest_appt - l.created_at).total_seconds() / 86400.0)
        if has_show:
            showed_up_count += 1
            if cb is not None:
                cb["showed_up"] += 1
        if has_ns:
            no_show_lead_count += 1
            if cb is not None:
                cb["no_show"] += 1
        if is_conv:
            converted_count += 1
            converted_lead_ids.add(l.id)
            if cb is not None:
                cb["converted"] += 1
                if c_name is not None:
                    ps = partner_stores_by_id.get(eff_store_id) if eff_store_id else None
                    ps_label = f"{ps.name} ({ps.brand})" if ps and ps.brand else (ps.name if ps else "No partner store")
                    campaign_stores_sold[c_name][ps_label] += 1
        if is_lst:
            lost_count += 1
            if cb is not None:
                cb["lost"] += 1

        if c_name is not None:
            ps_obj = partner_stores_by_id.get(eff_store_id) if eff_store_id else None
            ps_name = ps_obj.name if ps_obj else None
            st_obj = stages_by_id.get(l.stage_id) if l.stage_id else None
            campaign_customers[c_name].append(
                CampaignCustomerRow(
                    lead_id=str(l.id),
                    customer_name=customer_names_by_id.get(l.customer_id, "Customer") if l.customer_id else "Customer",
                    stage_name=st_obj.display_name if st_obj else "Unknown",
                    converted=is_conv,
                    appt_set=has_appt,
                    showed_up=has_show,
                    partner_store_name=ps_name,
                    meta_platform=_lead_meta_platform(l),
                )
            )

        # Partner store matrix bucket (per lead)
        sb = store_buckets[eff_store_id]
        sb["leads_sent"] += 1
        if has_appt:
            sb["appt_set"] += 1
        if has_show:
            sb["showed_up"] += 1
        if has_ns:
            sb["no_show"] += 1
        if any(a.status == AppointmentStatus.CANCELLED for a in appts_by_lead.get(l.id, [])) and not has_appt:
            sb["cancelled"] += 1
        if is_conv:
            sb["sold"] += 1

    if drill_metric:
        return await _cohort_drill_response(
            db, drill_metric, drill_leads, stages_by_id, date_from, date_to
        )

    untouched_count = max(0, total_leads - worked_count)
    median_speed = round(median(speed_minutes), 1) if speed_minutes else None
    avg_days_appt = round(sum(days_to_appt) / len(days_to_appt), 2) if days_to_appt else None

    summary = CohortSummary(
        total_leads=total_leads,
        worked_leads=worked_count,
        worked_pct=_pct(worked_count, total_leads),
        untouched_leads=untouched_count,
        untouched_pct=_pct(untouched_count, total_leads),
        interested_leads=interested_count,
        interested_pct=_pct(interested_count, total_leads),
        interested_of_worked_pct=_pct(interested_count, worked_count),
        stips_leads=stips_count,
        stips_pct=_pct(stips_count, total_leads),
        stips_of_interested_pct=_pct(stips_count, interested_count),
        partner_sent_leads=partner_sent_count,
        partner_sent_pct=_pct(partner_sent_count, total_leads),
        appointment_set_leads=appt_set_count,
        appointment_set_pct=_pct(appt_set_count, total_leads),
        showed_up_leads=showed_up_count,
        showed_up_pct=_pct(showed_up_count, total_leads),
        show_rate_pct=_pct(showed_up_count, appt_set_count),
        no_show_leads=no_show_lead_count,
        no_show_pct=_pct(no_show_lead_count, appt_set_count),
        converted_leads=converted_count,
        converted_pct=_pct(converted_count, total_leads),
        close_rate_of_showed_pct=_pct(converted_count, showed_up_count),
        lost_leads=lost_count,
        lost_pct=_pct(lost_count, total_leads),
        active_leads=active_count,
        active_pct=_pct(active_count, total_leads),
        median_speed_to_lead_minutes=median_speed,
        avg_days_to_appointment=avg_days_appt,
    )

    funnel = [
        CohortFunnelStep(key="total", label="Total Leads", count=total_leads, pct_of_total=100.0 if total_leads else 0.0, pct_of_prev=None),
        CohortFunnelStep(key="worked", label="Worked / Contacted", count=worked_count, pct_of_total=_pct(worked_count, total_leads), pct_of_prev=_pct(worked_count, total_leads)),
        CohortFunnelStep(key="interested", label="Interested / Engaged", count=interested_count, pct_of_total=_pct(interested_count, total_leads), pct_of_prev=_pct(interested_count, worked_count)),
        CohortFunnelStep(key="stips", label="Stips Uploaded", count=stips_count, pct_of_total=_pct(stips_count, total_leads), pct_of_prev=_pct(stips_count, interested_count)),
        CohortFunnelStep(key="partner_sent", label="Sent to Partner Store", count=partner_sent_count, pct_of_total=_pct(partner_sent_count, total_leads), pct_of_prev=_pct(partner_sent_count, worked_count)),
        CohortFunnelStep(key="appt_set", label="Appointment Set", count=appt_set_count, pct_of_total=_pct(appt_set_count, total_leads), pct_of_prev=_pct(appt_set_count, worked_count)),
        CohortFunnelStep(key="showed_up", label="Showed Up (Arrived)", count=showed_up_count, pct_of_total=_pct(showed_up_count, total_leads), pct_of_prev=_pct(showed_up_count, appt_set_count)),
        CohortFunnelStep(key="converted", label="Converted / Sold", count=converted_count, pct_of_total=_pct(converted_count, total_leads), pct_of_prev=_pct(converted_count, showed_up_count)),
    ]

    # 4. Campaign matrix rows (plus per-campaign change history & per-change leads matrix)
    mapping_id_by_campaign_name: Dict[str, UUID] = {}
    for mid in active_mapping_ids:
        dname = (mapping_names.get(mid) or "").strip()
        if dname and dname not in mapping_id_by_campaign_name:
            mapping_id_by_campaign_name[dname] = mid
    for mid, dname in mapping_names.items():
        clean = (dname or "").strip()
        if clean and clean not in mapping_id_by_campaign_name:
            mapping_id_by_campaign_name[clean] = mid

    # Always include every active campaign in the matrix even if it has 0 leads
    # in the selected date range (unless explicitly excluded by campaign filter).
    for mid in active_mapping_ids:
        dname = (mapping_names.get(mid) or "").strip()
        if not dname:
            continue
        if campaign_targets and dname.lower() not in campaign_targets:
            continue
        if dname not in campaign_buckets:
            campaign_buckets[dname] = defaultdict(int)

    matrix_mapping_ids = {
        mapping_id_by_campaign_name[c_name]
        for c_name in campaign_buckets.keys()
        if c_name in mapping_id_by_campaign_name
    }
    publications_by_mapping: Dict[UUID, List[CampaignPublicationMatrixRow]] = defaultdict(list)
    change_history_by_mapping: Dict[UUID, List[CampaignChangeMatrixRow]] = defaultdict(list)
    change_leads_map_by_mapping: Dict[UUID, Dict[str, CampaignChangeLeadSummary]] = defaultdict(dict)
    manual_spend_by_mapping: Dict[UUID, Dict[date, float]] = defaultdict(dict)
    meta_leads_by_mapping: Dict[UUID, Dict[date, int]] = defaultdict(dict)
    impressions_by_mapping: Dict[UUID, Dict[date, int]] = defaultdict(dict)
    clicks_by_mapping: Dict[UUID, Dict[date, int]] = defaultdict(dict)
    reach_by_mapping: Dict[UUID, Dict[date, int]] = defaultdict(dict)
    budget_logs_by_mapping: Dict[UUID, List[CampaignChangeLog]] = defaultdict(list)
    if matrix_mapping_ids:
        # Load daily spend entries (prefer exact `meta_api` spend over manual overrides for the same date)
        sp_rows = (
            await db.execute(
                select(
                    CampaignSpendEntry.campaign_mapping_id,
                    CampaignSpendEntry.spend_date,
                    CampaignSpendEntry.source,
                    func.coalesce(func.sum(CampaignSpendEntry.amount), 0),
                    func.coalesce(func.sum(CampaignSpendEntry.meta_leads), 0),
                    func.coalesce(func.sum(CampaignSpendEntry.impressions), 0),
                    func.coalesce(func.sum(CampaignSpendEntry.clicks), 0),
                    func.coalesce(func.sum(CampaignSpendEntry.reach), 0),
                )
                .where(CampaignSpendEntry.campaign_mapping_id.in_(matrix_mapping_ids))
                .group_by(
                    CampaignSpendEntry.campaign_mapping_id,
                    CampaignSpendEntry.spend_date,
                    CampaignSpendEntry.source,
                )
            )
        ).all()
        meta_api_dates: Dict[UUID, Set[date]] = defaultdict(set)
        for mid, sp_d, src, amt, m_leads, impr, clicks, reach in sp_rows:
            if src == "meta_api":
                manual_spend_by_mapping[mid][sp_d] = float(amt or 0)
                meta_leads_by_mapping[mid][sp_d] = int(m_leads or 0)
                impressions_by_mapping[mid][sp_d] = int(impr or 0)
                clicks_by_mapping[mid][sp_d] = int(clicks or 0)
                reach_by_mapping[mid][sp_d] = int(reach or 0)
                meta_api_dates[mid].add(sp_d)
        for mid, sp_d, src, amt, m_leads, impr, clicks, reach in sp_rows:
            if src != "meta_api" and sp_d not in meta_api_dates[mid]:
                manual_spend_by_mapping[mid][sp_d] = float(amt or 0)
                if mid not in meta_leads_by_mapping or sp_d not in meta_leads_by_mapping[mid]:
                    meta_leads_by_mapping[mid][sp_d] = int(m_leads or 0)
                if mid not in impressions_by_mapping or sp_d not in impressions_by_mapping[mid]:
                    impressions_by_mapping[mid][sp_d] = int(impr or 0)
                if mid not in clicks_by_mapping or sp_d not in clicks_by_mapping[mid]:
                    clicks_by_mapping[mid][sp_d] = int(clicks or 0)
                if mid not in reach_by_mapping or sp_d not in reach_by_mapping[mid]:
                    reach_by_mapping[mid][sp_d] = int(reach or 0)

        pub_res = await db.execute(
            select(CampaignPublication)
            .where(CampaignPublication.campaign_mapping_id.in_(matrix_mapping_ids))
            .order_by(CampaignPublication.published_at.asc(), CampaignPublication.publication_number.asc())
        )
        all_publications = list(pub_res.scalars().all())
        pubs_asc_by_mapping: Dict[UUID, List[CampaignPublication]] = defaultdict(list)
        for p in all_publications:
            pubs_asc_by_mapping[p.campaign_mapping_id].append(p)

        cl_res = await db.execute(
            select(CampaignChangeLog)
            .where(CampaignChangeLog.campaign_mapping_id.in_(matrix_mapping_ids))
            .order_by(CampaignChangeLog.effective_at.desc(), CampaignChangeLog.created_at.desc())
        )
        all_change_logs = list(cl_res.scalars().all())
        changes_by_pub_id: Dict[UUID, List[CampaignChangeLog]] = defaultdict(list)
        for cl in all_change_logs:
            if str(getattr(cl, "category", "") or "").lower() == "budget":
                budget_logs_by_mapping[cl.campaign_mapping_id].append(cl)
            if cl.publication_id:
                changes_by_pub_id[cl.publication_id].append(cl)
        # Meta creatives for thumbnail / video fallback per campaign mapping
        creatives_by_mapping: Dict[UUID, List[MetaAdCreative]] = defaultdict(list)
        creative_by_ad_name: Dict[UUID, Dict[str, MetaAdCreative]] = defaultdict(dict)
        if matrix_mapping_ids:
            cr_rows = (
                await db.execute(
                    select(MetaAdCreative).where(
                        MetaAdCreative.campaign_mapping_id.in_(matrix_mapping_ids)
                    )
                )
            ).scalars().all()
            for cr in cr_rows:
                if not cr.campaign_mapping_id:
                    continue
                creatives_by_mapping[cr.campaign_mapping_id].append(cr)
                if cr.ad_name:
                    creative_by_ad_name[cr.campaign_mapping_id][cr.ad_name.strip().lower()] = cr

        if all_change_logs or all_publications:
            # Resolve creator names
            creator_ids = {cl.created_by for cl in all_change_logs if cl.created_by} | {
                p.created_by for p in all_publications if p.created_by
            }
            creator_names: Dict[UUID, str] = {}
            if creator_ids:
                u_rows = (
                    await db.execute(
                        select(User.id, User.first_name, User.last_name, User.email).where(
                            User.id.in_(creator_ids)
                        )
                    )
                ).all()
                for uid, fn, ln, em in u_rows:
                    creator_names[uid] = f"{fn or ''} {ln or ''}".strip() or em or "Unknown"

            # Gather all leads associated with these active mappings across their full change/publication windows
            mids_with_logs = {cl.campaign_mapping_id for cl in all_change_logs} | {
                p.campaign_mapping_id for p in all_publications
            }
            lc_all_rows = (
                await db.execute(
                    select(LeadCampaign.campaign_mapping_id, LeadCampaign.lead_id, LeadCampaign.added_at).where(
                        LeadCampaign.campaign_mapping_id.in_(mids_with_logs)
                    )
                )
            ).all()
            direct_lead_rows = (
                await db.execute(
                    select(Lead.campaign_mapping_id, Lead.id, Lead.created_at, Lead.last_inbound_at).where(
                        Lead.campaign_mapping_id.in_(mids_with_logs)
                    )
                )
            ).all()

            # Map mapping_id -> list of (lead_id, event_timestamp)
            events_by_mapping: Dict[UUID, Dict[UUID, datetime]] = defaultdict(dict)
            all_ch_lead_ids: Set[UUID] = set()
            for mid, lid, c_at, in_at in direct_lead_rows:
                if mid is None:
                    continue
                ev_dt = (in_at or c_at) if include_returning else c_at
                if ev_dt is not None:
                    events_by_mapping[mid][lid] = ev_dt
                    all_ch_lead_ids.add(lid)
            if include_returning:
                for mid, lid, added_at in lc_all_rows:
                    if mid is None or added_at is None:
                        continue
                    prev_dt = events_by_mapping[mid].get(lid)
                    if prev_dt is None or added_at > prev_dt:
                        events_by_mapping[mid][lid] = added_at
                    all_ch_lead_ids.add(lid)

            # Load leads & signals for all_ch_lead_ids
            ch_leads_by_id: Dict[UUID, Lead] = {}
            ch_worked_ids: Set[UUID] = set()
            ch_appts_by_lead: Dict[UUID, List[Appointment]] = defaultdict(list)
            ch_stip_lead_ids: Set[UUID] = set()
            ch_stip_cust_ids: Set[UUID] = set()
            ch_customer_names: Dict[UUID, str] = {}
            if all_ch_lead_ids:
                for ld in (await db.execute(select(Lead).where(Lead.id.in_(all_ch_lead_ids)))).scalars().all():
                    ch_leads_by_id[ld.id] = ld
                ch_worked_ids = set(
                    (
                        await db.execute(
                            select(Activity.lead_id)
                            .where(
                                Activity.lead_id.in_(all_ch_lead_ids),
                                Activity.type.in_(WORK_ACTIVITY_TYPES),
                            )
                            .distinct()
                        )
                    ).scalars().all()
                )
                for ap in (
                    await db.execute(select(Appointment).where(Appointment.lead_id.in_(all_ch_lead_ids)))
                ).scalars().all():
                    ch_appts_by_lead[ap.lead_id].append(ap)
                ch_stip_lead_ids = set(
                    (
                        await db.execute(
                            select(LeadStipDocument.lead_id)
                            .where(LeadStipDocument.lead_id.in_(all_ch_lead_ids))
                            .distinct()
                        )
                    ).scalars().all()
                )
                ch_cust_ids = {
                    cid
                    for ld in ch_leads_by_id.values()
                    for cid in (ld.customer_id, ld.secondary_customer_id)
                    if cid is not None
                }
                if ch_cust_ids:
                    ch_stip_cust_ids = set(
                        (
                            await db.execute(
                                select(CustomerStipDocument.customer_id)
                                .where(CustomerStipDocument.customer_id.in_(ch_cust_ids))
                                .distinct()
                            )
                        ).scalars().all()
                    )
                    for cid, fn, ln in (
                        await db.execute(
                            select(Customer.id, Customer.first_name, Customer.last_name).where(
                                Customer.id.in_(ch_cust_ids)
                            )
                        )
                    ).all():
                        ch_customer_names[cid] = f"{fn or ''} {ln or ''}".strip() or "Customer"

            now_utc = datetime.now(timezone.utc)
            for cl in all_change_logs:
                win_start = cl.effective_at
                win_end = cl.removed_at or now_utc
                if win_start.tzinfo is None:
                    win_start = win_start.replace(tzinfo=timezone.utc)
                if win_end.tzinfo is None:
                    win_end = win_end.replace(tzinfo=timezone.utc)
                # Use start of effective_at day if user entered a date so leads from that day count
                win_start_day = win_start.replace(hour=0, minute=0, second=0, microsecond=0)
                win_end_day = win_end.replace(hour=23, minute=59, second=59, microsecond=999999) if cl.removed_at else now_utc

                ev_map = events_by_mapping.get(cl.campaign_mapping_id, {})
                matched_lead_ids: List[str] = []
                m_leads = 0
                m_worked = 0
                m_int = 0
                m_stips = 0
                m_sent = 0
                m_appt = 0
                m_show = 0
                m_ns = 0
                m_conv = 0
                m_lost = 0

                for lid, ev_dt in ev_map.items():
                    ev_cmp = ev_dt if ev_dt.tzinfo is not None else ev_dt.replace(tzinfo=timezone.utc)
                    if ev_cmp < win_start_day or ev_cmp > win_end_day:
                        continue
                    ld = ch_leads_by_id.get(lid)
                    if ld is None:
                        continue
                    lid_str = str(lid)
                    matched_lead_ids.append(lid_str)
                    m_leads += 1
                    is_w = (lid in ch_worked_ids) or (ld.last_contacted_at is not None)
                    st_obj = stages_by_id.get(ld.stage_id) if ld.stage_id else None
                    st_name = st_obj.name.lower() if st_obj else ""
                    is_c = (ld.outcome == "converted") or (st_name == "converted")
                    is_l = ((ld.outcome == "lost") or (st_name in LOST_STAGE_NAMES)) and not is_c
                    is_i = (
                        (is_c or (st_name in INTERESTED_STAGE_NAMES))
                        if current_stage_only
                        else (ld.interested_at is not None or is_c or (st_name in INTERESTED_STAGE_NAMES))
                    )
                    has_st = (
                        lid in ch_stip_lead_ids
                        or (ld.customer_id and ld.customer_id in ch_stip_cust_ids)
                        or (ld.secondary_customer_id and ld.secondary_customer_id in ch_stip_cust_ids)
                    )
                    ap_list = ch_appts_by_lead.get(lid, [])
                    has_a = any(a.status in APPT_SET_STATUSES for a in ap_list)
                    has_s = any(a.status in APPT_SHOWED_STATUSES for a in ap_list)
                    has_n = any(a.status == AppointmentStatus.NO_SHOW for a in ap_list) and not has_s
                    eff_ps = ld.sold_partner_store_id if (is_c and ld.sold_partner_store_id) else ld.partner_store_id
                    if not eff_ps:
                        for a in ap_list:
                            if a.partner_store_id:
                                eff_ps = a.partner_store_id
                                break
                    is_snt = eff_ps is not None
                    if is_w:
                        m_worked += 1
                    if is_i:
                        m_int += 1
                    if has_st:
                        m_stips += 1
                    if is_snt:
                        m_sent += 1
                    if has_a:
                        m_appt += 1
                    if has_s:
                        m_show += 1
                    if has_n:
                        m_ns += 1
                    if is_c:
                        m_conv += 1
                    if is_l:
                        m_lost += 1

                    if lid_str not in change_leads_map_by_mapping[cl.campaign_mapping_id]:
                        ps_obj = partner_stores_by_id.get(eff_ps) if eff_ps else None
                        change_leads_map_by_mapping[cl.campaign_mapping_id][lid_str] = CampaignChangeLeadSummary(
                            lead_id=lid_str,
                            customer_name=ch_customer_names.get(ld.customer_id, "Customer") if ld.customer_id else "Customer",
                            stage_name=(st_obj.display_name or st_obj.name) if st_obj else "Unknown",
                            stage_color=st_obj.color if st_obj else None,
                            partner_store_name=ps_obj.name if ps_obj else None,
                            worked=bool(is_w),
                            interested=bool(is_i),
                            stips=bool(has_st),
                            partner_sent=bool(is_snt),
                            appt_set=bool(has_a),
                            showed_up=bool(has_s),
                            no_show=bool(has_n),
                            converted=bool(is_c),
                            lost=bool(is_l),
                        )

                # Compute spend & CPL for this change's time frame using daily budget + manual spend
                cl_meta = mapping_budget_meta.get(cl.campaign_mapping_id, {})
                cl_ref_today = now_utc.date()
                cl_camp_start, cl_camp_end = resolve_campaign_active_bounds(
                    started_at=cl_meta.get("started_at"),
                    ended_at=cl_meta.get("ended_at"),
                    is_active=bool(cl_meta.get("is_active", True)),
                    first_lead_at=win_start_day,
                    last_lead_at=win_end_day,
                    today=cl_ref_today,
                )
                cl_spend_info = compute_campaign_window_spend(
                    window_start=win_start_day.date(),
                    window_end=win_end_day.date(),
                    campaign_start=cl_camp_start,
                    campaign_end=cl_camp_end,
                    budget_type=cl_meta.get("budget_type"),
                    budget_amount=cl_meta.get("budget_amount"),
                    manual_spend_by_date=manual_spend_by_mapping.get(cl.campaign_mapping_id, {}),
                    budget_change_logs=budget_logs_by_mapping.get(cl.campaign_mapping_id, []),
                    today=cl_ref_today,
                    prefer_actual_spend_only=True,
                )
                cl_spend = cl_spend_info["total_spend"]
                cl_cpl = round(cl_spend / m_leads, 2) if (cl_spend > 0 and m_leads > 0) else None
                cl_daily_budget = (
                    _parse_money_value(cl.new_value)
                    if _is_daily_budget_rate_change(cl) and _parse_money_value(cl.new_value) is not None
                    else cl_spend_info["daily_budget"]
                )

                change_history_by_mapping[cl.campaign_mapping_id].append(
                    CampaignChangeMatrixRow(
                        change_log_id=str(cl.id),
                        category=cl.category,
                        scope=getattr(cl, "scope", None) or "external",
                        summary=cl.summary,
                        previous_value=cl.previous_value,
                        new_value=cl.new_value,
                        reason=cl.reason,
                        effective_at=cl.effective_at,
                        removed_at=cl.removed_at,
                        removal_reason=cl.removal_reason,
                        video_url=cl.video_url,
                        created_by_name=creator_names.get(cl.created_by) if cl.created_by else None,
                        lead_ids=matched_lead_ids,
                        leads=m_leads,
                        worked=m_worked,
                        worked_pct=_pct(m_worked, m_leads),
                        interested=m_int,
                        interested_pct=_pct(m_int, m_leads),
                        stips=m_stips,
                        stips_pct=_pct(m_stips, m_leads),
                        partner_sent=m_sent,
                        partner_sent_pct=_pct(m_sent, m_leads),
                        appt_set=m_appt,
                        appt_set_pct=_pct(m_appt, m_leads),
                        showed_up=m_show,
                        show_rate_pct=_pct(m_show, m_appt),
                        no_show=m_ns,
                        no_show_pct=_pct(m_ns, m_appt),
                        converted=m_conv,
                        converted_pct=_pct(m_conv, m_leads),
                        lost=m_lost,
                        lost_pct=_pct(m_lost, m_leads),
                        daily_budget=cl_daily_budget,
                        spend=cl_spend,
                        spend_estimated=cl_spend_info["spend_estimated"],
                        cpl=cl_cpl,
                    )
                )

            # Compute per-publication non-overlapping metrics + deltas vs previous publication
            pub_ref_today = local_today(tz_name)
            for p_mid, pubs_asc in pubs_asc_by_mapping.items():
                if not pubs_asc:
                    continue
                pub_windows = compute_publication_windows(
                    pubs_asc, now=now_utc, timezone_name=tz_name
                )
                ev_map = events_by_mapping.get(p_mid, {})
                total_camp_leads_for_share = len(ev_map)
                p_meta = mapping_budget_meta.get(p_mid, {})
                p_first_ev = min(ev_map.values()) if ev_map else None
                p_last_ev = max(ev_map.values()) if ev_map else None
                p_camp_start, p_camp_end = resolve_campaign_active_bounds(
                    started_at=p_meta.get("started_at"),
                    ended_at=p_meta.get("ended_at"),
                    is_active=bool(p_meta.get("is_active", True)),
                    first_lead_at=p_first_ev,
                    last_lead_at=p_last_ev,
                    today=pub_ref_today,
                )

                pub_metrics_asc: List[Dict[str, Any]] = []
                pub_customers_asc: List[List[CampaignCustomerRow]] = []
                pub_numbers_asc: List[int] = []
                for idx, pub in enumerate(pubs_asc):
                    w_start, w_end, eff_end, sp_start, sp_end = pub_windows[idx]
                    is_ongoing = eff_end is None
                    p_leads = p_worked = p_int = p_stips = p_sent = p_appt = p_show = p_ns = p_conv = p_lost = 0
                    p_customers: List[CampaignCustomerRow] = []

                    for lid, ev_dt in ev_map.items():
                        ev_cmp = _ensure_utc(ev_dt)
                        if is_ongoing:
                            if ev_cmp < w_start or ev_cmp > w_end:
                                continue
                        else:
                            if ev_cmp < w_start or ev_cmp >= w_end:
                                continue
                        ld = ch_leads_by_id.get(lid)
                        if ld is None:
                            continue
                        p_leads += 1
                        is_w = (lid in ch_worked_ids) or (ld.last_contacted_at is not None)
                        st_obj = stages_by_id.get(ld.stage_id) if ld.stage_id else None
                        st_name = st_obj.name.lower() if st_obj else ""
                        is_c = (ld.outcome == "converted") or (st_name == "converted")
                        is_l = ((ld.outcome == "lost") or (st_name in LOST_STAGE_NAMES)) and not is_c
                        is_i = (
                            (is_c or (st_name in INTERESTED_STAGE_NAMES))
                            if current_stage_only
                            else (ld.interested_at is not None or is_c or (st_name in INTERESTED_STAGE_NAMES))
                        )
                        has_st = (
                            lid in ch_stip_lead_ids
                            or (ld.customer_id and ld.customer_id in ch_stip_cust_ids)
                            or (ld.secondary_customer_id and ld.secondary_customer_id in ch_stip_cust_ids)
                        )
                        ap_list = ch_appts_by_lead.get(lid, [])
                        has_a = any(a.status in APPT_SET_STATUSES for a in ap_list)
                        has_s = any(a.status in APPT_SHOWED_STATUSES for a in ap_list)
                        has_n = any(a.status == AppointmentStatus.NO_SHOW for a in ap_list) and not has_s
                        eff_ps = ld.sold_partner_store_id if (is_c and ld.sold_partner_store_id) else ld.partner_store_id
                        if not eff_ps:
                            for a in ap_list:
                                if a.partner_store_id:
                                    eff_ps = a.partner_store_id
                                    break
                        is_snt = eff_ps is not None
                        if is_w or is_i or is_c:
                            p_worked += 1
                        if is_i:
                            p_int += 1
                        if has_st:
                            p_stips += 1
                        if is_snt:
                            p_sent += 1
                        if has_a:
                            p_appt += 1
                        if has_s:
                            p_show += 1
                        if has_n:
                            p_ns += 1
                        if is_c:
                            p_conv += 1
                        if is_l:
                            p_lost += 1
                        ps_obj = partner_stores_by_id.get(eff_ps) if eff_ps else None
                        p_customers.append(
                            CampaignCustomerRow(
                                lead_id=str(lid),
                                customer_name=ch_customer_names.get(ld.customer_id, "Customer") if ld.customer_id else "Customer",
                                stage_name=(st_obj.display_name or st_obj.name) if st_obj else "Unknown",
                                converted=is_c,
                                appt_set=has_a,
                                showed_up=has_s,
                                partner_store_name=ps_obj.name if ps_obj else None,
                                meta_platform=_lead_meta_platform(ld),
                            )
                        )

                    sp_info = compute_campaign_window_spend(
                        window_start=sp_start,
                        window_end=sp_end,
                        campaign_start=p_camp_start or sp_start,
                        campaign_end=p_camp_end or sp_end,
                        budget_type=p_meta.get("budget_type"),
                        budget_amount=p_meta.get("budget_amount"),
                        manual_spend_by_date=manual_spend_by_mapping.get(p_mid, {}),
                        budget_change_logs=budget_logs_by_mapping.get(p_mid, []),
                        today=pub_ref_today,
                        prefer_actual_spend_only=True,
                    )
                    pub_spend = sp_info["total_spend"]
                    p_meta_leads = 0
                    _ml_map = meta_leads_by_mapping.get(p_mid, {})
                    _d = sp_start
                    while _d <= sp_end:
                        p_meta_leads += int(_ml_map.get(_d, 0))
                        _d += timedelta(days=1)
                    cpl_base = p_meta_leads if p_meta_leads > 0 else p_leads
                    pub_cpl = round(pub_spend / cpl_base, 2) if (pub_spend > 0 and cpl_base > 0) else None
                    pub_metrics_asc.append(
                        {
                            "leads": p_leads,
                            "meta_leads": p_meta_leads,
                            "share_pct": _pct(p_leads, total_camp_leads_for_share),
                            "daily_budget": sp_info["daily_budget"],
                            "spend": pub_spend,
                            "spend_estimated": sp_info["spend_estimated"],
                            "cpl": pub_cpl,
                            "worked": p_worked,
                            "worked_pct": _pct(p_worked, p_leads),
                            "interested": p_int,
                            "interested_pct": _pct(p_int, p_leads),
                            "stips": p_stips,
                            "stips_pct": _pct(p_stips, p_leads),
                            "partner_sent": p_sent,
                            "partner_sent_pct": _pct(p_sent, p_leads),
                            "appt_set": p_appt,
                            "appt_set_pct": _pct(p_appt, p_leads),
                            "showed_up": p_show,
                            "show_rate_pct": _pct(p_show, p_appt),
                            "no_show": p_ns,
                            "no_show_pct": _pct(p_ns, p_appt),
                            "converted": p_conv,
                            "converted_pct": _pct(p_conv, p_leads),
                            "lost": p_lost,
                            "lost_pct": _pct(p_lost, p_leads),
                        }
                    )
                    pub_customers_asc.append(
                        sorted(
                            p_customers,
                            key=lambda r: (
                                not r.converted,
                                not r.showed_up,
                                not r.appt_set,
                                r.customer_name.lower(),
                            ),
                        )
                    )
                    pub_numbers_asc.append(pub.publication_number)

                apply_publication_deltas(pub_metrics_asc, pub_numbers_asc)

                # The video on a publication is the file Meta was delivering in that
                # window. A later edit must not replace earlier windows with the ad's
                # current video, and a same-named ad must not collapse two videos into one.
                def _ad_name_from_summary(summary: Optional[str]) -> Optional[str]:
                    s = (summary or "").strip()
                    for prefix in (
                        "Ad updated: ",
                        "Ad created: ",
                        "New ad launched: ",
                        "Ad renamed: ",
                    ):
                        if s.startswith(prefix):
                            return s[len(prefix):].strip() or None
                    return None

                def _video_id_from_url(url: Optional[str]) -> Optional[str]:
                    if not url or "v=" not in url:
                        return None
                    return url.split("v=", 1)[1].split("&", 1)[0].strip() or None

                creative_by_video: Dict[str, MetaAdCreative] = {}
                for cr in creatives_by_mapping.get(p_mid, []):
                    if cr.video_id:
                        creative_by_video[str(cr.video_id)] = cr

                pub_creative_asc: List[Tuple[Optional[str], Optional[str], Optional[str]]] = []
                active_video: Optional[str] = None
                active_thumb: Optional[str] = None
                active_ad_name: Optional[str] = None

                for pub in pubs_asc:
                    pub_changes_sorted = sorted(
                        changes_by_pub_id.get(pub.id, []),
                        key=lambda c: (c.effective_at or c.created_at),
                    )
                    for ch in pub_changes_sorted:
                        cat = (ch.category or "").lower()
                        ad_nm = _ad_name_from_summary(ch.summary)
                        if ch.video_url:
                            vid = _video_id_from_url(ch.video_url)
                            match = creative_by_video.get(vid) if vid else None
                            video_changed = active_video != ch.video_url
                            active_video = ch.video_url
                            named = None
                            for piece in ((ch.new_value or "") + " · " + (ch.previous_value or "")).split("·"):
                                piece = piece.strip()
                                lower = piece.lower()
                                if lower.startswith("same video:") or lower.startswith("video:"):
                                    named = piece.split(":", 1)[1].strip() or None
                                    break
                            if match:
                                active_thumb = match.image_url or match.thumbnail_url
                            elif video_changed:
                                active_thumb = None
                            active_ad_name = named or ad_nm or (match.ad_name if match else active_ad_name)
                        elif cat in {"creative", "offer"} and ad_nm:
                            active_ad_name = ad_nm
                    pub_creative_asc.append((active_video, active_thumb, active_ad_name))

                # Store newest first (Publication N, ..., Publication 1)
                for idx in range(len(pubs_asc) - 1, -1, -1):
                    pub = pubs_asc[idx]
                    _, _, eff_end, _, _ = pub_windows[idx]
                    pub_changes_sorted = sorted(
                        changes_by_pub_id.get(pub.id, []),
                        key=lambda c: c.created_at,
                    )
                    c_video, c_thumb, c_ad = pub_creative_asc[idx]
                    publications_by_mapping[p_mid].append(
                        CampaignPublicationMatrixRow(
                            publication_id=str(pub.id),
                            publication_number=pub.publication_number,
                            title=pub.title,
                            notes=pub.notes,
                            published_at=pub.published_at,
                            effective_end_at=eff_end,
                            changes=[
                                CampaignPublicationChangeItem(
                                    change_log_id=str(ch.id),
                                    category=ch.category,
                                    summary=ch.summary,
                                    previous_value=ch.previous_value,
                                    new_value=ch.new_value,
                                    reason=ch.reason,
                                    video_url=ch.video_url,
                                    effective_at=ch.effective_at,
                                    created_by_name=creator_names.get(ch.created_by) if ch.created_by else None,
                                )
                                for ch in pub_changes_sorted
                            ],
                            creative_video_url=c_video,
                            creative_thumbnail_url=c_thumb,
                            creative_ad_name=c_ad,
                            **pub_metrics_asc[idx],
                            customers=pub_customers_asc[idx],
                        )
                    )

    ref_today = local_today(tz_name)
    from app.utils.timezone import to_local_date as _to_local_date
    win_from_d = _to_local_date(date_from, tz_name) if date_from is not None else None
    win_to_d = _to_local_date(date_to, tz_name) if date_to is not None else None

    campaigns: List[CampaignMatrixRow] = []
    for c_name, cb in campaign_buckets.items():
        n = cb["leads"]
        appt_n = cb["appt_set"]
        conv_n = cb["converted"]
        sold_map = campaign_stores_sold.get(c_name, {})
        stores_sold_rows = [
            CampaignStoreSoldRow(partner_store_name=sn, count=cnt)
            for sn, cnt in sorted(sold_map.items(), key=lambda kv: (-kv[1], kv[0].lower()))
        ]
        cust_rows = sorted(
            campaign_customers.get(c_name, []),
            key=lambda r: (not r.converted, not r.showed_up, not r.appt_set, r.customer_name.lower()),
        )
        c_mid = mapping_id_by_campaign_name.get(c_name)
        c_meta = mapping_budget_meta.get(c_mid, {}) if c_mid else {}
        c_curr = c_meta.get("currency", "USD")
        c_btype = c_meta.get("budget_type")
        c_daily_budget: Optional[float] = None
        c_total_spend = 0.0
        c_spend_estimated = False
        if c_mid:
            c_start, c_end = resolve_campaign_active_bounds(
                started_at=c_meta.get("started_at"),
                ended_at=c_meta.get("ended_at"),
                is_active=bool(c_meta.get("is_active", campaign_is_active_by_name.get(c_name, True))),
                first_lead_at=campaign_first_lead_at.get(c_name),
                last_lead_at=campaign_last_lead_at.get(c_name),
                today=ref_today,
            )
            c_spend_info = compute_campaign_window_spend(
                window_start=win_from_d,
                window_end=win_to_d,
                campaign_start=c_start,
                campaign_end=c_end,
                budget_type=c_btype,
                budget_amount=c_meta.get("budget_amount"),
                manual_spend_by_date=manual_spend_by_mapping.get(c_mid, {}),
                budget_change_logs=budget_logs_by_mapping.get(c_mid, []),
                today=ref_today,
                prefer_actual_spend_only=True,
            )
            c_daily_budget = c_spend_info["daily_budget"]
            c_total_spend = c_spend_info["total_spend"]
            c_spend_estimated = c_spend_info["spend_estimated"]

        def _sum_in_window(values: Dict[date, int]) -> int:
            total = 0
            q_end = min(win_to_d, ref_today) if win_to_d is not None else ref_today
            for sp_d, val in values.items():
                if win_from_d is not None and sp_d < win_from_d:
                    continue
                if q_end is not None and sp_d > q_end:
                    continue
                total += int(val or 0)
            return total

        c_meta_leads = _sum_in_window(meta_leads_by_mapping.get(c_mid, {})) if c_mid else 0
        c_impressions = _sum_in_window(impressions_by_mapping.get(c_mid, {})) if c_mid else 0
        c_clicks = _sum_in_window(clicks_by_mapping.get(c_mid, {})) if c_mid else 0
        c_reach = _sum_in_window(reach_by_mapping.get(c_mid, {})) if c_mid else 0

        video_rows: List[CampaignVideoAssetRow] = []
        if c_mid:
            merged_videos: Dict[str, Dict[str, Any]] = {}
            for cr in creatives_by_mapping.get(c_mid, []):
                for slot in (getattr(cr, "video_assets", None) or {}).values():
                    if not isinstance(slot, dict):
                        continue
                    video_id = str(slot.get("video_id") or "").strip()
                    if not video_id:
                        continue
                    bucket = merged_videos.setdefault(
                        video_id,
                        {
                            "video_id": video_id,
                            "video_name": slot.get("video_name") or video_id,
                            "thumbnail_url": slot.get("thumbnail_url"),
                            "video_url": slot.get("video_url"),
                            "daily": {},
                        },
                    )
                    if not bucket.get("thumbnail_url") and slot.get("thumbnail_url"):
                        bucket["thumbnail_url"] = slot.get("thumbnail_url")
                    if not bucket.get("video_url") and slot.get("video_url"):
                        bucket["video_url"] = slot.get("video_url")
                    for day_key, vals in (slot.get("daily") or {}).items():
                        try:
                            day_d = date.fromisoformat(str(day_key)[:10])
                        except Exception:
                            continue
                        if win_from_d is not None and day_d < win_from_d:
                            continue
                        if win_to_d is not None and day_d > win_to_d:
                            continue
                        vals = vals or {}
                        point = bucket["daily"].setdefault(
                            day_d.isoformat(),
                            {
                                "spend_usd": 0.0,
                                "impressions": 0,
                                "clicks": 0,
                                "meta_leads": 0,
                                "plays_3s": 0,
                                "plays_p25": 0,
                                "plays_p50": 0,
                                "plays_p75": 0,
                                "plays_p100": 0,
                            },
                        )
                        point["spend_usd"] += float(vals.get("spend_usd") or 0)
                        point["impressions"] += int(vals.get("impressions") or 0)
                        point["clicks"] += int(vals.get("clicks") or 0)
                        point["meta_leads"] += int(vals.get("meta_leads") or 0)
                        point["plays_3s"] += int(vals.get("plays_3s") or 0)
                        point["plays_p25"] += int(vals.get("plays_p25") or 0)
                        point["plays_p50"] += int(vals.get("plays_p50") or 0)
                        point["plays_p75"] += int(vals.get("plays_p75") or 0)
                        point["plays_p100"] += int(vals.get("plays_p100") or 0)
            for bucket in merged_videos.values():
                daily_pts = [
                    CampaignVideoDailyPoint(
                        date=day_key,
                        spend_usd=round(vals["spend_usd"], 2),
                        impressions=vals["impressions"],
                        clicks=vals["clicks"],
                        meta_leads=vals["meta_leads"],
                        plays_3s=vals["plays_3s"],
                        plays_p25=vals["plays_p25"],
                        plays_p50=vals["plays_p50"],
                        plays_p75=vals["plays_p75"],
                        plays_p100=vals["plays_p100"],
                    )
                    for day_key, vals in sorted(bucket["daily"].items())
                ]
                if not daily_pts:
                    continue
                video_rows.append(
                    CampaignVideoAssetRow(
                        video_id=bucket["video_id"],
                        video_name=str(bucket["video_name"] or bucket["video_id"]),
                        thumbnail_url=bucket.get("thumbnail_url"),
                        video_url=bucket.get("video_url"),
                        spend_usd=round(sum(p.spend_usd for p in daily_pts), 2),
                        impressions=sum(p.impressions for p in daily_pts),
                        clicks=sum(p.clicks for p in daily_pts),
                        meta_leads=sum(p.meta_leads for p in daily_pts),
                        plays_3s=sum(p.plays_3s for p in daily_pts),
                        plays_p25=sum(p.plays_p25 for p in daily_pts),
                        plays_p50=sum(p.plays_p50 for p in daily_pts),
                        plays_p75=sum(p.plays_p75 for p in daily_pts),
                        plays_p100=sum(p.plays_p100 for p in daily_pts),
                        daily=daily_pts,
                    )
                )
            video_rows.sort(key=lambda row: row.spend_usd, reverse=True)

        placement_rows: List[CampaignPlacementRow] = []
        ranking_rows: List[CampaignAdRankingRow] = []
        if c_mid:
            merged_places: Dict[str, Dict[str, Any]] = {}
            for cr in creatives_by_mapping.get(c_mid, []):
                thru_total = 0
                watch_weighted = 0.0
                watch_weight = 0
                for day_key, vals in (cr.daily_metrics or {}).items():
                    try:
                        day_d = date.fromisoformat(str(day_key)[:10])
                    except Exception:
                        continue
                    if win_from_d is not None and day_d < win_from_d:
                        continue
                    if win_to_d is not None and day_d > win_to_d:
                        continue
                    vals = vals or {}
                    plays = int(vals.get("video_plays_3s") or 0)
                    thru_total += int(vals.get("thru_plays") or 0)
                    if vals.get("avg_watch_seconds") is not None and plays > 0:
                        watch_weighted += float(vals.get("avg_watch_seconds") or 0) * plays
                        watch_weight += plays
                if cr.quality_ranking or cr.engagement_rate_ranking or cr.conversion_rate_ranking or thru_total:
                    ranking_rows.append(
                        CampaignAdRankingRow(
                            ad_name=cr.ad_name,
                            quality_ranking=cr.quality_ranking,
                            engagement_rate_ranking=cr.engagement_rate_ranking,
                            conversion_rate_ranking=cr.conversion_rate_ranking,
                            thru_plays=thru_total,
                            avg_watch_seconds=round(watch_weighted / watch_weight, 1) if watch_weight else None,
                        )
                    )
                for key, slot in (getattr(cr, "placement_metrics", None) or {}).items():
                    if not isinstance(slot, dict):
                        continue
                    bucket = merged_places.setdefault(
                        str(key),
                        {"key": str(key), "label": slot.get("label") or str(key), "daily": {}},
                    )
                    for day_key, vals in (slot.get("daily") or {}).items():
                        try:
                            day_d = date.fromisoformat(str(day_key)[:10])
                        except Exception:
                            continue
                        if win_from_d is not None and day_d < win_from_d:
                            continue
                        if win_to_d is not None and day_d > win_to_d:
                            continue
                        vals = vals or {}
                        point = bucket["daily"].setdefault(
                            day_d.isoformat(),
                            {"spend_usd": 0.0, "impressions": 0, "clicks": 0, "meta_leads": 0},
                        )
                        point["spend_usd"] += float(vals.get("spend_usd") or 0)
                        point["impressions"] += int(vals.get("impressions") or 0)
                        point["clicks"] += int(vals.get("clicks") or 0)
                        point["meta_leads"] += int(vals.get("meta_leads") or 0)
            for bucket in merged_places.values():
                daily_pts = [
                    CampaignPlacementDailyPoint(
                        date=day_key,
                        spend_usd=round(vals["spend_usd"], 2),
                        impressions=vals["impressions"],
                        clicks=vals["clicks"],
                        meta_leads=vals["meta_leads"],
                    )
                    for day_key, vals in sorted(bucket["daily"].items())
                ]
                if not daily_pts:
                    continue
                placement_rows.append(
                    CampaignPlacementRow(
                        key=bucket["key"],
                        label=str(bucket["label"]),
                        spend_usd=round(sum(p.spend_usd for p in daily_pts), 2),
                        impressions=sum(p.impressions for p in daily_pts),
                        clicks=sum(p.clicks for p in daily_pts),
                        meta_leads=sum(p.meta_leads for p in daily_pts),
                        daily=daily_pts,
                    )
                )
            placement_rows.sort(key=lambda row: row.spend_usd, reverse=True)

        daily_acc: Dict[str, Dict[str, Any]] = {}
        audience_rows: List[CampaignAudienceRow] = []
        seen_adsets: set = set()
        if c_mid:
            for cr in creatives_by_mapping.get(c_mid, []):
                for day_key, vals in (cr.daily_metrics or {}).items():
                    try:
                        day_d = date.fromisoformat(str(day_key)[:10])
                    except Exception:
                        continue
                    if win_from_d is not None and day_d < win_from_d:
                        continue
                    if win_to_d is not None and day_d > win_to_d:
                        continue
                    vals = vals or {}
                    point = daily_acc.setdefault(
                        day_d.isoformat(),
                        {"spend_usd": 0.0, "impressions": 0, "clicks": 0, "meta_leads": 0},
                    )
                    point["spend_usd"] += float(vals.get("spend_usd") or 0)
                    point["impressions"] += int(vals.get("impressions") or 0)
                    point["clicks"] += int(vals.get("clicks") or 0)
                    point["meta_leads"] += int(vals.get("meta_leads") or 0)
                asid = str(getattr(cr, "meta_adset_id", "") or "")
                if not asid or asid in seen_adsets:
                    continue
                seen_adsets.add(asid)
                detail = cr.targeting_detail if isinstance(getattr(cr, "targeting_detail", None), dict) else {}

                def _names(raw: Any) -> List[CampaignAudienceName]:
                    rows: List[CampaignAudienceName] = []
                    if not isinstance(raw, list):
                        return rows
                    for item in raw:
                        if isinstance(item, dict) and item.get("name"):
                            rows.append(CampaignAudienceName(id=str(item.get("id") or "") or None, name=str(item["name"])))
                    return rows

                audience_rows.append(
                    CampaignAudienceRow(
                        meta_adset_id=asid,
                        adset_name=str(cr.meta_adset_name or asid),
                        summary=detail.get("summary") or cr.targeting_summary,
                        age_min=detail.get("age_min"),
                        age_max=detail.get("age_max"),
                        genders=[str(g) for g in (detail.get("genders") or []) if g],
                        locations=[str(x) for x in (detail.get("locations") or []) if x],
                        languages=[str(x) for x in (detail.get("languages") or []) if x],
                        lookalikes=_names(detail.get("lookalikes")),
                        specific_audiences=_names(detail.get("specific_audiences")),
                        excluded_audiences=_names(detail.get("excluded_audiences")),
                        interests=[str(x) for x in (detail.get("interests") or []) if x],
                        advantage_audience=bool(detail.get("advantage_audience")),
                        audience_size_lower=getattr(cr, "audience_size_lower", None),
                        audience_size_upper=getattr(cr, "audience_size_upper", None),
                    )
                )
        daily_series = [
            CampaignDailyPoint(
                date=day_key,
                spend_usd=round(vals["spend_usd"], 2),
                impressions=vals["impressions"],
                clicks=vals["clicks"],
                meta_leads=vals["meta_leads"],
            )
            for day_key, vals in sorted(daily_acc.items())
        ]

        c_cpl = round(c_total_spend / n, 2) if (c_total_spend > 0 and n > 0) else None
        c_meta_cpl = round(c_total_spend / c_meta_leads, 2) if (c_total_spend > 0 and c_meta_leads > 0) else None
        c_cost_per_appt = round(c_total_spend / appt_n, 2) if (c_total_spend > 0 and appt_n > 0) else None
        c_cost_per_sale = round(c_total_spend / conv_n, 2) if (c_total_spend > 0 and conv_n > 0) else None

        campaigns.append(
            CampaignMatrixRow(
                campaign_mapping_id=str(c_mid) if c_mid else None,
                campaign_name=c_name,
                is_active=campaign_is_active_by_name.get(c_name, True),
                meta_status=campaign_meta_status_by_name.get(c_name),
                started_at=campaign_started_at_by_name.get(c_name),
                brand_category=_infer_brand_category(c_name),
                targeting_message=campaign_messages.get(c_name),
                currency=c_curr,
                budget_type=c_btype,
                daily_budget=c_daily_budget,
                total_spend=c_total_spend,
                spend_estimated=c_spend_estimated,
                cpl=c_cpl,
                cost_per_appt=c_cost_per_appt,
                cost_per_sale=c_cost_per_sale,
                meta_leads=c_meta_leads,
                meta_cpl=c_meta_cpl,
                impressions=c_impressions,
                clicks=c_clicks,
                reach=c_reach,
                leads=n,
                share_pct=_pct(n, total_leads),
                worked=cb["worked"],
                worked_pct=_pct(cb["worked"], n),
                interested=cb["interested"],
                interested_pct=_pct(cb["interested"], n),
                stips=cb["stips"],
                stips_pct=_pct(cb["stips"], n),
                partner_sent=cb["partner_sent"],
                partner_sent_pct=_pct(cb["partner_sent"], n),
                appt_set=appt_n,
                appt_set_pct=_pct(appt_n, n),
                showed_up=cb["showed_up"],
                show_rate_pct=_pct(cb["showed_up"], appt_n),
                no_show=cb["no_show"],
                no_show_pct=_pct(cb["no_show"], appt_n),
                converted=conv_n,
                converted_pct=_pct(conv_n, n),
                lost=cb["lost"],
                lost_pct=_pct(cb["lost"], n),
                stores_sold=stores_sold_rows,
                customers=cust_rows,
                publications=publications_by_mapping.get(c_mid, []) if c_mid else [],
                videos=video_rows,
                placements=placement_rows,
                daily_series=daily_series,
                audiences=audience_rows,
                ad_rankings=ranking_rows,
                change_history=change_history_by_mapping.get(c_mid, []) if c_mid else [],
                change_leads_map=change_leads_map_by_mapping.get(c_mid, {}) if c_mid else {},
            )
        )
    campaigns.sort(key=lambda r: (-r.leads, r.campaign_name.lower()))
    available_brands = sorted({_infer_brand_category(c) for c in available_campaigns})

    # 5. Stage matrix rows
    stages: List[StageMatrixRow] = []
    for sid, cnt in stage_counts.items():
        st = stages_by_id.get(sid)
        stages.append(
            StageMatrixRow(
                stage_id=str(sid),
                stage_name=st.name if st else "unknown",
                display_name=st.display_name if st else "Unknown",
                color=st.color if st else None,
                is_terminal=bool(st.is_terminal) if st else False,
                count=cnt,
                pct_of_total=_pct(cnt, total_leads),
            )
        )
    stages.sort(key=lambda r: (-r.count, r.display_name.lower()))

    # 6. Appointments matrix (appointment-level counts for cohort leads).
    # A sale is a converted lead, not an appointment status. Appointments marked
    # "sold" are completed visits, so they roll into Completed. The sold count
    # shown beside this table is converted_count, the same number as the cohort card.
    appt_status_counts: Dict[str, int] = defaultdict(int)
    for a in cohort_appointments:
        appt_status_counts[_status_str(a.status)] += 1
    total_appts = len(cohort_appointments)
    appt_cancelled = appt_status_counts.get("cancelled", 0)
    appt_rescheduled = appt_status_counts.get("rescheduled", 0)
    appt_active_denom = max(0, total_appts - appt_cancelled - appt_rescheduled)
    appt_showed = sum(appt_status_counts.get(s.value, 0) for s in APPT_SHOWED_STATUSES)
    appt_no_show = appt_status_counts.get("no_show", 0)

    display_status_counts: Dict[str, int] = defaultdict(int)
    for st_key, count in appt_status_counts.items():
        display_status_counts["completed" if st_key == "sold" else st_key] += count

    by_status_rows = [
        AppointmentStatusMatrixRow(
            status=st_key,
            label=APPT_STATUS_LABELS.get(st_key, st_key.replace("_", " ").title()),
            count=display_status_counts[st_key],
            pct_of_appointments=_pct(display_status_counts[st_key], total_appts),
        )
        for st_key in APPT_STATUS_ORDER
        if st_key != "sold" and display_status_counts.get(st_key, 0) > 0
    ]

    appointments_summary = AppointmentsSummary(
        total_appointments=total_appts,
        active_outcome_denominator=appt_active_denom,
        showed_up=appt_showed,
        show_rate_pct=_pct(appt_showed, appt_active_denom),
        no_show=appt_no_show,
        no_show_rate_pct=_pct(appt_no_show, appt_active_denom),
        cancelled=appt_cancelled,
        cancel_rate_pct=_pct(appt_cancelled, total_appts),
        rescheduled=appt_rescheduled,
        sold_leads=converted_count,
        by_status=by_status_rows,
    )

    # 7. Partner store matrix rows
    partner_store_rows: List[PartnerStoreMatrixRow] = []
    for ps_id, sb in store_buckets.items():
        if ps_id is None:
            ps_name = "Not Sent to Store Yet"
        else:
            ps = partner_stores_by_id.get(ps_id)
            if ps:
                ps_name = f"{ps.name} ({ps.brand})" if ps.brand else ps.name
            else:
                ps_name = "Unknown Store"
        sent_n = sb["leads_sent"]
        appt_n = sb["appt_set"]
        show_n = sb["showed_up"]
        partner_store_rows.append(
            PartnerStoreMatrixRow(
                partner_store_id=str(ps_id) if ps_id else None,
                partner_store_name=ps_name,
                leads_sent=sent_n,
                share_pct=_pct(sent_n, total_leads),
                appt_set=appt_n,
                appt_set_pct=_pct(appt_n, sent_n),
                showed_up=show_n,
                show_rate_pct=_pct(show_n, appt_n),
                no_show=sb["no_show"],
                no_show_pct=_pct(sb["no_show"], appt_n),
                cancelled=sb["cancelled"],
                sold=sb["sold"],
                close_rate_of_showed_pct=_pct(sb["sold"], show_n),
                sold_of_sent_pct=_pct(sb["sold"], sent_n),
            )
        )
    # Put real stores first sorted by leads_sent desc, then "Not Sent to Store Yet" last
    partner_store_rows.sort(
        key=lambda r: (r.partner_store_id is None, -r.leads_sent, r.partner_store_name.lower())
    )

    # 8. Team & BDC Productivity Matrix (includes BDC, Salesperson, Manager, Owner, Admin)
    productivity_filter_ids = list(dict.fromkeys([*bdc_agent_ids, *assigned_ids]))
    bdc_users = await _get_bdc_users(db, dealership_id, productivity_filter_ids)
    bdc_ids = [u.id for u in bdc_users]
    bdc_rows, bdc_totals = await _build_bdc_productivity(
        db,
        bdc_users=bdc_users,
        bdc_ids=bdc_ids,
        dealership_id=dealership_id,
        date_from=date_from,
        date_to=date_to,
        mode=mode,
        cohort_lead_ids=set(lead_ids),
        cohort_leads_by_id=lead_by_id,
        converted_lead_ids=converted_lead_ids,
        partner_store_ids=partner_store_ids,
    )

    return LeadCohortAnalysisResponse(
        date_from=date_from.isoformat() if date_from else None,
        date_to=date_to.isoformat() if date_to else None,
        dealership_id=str(dealership_id) if dealership_id else None,
        bdc_mode=mode,
        include_returning=include_returning,
        current_stage_only=current_stage_only,
        available_campaigns=available_campaigns,
        available_campaign_options=available_campaign_options,
        available_brands=available_brands,
        summary=summary,
        funnel=funnel,
        campaigns=campaigns,
        stages=stages,
        appointments=appointments_summary,
        partner_stores=partner_store_rows,
        bdc_agents=bdc_rows,
        bdc_totals=bdc_totals,
    )


async def _build_bdc_productivity(
    db: AsyncSession,
    *,
    bdc_users: List[User],
    bdc_ids: List[UUID],
    dealership_id: Optional[UUID],
    date_from: Optional[datetime],
    date_to: Optional[datetime],
    mode: str,
    cohort_lead_ids: Set[UUID],
    cohort_leads_by_id: Dict[UUID, Lead],
    converted_lead_ids: Set[UUID],
    partner_store_ids: Optional[List[UUID]] = None,
) -> tuple[List[BdcAgentProductivityRow], BdcAgentProductivityRow]:
    empty_total = BdcAgentProductivityRow(
        user_id="total",
        user_name="Team Total",
        email=None,
        role=None,
        leads_worked=0,
        calls_made=0,
        connected_calls=0,
        connect_rate_pct=0.0,
        avg_call_duration_seconds=0.0,
        notes_added=0,
        touches_total=0,
        avg_touches_per_lead=0.0,
        median_speed_to_lead_minutes=None,
        stips_leads=0,
        appts_scheduled=0,
        appt_set_rate_pct=0.0,
        appts_arrived=0,
        show_rate_pct=0.0,
        appts_no_show=0,
        no_show_rate_pct=0.0,
        appts_cancelled=0,
        sold_leads=0,
        sold_rate_pct=0.0,
    )
    if not bdc_ids:
        return [], empty_total

    # Per-agent accumulators
    leads_worked_by_agent: Dict[UUID, Set[UUID]] = defaultdict(set)
    calls_made_by_agent: Dict[UUID, int] = defaultdict(int)
    connected_calls_by_agent: Dict[UUID, int] = defaultdict(int)
    call_durations_by_agent: Dict[UUID, List[int]] = defaultdict(list)
    notes_by_agent: Dict[UUID, int] = defaultdict(int)
    touches_by_agent: Dict[UUID, int] = defaultdict(int)
    first_touch_by_agent_lead: Dict[tuple[UUID, UUID], datetime] = {}
    appts_by_agent: Dict[UUID, List[Appointment]] = defaultdict(list)

    store_ids = list(dict.fromkeys(pid for pid in (partner_store_ids or []) if pid))

    # Queries depend on mode:
    # - "cohort": all calls/activities/appts by these BDC agents on cohort_lead_ids (regardless of when the touch happened)
    # - "activity": all calls/activities/appts by these BDC agents with timestamp in [date_from, date_to]
    if mode == "cohort" and not cohort_lead_ids:
        calls: List[CallLog] = []
        activities: List[Activity] = []
        appointments: List[Appointment] = []
    else:
        # Calls
        call_conds = [CallLog.user_id.in_(bdc_ids)]
        if dealership_id:
            call_conds.append(or_(CallLog.dealership_id == dealership_id, CallLog.dealership_id.is_(None)))
        if mode == "cohort":
            call_conds.append(CallLog.lead_id.in_(cohort_lead_ids))
        else:
            if date_from is not None:
                call_conds.append(CallLog.started_at >= date_from)
            if date_to is not None:
                call_conds.append(CallLog.started_at <= date_to)
        calls = list((await db.execute(select(CallLog).where(and_(*call_conds)))).scalars().all())

        # Activities
        act_conds = [
            Activity.user_id.in_(bdc_ids),
            Activity.type.in_(WORK_ACTIVITY_TYPES),
            Activity.lead_id.isnot(None),
        ]
        if dealership_id:
            act_conds.append(or_(Activity.dealership_id == dealership_id, Activity.dealership_id.is_(None)))
        if mode == "cohort":
            act_conds.append(Activity.lead_id.in_(cohort_lead_ids))
        else:
            if date_from is not None:
                act_conds.append(Activity.created_at >= date_from)
            if date_to is not None:
                act_conds.append(Activity.created_at <= date_to)
        activities = list((await db.execute(select(Activity).where(and_(*act_conds)))).scalars().all())

        # Appointments scheduled by BDC agents
        appt_conds = [Appointment.scheduled_by.in_(bdc_ids)]
        if dealership_id:
            appt_conds.append(or_(Appointment.dealership_id == dealership_id, Appointment.dealership_id.is_(None)))
        if store_ids:
            appt_conds.append(Appointment.partner_store_id.in_(store_ids))
        if mode == "cohort":
            appt_conds.append(Appointment.lead_id.in_(cohort_lead_ids))
        else:
            if date_from is not None:
                appt_conds.append(Appointment.created_at >= date_from)
            if date_to is not None:
                appt_conds.append(Appointment.created_at <= date_to)
        appointments = list((await db.execute(select(Appointment).where(and_(*appt_conds)))).scalars().all())

    # Process calls
    for c in calls:
        uid = c.user_id
        if not uid:
            continue
        calls_made_by_agent[uid] += 1
        touches_by_agent[uid] += 1
        if c.status == CallStatus.COMPLETED and (c.duration_seconds or 0) >= 15:
            connected_calls_by_agent[uid] += 1
            call_durations_by_agent[uid].append(c.duration_seconds or 0)
        if c.lead_id:
            leads_worked_by_agent[uid].add(c.lead_id)
            key = (uid, c.lead_id)
            if c.started_at and (key not in first_touch_by_agent_lead or c.started_at < first_touch_by_agent_lead[key]):
                first_touch_by_agent_lead[key] = c.started_at

    # Process activities (avoid double-counting CALL_LOGGED in touches if call_logs already counted)
    for act in activities:
        uid = act.user_id
        if not uid or not act.lead_id:
            continue
        leads_worked_by_agent[uid].add(act.lead_id)
        if act.type == ActivityType.NOTE_ADDED:
            notes_by_agent[uid] += 1
            touches_by_agent[uid] += 1
        elif act.type != ActivityType.CALL_LOGGED:
            touches_by_agent[uid] += 1
        key = (uid, act.lead_id)
        if act.created_at and (key not in first_touch_by_agent_lead or act.created_at < first_touch_by_agent_lead[key]):
            first_touch_by_agent_lead[key] = act.created_at

    # Process appointments
    for a in appointments:
        uid = a.scheduled_by
        if not uid:
            continue
        appts_by_agent[uid].append(a)
        if a.lead_id:
            leads_worked_by_agent[uid].add(a.lead_id)

    # Load Lead details for all leads worked by any BDC agent (for stips, sold, created_at speed-to-lead)
    all_worked_ids: Set[UUID] = set()
    for s in leads_worked_by_agent.values():
        all_worked_ids.update(s)

    worked_leads_map: Dict[UUID, Lead] = dict(cohort_leads_by_id)
    missing_lead_ids = [lid for lid in all_worked_ids if lid not in worked_leads_map]
    if missing_lead_ids:
        ml_res = await db.execute(select(Lead).where(Lead.id.in_(missing_lead_ids)))
        for l in ml_res.scalars().all():
            worked_leads_map[l.id] = l

    # If a partner-store filter is active in activity mode, scope worked leads to those stores
    if store_ids and mode == "activity":
        store_id_set = set(store_ids)
        for uid in list(leads_worked_by_agent.keys()):
            leads_worked_by_agent[uid] = {
                lid
                for lid in leads_worked_by_agent[uid]
                if lid in worked_leads_map
                and (
                    worked_leads_map[lid].partner_store_id in store_id_set
                    or worked_leads_map[lid].sold_partner_store_id in store_id_set
                )
            }

    # Actual stip documents uploaded BY EACH USER for any worked lead (no cross-user credit)
    worked_lead_ids_list = list(worked_leads_map.keys())
    worked_customer_ids = {
        cid
        for lead in worked_leads_map.values()
        for cid in (lead.customer_id, lead.secondary_customer_id)
        if cid is not None
    }
    worked_leads_stip_by_user: Dict[UUID, Set[UUID]] = defaultdict(set)
    worked_customers_stip_by_user: Dict[UUID, Set[UUID]] = defaultdict(set)
    if worked_lead_ids_list and bdc_ids:
        wlsd_res = await db.execute(
            select(LeadStipDocument.uploaded_by, LeadStipDocument.lead_id)
            .where(
                LeadStipDocument.lead_id.in_(worked_lead_ids_list),
                LeadStipDocument.uploaded_by.in_(bdc_ids),
            )
            .distinct()
        )
        for uid, lid in wlsd_res.all():
            if uid and lid:
                worked_leads_stip_by_user[uid].add(lid)
    if worked_customer_ids and bdc_ids:
        wcsd_res = await db.execute(
            select(CustomerStipDocument.uploaded_by, CustomerStipDocument.customer_id)
            .where(
                CustomerStipDocument.customer_id.in_(worked_customer_ids),
                CustomerStipDocument.uploaded_by.in_(bdc_ids),
            )
            .distinct()
        )
        for uid, cid in wcsd_res.all():
            if uid and cid:
                worked_customers_stip_by_user[uid].add(cid)

    def _worked_lead_has_stip_doc(uid: UUID, lead: Lead) -> bool:
        user_lead_stips = worked_leads_stip_by_user.get(uid, set())
        user_cust_stips = worked_customers_stip_by_user.get(uid, set())
        return bool(
            lead.id in user_lead_stips
            or lead.customer_id in user_cust_stips
            or (lead.secondary_customer_id and lead.secondary_customer_id in user_cust_stips)
        )

    # Sold is strictly credited to the user who marked the lead Converted/Sold
    # (via STATUS_CHANGED to converted / outcome=sold, falling back to lead.assigned_to if no log exists).
    sold_by_agent: Dict[UUID, Set[UUID]] = defaultdict(set)
    if converted_lead_ids and bdc_ids:
        sold_ids = list(converted_lead_ids)
        bdc_id_set = set(bdc_ids)
        conv_act_res = await db.execute(
            select(Activity.lead_id, Activity.user_id, Activity.meta_data)
            .where(
                Activity.lead_id.in_(sold_ids),
                Activity.type == ActivityType.STATUS_CHANGED,
            )
            .order_by(Activity.created_at.asc())
        )
        last_conv_actor: Dict[UUID, Optional[UUID]] = {}
        for lid, uid, meta in conv_act_res.all():
            if not lid:
                continue
            m = meta if isinstance(meta, dict) else {}
            if _normalize_status_key(m.get("new_status")) == "converted" or _normalize_status_key(m.get("outcome")) == "sold":
                last_conv_actor[lid] = uid
        for lid in sold_ids:
            if lid in last_conv_actor:
                closer = last_conv_actor[lid]
                if closer and closer in bdc_id_set:
                    sold_by_agent[closer].add(lid)
            else:
                lead_obj = cohort_leads_by_id.get(lid)
                if lead_obj and lead_obj.assigned_to and lead_obj.assigned_to in bdc_id_set:
                    sold_by_agent[lead_obj.assigned_to].add(lid)

    # Build rows per agent
    rows: List[BdcAgentProductivityRow] = []
    team_worked_leads: Set[UUID] = set()
    team_calls = 0
    team_connected = 0
    team_durations: List[int] = []
    team_notes = 0
    team_touches = 0
    team_speeds: List[float] = []
    team_stips_leads: Set[UUID] = set()
    team_appts_scheduled = 0
    team_appts_arrived = 0
    team_appts_no_show = 0
    team_appts_cancelled = 0
    team_appts_rescheduled = 0
    team_sold_leads: Set[UUID] = set()

    for u in bdc_users:
        uid = u.id
        worked_set = leads_worked_by_agent.get(uid, set())
        worked_n = len(worked_set)
        calls_n = calls_made_by_agent.get(uid, 0)
        conn_n = connected_calls_by_agent.get(uid, 0)
        durs = call_durations_by_agent.get(uid, [])
        avg_dur = round(sum(durs) / len(durs), 1) if durs else 0.0
        notes_n = notes_by_agent.get(uid, 0)
        touches_n = touches_by_agent.get(uid, 0)
        avg_touches = round(touches_n / worked_n, 2) if worked_n > 0 else 0.0

        # Speed to lead for this agent's worked leads
        agent_speeds: List[float] = []
        stips_n = 0
        agent_sold = sold_by_agent.get(uid, set())
        sold_n = len(agent_sold)
        team_sold_leads.update(agent_sold)
        for lid in worked_set:
            lead = worked_leads_map.get(lid)
            if not lead:
                continue
            if _worked_lead_has_stip_doc(uid, lead):
                stips_n += 1
                team_stips_leads.add(lid)
            ft = first_touch_by_agent_lead.get((uid, lid))
            if ft and lead.created_at and ft >= lead.created_at:
                diff_min = (ft - lead.created_at).total_seconds() / 60.0
                if 0 <= diff_min <= 43200:
                    agent_speeds.append(diff_min)
                    team_speeds.append(diff_min)

        agent_appts = appts_by_agent.get(uid, [])
        appts_sched = len(agent_appts)
        appts_arrived = sum(1 for a in agent_appts if a.status in APPT_SHOWED_STATUSES)
        appts_ns = sum(1 for a in agent_appts if a.status == AppointmentStatus.NO_SHOW)
        appts_canc = sum(1 for a in agent_appts if a.status == AppointmentStatus.CANCELLED)
        appts_resch = sum(1 for a in agent_appts if a.status == AppointmentStatus.RESCHEDULED)
        appts_denom = max(0, appts_sched - appts_canc - appts_resch)
        appt_distinct_leads = len({a.lead_id for a in agent_appts if a.lead_id and a.status in APPT_SET_STATUSES})

        full_name = f"{u.first_name or ''} {u.last_name or ''}".strip() or (u.email or "Team Member")
        rows.append(
            BdcAgentProductivityRow(
                user_id=str(uid),
                user_name=full_name,
                email=u.email,
                role=ROLE_LABELS.get(u.role, u.role.value.replace("_", " ").title() if u.role else None),
                leads_worked=worked_n,
                calls_made=calls_n,
                connected_calls=conn_n,
                connect_rate_pct=_pct(conn_n, calls_n),
                avg_call_duration_seconds=avg_dur,
                notes_added=notes_n,
                touches_total=touches_n,
                avg_touches_per_lead=avg_touches,
                median_speed_to_lead_minutes=round(median(agent_speeds), 1) if agent_speeds else None,
                stips_leads=stips_n,
                appts_scheduled=appts_sched,
                appt_set_rate_pct=_pct(appt_distinct_leads, worked_n),
                appts_arrived=appts_arrived,
                show_rate_pct=_pct(appts_arrived, appts_denom),
                appts_no_show=appts_ns,
                no_show_rate_pct=_pct(appts_ns, appts_denom),
                appts_cancelled=appts_canc,
                sold_leads=sold_n,
                sold_rate_pct=_pct(sold_n, worked_n),
            )
        )

        team_worked_leads.update(worked_set)
        team_calls += calls_n
        team_connected += conn_n
        team_durations.extend(durs)
        team_notes += notes_n
        team_touches += touches_n
        team_appts_scheduled += appts_sched
        team_appts_arrived += appts_arrived
        team_appts_no_show += appts_ns
        team_appts_cancelled += appts_canc
        team_appts_rescheduled += appts_resch

    rows.sort(key=lambda r: (-r.leads_worked, -r.calls_made, r.user_name.lower()))

    team_worked_n = len(team_worked_leads)
    team_appts_denom = max(0, team_appts_scheduled - team_appts_cancelled - team_appts_rescheduled)
    totals = BdcAgentProductivityRow(
        user_id="total",
        user_name="Team Total",
        email=None,
        role=None,
        leads_worked=team_worked_n,
        calls_made=team_calls,
        connected_calls=team_connected,
        connect_rate_pct=_pct(team_connected, team_calls),
        avg_call_duration_seconds=round(sum(team_durations) / len(team_durations), 1) if team_durations else 0.0,
        notes_added=team_notes,
        touches_total=team_touches,
        avg_touches_per_lead=round(team_touches / team_worked_n, 2) if team_worked_n > 0 else 0.0,
        median_speed_to_lead_minutes=round(median(team_speeds), 1) if team_speeds else None,
        stips_leads=len(team_stips_leads),
        appts_scheduled=team_appts_scheduled,
        appt_set_rate_pct=_pct(team_appts_scheduled, team_worked_n),
        appts_arrived=team_appts_arrived,
        show_rate_pct=_pct(team_appts_arrived, team_appts_denom),
        appts_no_show=team_appts_no_show,
        no_show_rate_pct=_pct(team_appts_no_show, team_appts_denom),
        appts_cancelled=team_appts_cancelled,
        sold_leads=len(team_sold_leads),
        sold_rate_pct=_pct(len(team_sold_leads), team_worked_n),
    )
    return rows, totals
