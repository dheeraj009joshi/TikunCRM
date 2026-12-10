"""
Campaigns Analysis & Strictly Read-Only Meta Sync Endpoints.

Combines Meta Marketing API delivery metrics (Spend USD, Impressions, Reach,
Frequency, Clicks, CTR, CPC, CPM, Meta Leads, Ads/Video Creatives, Ad Sets,
and auto-synced Publications/Change Logs) with TikunCRM's real dealership funnel
(CRM Leads, Worked, Interested, Stips, Appointments, Show Rate, Sold Cars,
Cost/Appt, Cost/Sale).
"""
from __future__ import annotations

import logging
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.core.access_scope import resolve_report_dealership_id
from app.core.config import settings
from app.core.permissions import UserRole
from app.db.database import get_db
from app.models.campaign_extensions import CampaignSpendEntry, MetaAdCreative
from app.models.campaign_mapping import CampaignMapping
from app.models.dealership import Dealership
from app.models.user import User
from app.services.lead_cohort_analytics_service import (
    CampaignMatrixRow,
    _infer_brand_category,
    build_lead_cohort_analysis,
)
from app.services.meta_insights_sync_service import sync_meta_ads_readonly
from app.utils.timezone import (
    DEFAULT_DEALERSHIP_TIMEZONE,
    day_bounds_utc,
    local_today,
    resolve_dealership_timezone,
)

logger = logging.getLogger(__name__)
router = APIRouter()

_VIEWER_ROLES = {UserRole.SUPER_ADMIN, UserRole.DEALERSHIP_OWNER, UserRole.DEALERSHIP_ADMIN, UserRole.BDC}


def _require_viewer(user: User) -> User:
    if user.role not in _VIEWER_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to view Campaigns Analysis")
    return user


class MetaAdAccountSummary(BaseModel):
    ad_account_id: str
    name: str
    campaigns_count: int = 0
    active_count: int = 0
    spend_usd: float = 0.0


class DailyMetricPoint(BaseModel):
    date: str
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0


class EnrichedCampaignRow(CampaignMatrixRow):
    meta_campaign_id: Optional[str] = None
    meta_ad_account_id: Optional[str] = None
    meta_ad_account_name: Optional[str] = None
    meta_status: Optional[str] = None
    meta_last_synced_at: Optional[datetime] = None
    impressions: int = 0
    reach: int = 0
    frequency: Optional[float] = None
    clicks: int = 0
    ctr: Optional[float] = None
    cpc: Optional[float] = None
    cpm: Optional[float] = None
    meta_leads: int = 0
    meta_cpl: Optional[float] = None
    creatives_count: int = 0
    video_creatives_count: int = 0
    daily_series: List[DailyMetricPoint] = Field(default_factory=list)


class VideoAssetDailyPoint(BaseModel):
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


class VideoAssetResponse(BaseModel):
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
    daily: List[VideoAssetDailyPoint] = Field(default_factory=list)


class PlacementDailyPoint(BaseModel):
    date: str
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0


class PlacementResponse(BaseModel):
    key: str
    label: str
    publisher_platform: Optional[str] = None
    platform_position: Optional[str] = None
    spend_usd: float = 0.0
    impressions: int = 0
    clicks: int = 0
    meta_leads: int = 0
    daily: List[PlacementDailyPoint] = Field(default_factory=list)


class CreativeItemResponse(BaseModel):
    id: str
    meta_ad_id: str
    ad_name: str
    status: Optional[str] = None
    effective_status: Optional[str] = None
    campaign_mapping_id: Optional[str] = None
    campaign_name: Optional[str] = None
    brand_category: str = "General"
    meta_ad_account_id: str
    meta_ad_account_name: Optional[str] = None
    meta_adset_id: Optional[str] = None
    meta_adset_name: Optional[str] = None
    headline: Optional[str] = None
    primary_text: Optional[str] = None
    description: Optional[str] = None
    call_to_action: Optional[str] = None
    thumbnail_url: Optional[str] = None
    image_url: Optional[str] = None
    video_id: Optional[str] = None
    video_url: Optional[str] = None
    is_video: bool = False
    targeting_summary: Optional[str] = None
    targeting_detail: Dict[str, Any] = Field(default_factory=dict)
    audience_size_lower: Optional[int] = None
    audience_size_upper: Optional[int] = None
    adset_daily_budget_usd: Optional[float] = None
    spend_usd: float = 0.0
    impressions: int = 0
    reach: int = 0
    clicks: int = 0
    ctr: Optional[float] = None
    cpc: Optional[float] = None
    cpm: Optional[float] = None
    meta_leads: int = 0
    meta_cpl: Optional[float] = None
    video_plays_3s: int = 0
    thru_plays: int = 0
    avg_watch_seconds: Optional[float] = None
    quality_ranking: Optional[str] = None
    engagement_rate_ranking: Optional[str] = None
    conversion_rate_ranking: Optional[str] = None
    meta_updated_time: Optional[datetime] = None
    last_synced_at: Optional[datetime] = None
    videos: List[VideoAssetResponse] = Field(default_factory=list)
    placements: List[PlacementResponse] = Field(default_factory=list)


class AdSetSummaryResponse(BaseModel):
    meta_adset_id: str
    adset_name: str
    campaign_mapping_id: Optional[str] = None
    campaign_name: Optional[str] = None
    brand_category: str = "General"
    meta_ad_account_id: str
    meta_ad_account_name: Optional[str] = None
    targeting_summary: Optional[str] = None
    daily_budget_usd: Optional[float] = None
    ads_count: int = 0
    active_ads_count: int = 0
    video_ads_count: int = 0
    spend_usd: float = 0.0
    impressions: int = 0
    reach: int = 0
    clicks: int = 0
    ctr: Optional[float] = None
    meta_leads: int = 0
    meta_cpl: Optional[float] = None


class CampaignsAnalysisKPIs(BaseModel):
    total_spend_usd: float = 0.0
    spend_estimated_any: bool = False
    impressions: int = 0
    reach: int = 0
    clicks: int = 0
    ctr: Optional[float] = None
    cpc: Optional[float] = None
    cpm: Optional[float] = None
    meta_leads: int = 0
    crm_leads: int = 0
    blended_cpl: Optional[float] = None
    worked: int = 0
    interested: int = 0
    stips: int = 0
    appt_set: int = 0
    showed_up: int = 0
    show_rate_pct: float = 0.0
    cost_per_show: Optional[float] = None
    sold: int = 0
    cost_per_sale: Optional[float] = None


class CampaignsAnalysisResponse(BaseModel):
    meta_configured: bool = False
    last_synced_at: Optional[datetime] = None
    display_currency: str = "USD"
    currency_symbol: str = "$"
    fx_rate_from_usd: float = 1.0
    metrics_sync_enabled: bool = True
    leads_sync_enabled: bool = True
    leads_last_synced_at: Optional[str] = None
    date_from: Optional[date] = None
    date_to: Optional[date] = None
    ad_accounts: List[MetaAdAccountSummary] = Field(default_factory=list)
    available_brands: List[str] = Field(default_factory=list)
    kpis: CampaignsAnalysisKPIs
    campaigns: List[EnrichedCampaignRow] = Field(default_factory=list)
    creatives: List[CreativeItemResponse] = Field(default_factory=list)
    ad_sets: List[AdSetSummaryResponse] = Field(default_factory=list)


class CampaignSettingsResponse(BaseModel):
    display_currency: str = "USD"
    currency_symbol: str = "$"
    fx_rate_from_usd: float = 1.0
    supported_currencies: List[Dict[str, Any]] = Field(default_factory=list)
    metrics_sync_enabled: bool = True
    leads_sync_enabled: bool = True
    metrics_last_synced_at: Optional[str] = None
    metrics_last_status: Optional[str] = None
    leads_last_synced_at: Optional[str] = None
    leads_last_status: Optional[str] = None
    meta_configured: bool = False
    ad_account_ids: List[str] = Field(default_factory=list)
    pages_connected: List[Dict[str, str]] = Field(default_factory=list)
    webhook_url: str = ""
    verify_token: str = ""
    metrics_interval_minutes: int = 15
    leads_poll_interval_minutes: int = 3


class CampaignSettingsUpdate(BaseModel):
    display_currency: Optional[str] = None
    metrics_sync_enabled: Optional[bool] = None
    leads_sync_enabled: Optional[bool] = None


@router.get("/analysis", response_model=CampaignsAnalysisResponse)
async def get_campaigns_analysis(
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    include_returning: bool = Query(True),
    dealership_id: Optional[UUID] = Query(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
):
    """Unified Meta Ads + CRM Campaigns Analysis payload."""
    _require_viewer(current_user)
    scoped_dealership_id = await resolve_report_dealership_id(db, current_user, dealership_id)

    # CRM day bounds follow the dealership timezone (same clock as Leads Analysis).
    dealer_tz_name = DEFAULT_DEALERSHIP_TIMEZONE
    if scoped_dealership_id:
        tz_row = (
            await db.execute(select(Dealership.timezone).where(Dealership.id == scoped_dealership_id))
        ).scalar_one_or_none()
        dealer_tz_name = resolve_dealership_timezone(tz_row)

    eff_to = date_to or local_today(dealer_tz_name)
    eff_from = date_from or (eff_to - timedelta(days=29))
    eff_from_dt, _ = day_bounds_utc(eff_from, dealer_tz_name)
    _, eff_to_dt = day_bounds_utc(eff_to, dealer_tz_name)

    # 1. Reuse existing cohort engine for CRM funnel, Publications & Changes
    cohort = await build_lead_cohort_analysis(
        db=db,
        dealership_id=scoped_dealership_id,
        date_from=eff_from_dt,
        date_to=eff_to_dt,
        include_returning=include_returning,
        analytics_timezone=dealer_tz_name,
    )

    # 2. Load Meta metadata on CampaignMappings
    cm_rows = (await db.execute(select(CampaignMapping))).scalars().all()
    cm_by_id: Dict[UUID, CampaignMapping] = {m.id: m for m in cm_rows}

    last_synced_at: Optional[datetime] = None
    for m in cm_rows:
        if m.meta_last_synced_at and (last_synced_at is None or m.meta_last_synced_at > last_synced_at):
            last_synced_at = m.meta_last_synced_at

    # 3. Load Meta daily metrics from campaign_spend_entries in [eff_from, eff_to]
    spend_rows = (
        await db.execute(
            select(CampaignSpendEntry)
            .where(
                and_(
                    CampaignSpendEntry.spend_date >= eff_from,
                    CampaignSpendEntry.spend_date <= eff_to,
                )
            )
            .order_by(CampaignSpendEntry.spend_date.asc())
        )
    ).scalars().all()

    meta_agg: Dict[UUID, Dict[str, Any]] = defaultdict(
        lambda: {
            "spend_usd": 0.0,
            "impressions": 0,
            "reach": 0,
            "clicks": 0,
            "meta_leads": 0,
            "freq_sum": 0.0,
            "freq_cnt": 0,
            "has_meta_api": False,
            "daily": defaultdict(lambda: {"spend_usd": 0.0, "impressions": 0, "clicks": 0, "meta_leads": 0}),
        }
    )
    for sp in spend_rows:
        # Campaigns Analysis spend is Meta's own daily delivery. A paused
        # campaign with no Meta row in this range must not be filled from budget.
        if sp.source != "meta_api":
            continue
        agg = meta_agg[sp.campaign_mapping_id]
        agg["has_meta_api"] = True
        amt = float(sp.amount or 0)
        impr = int(sp.impressions or 0)
        reach = int(sp.reach or 0)
        clicks = int(sp.clicks or 0)
        m_leads = int(sp.meta_leads or 0)
        agg["spend_usd"] += amt
        agg["impressions"] += impr
        agg["reach"] += reach
        agg["clicks"] += clicks
        agg["meta_leads"] += m_leads
        if sp.frequency is not None:
            agg["freq_sum"] += float(sp.frequency)
            agg["freq_cnt"] += 1
        dkey = sp.spend_date.isoformat()
        agg["daily"][dkey]["spend_usd"] += amt
        agg["daily"][dkey]["impressions"] += impr
        agg["daily"][dkey]["clicks"] += clicks
        agg["daily"][dkey]["meta_leads"] += m_leads

    def _sum_creative_daily(cr: MetaAdCreative) -> Dict[str, Any]:
        """Sum daily_metrics for the selected analytics range (MTD / this month / custom)."""
        daily = cr.daily_metrics or {}
        if daily:
            sp = impr = reach = clicks = leads = v3s = thru = 0.0
            watch_weighted = 0.0
            watch_weight = 0
            matched = False
            for day_key, vals in daily.items():
                try:
                    d = date.fromisoformat(str(day_key)[:10])
                except Exception:
                    continue
                if d < eff_from or d > eff_to:
                    continue
                matched = True
                vals = vals or {}
                sp += float(vals.get("spend_usd") or 0)
                impr += int(vals.get("impressions") or 0)
                reach += int(vals.get("reach") or 0)
                clicks += int(vals.get("clicks") or 0)
                leads += int(vals.get("meta_leads") or 0)
                day_v3s = int(vals.get("video_plays_3s") or 0)
                v3s += day_v3s
                thru += int(vals.get("thru_plays") or 0)
                if vals.get("avg_watch_seconds") is not None and day_v3s > 0:
                    watch_weighted += float(vals.get("avg_watch_seconds") or 0) * day_v3s
                    watch_weight += day_v3s
            if matched or daily:
                ctr = round((clicks / impr) * 100, 4) if impr > 0 else None
                cpc = round(sp / clicks, 4) if clicks > 0 else None
                cpm = round((sp / impr) * 1000, 4) if impr > 0 else None
                return {
                    "spend_usd": round(sp, 2),
                    "impressions": int(impr),
                    "reach": int(reach),
                    "clicks": int(clicks),
                    "meta_leads": int(leads),
                    "video_plays_3s": int(v3s),
                    "thru_plays": int(thru),
                    "avg_watch_seconds": round(watch_weighted / watch_weight, 1) if watch_weight else None,
                    "ctr": ctr,
                    "cpc": cpc,
                    "cpm": cpm,
                }
        # No daily rows yet (pre-migration) — do NOT fall back to stale rollup window
        return {
            "spend_usd": 0.0,
            "impressions": 0,
            "reach": 0,
            "clicks": 0,
            "meta_leads": 0,
            "video_plays_3s": 0,
            "thru_plays": 0,
            "avg_watch_seconds": None,
            "ctr": None,
            "cpc": None,
            "cpm": None,
        }

    # 4. Load synced Meta Ads & Video Creatives (metrics scoped to selected date range)
    creatives_db = (
        await db.execute(
            select(MetaAdCreative).order_by(MetaAdCreative.spend_usd.desc(), MetaAdCreative.ad_name.asc())
        )
    ).scalars().all()

    creatives_count_by_cm: Dict[UUID, int] = defaultdict(int)
    video_count_by_cm: Dict[UUID, int] = defaultdict(int)
    creatives_out: List[CreativeItemResponse] = []
    adset_buckets: Dict[str, Dict[str, Any]] = {}

    for cr in creatives_db:
        cm = cm_by_id.get(cr.campaign_mapping_id) if cr.campaign_mapping_id else None
        cname = cm.display_name if cm else (cr.meta_campaign_name or "Unlinked Meta Campaign")
        bcat = _infer_brand_category(cname)
        if cr.campaign_mapping_id:
            creatives_count_by_cm[cr.campaign_mapping_id] += 1

        metrics = _sum_creative_daily(cr)
        videos_out: List[VideoAssetResponse] = []
        for slot in (cr.video_assets or {}).values():
            if not isinstance(slot, dict):
                continue
            daily_pts_v: List[VideoAssetDailyPoint] = []
            sp_v = impr_v = clicks_v = leads_v = 0
            p3 = p25 = p50 = p75 = p100 = 0
            for day_key, vals in (slot.get("daily") or {}).items():
                try:
                    d = date.fromisoformat(str(day_key)[:10])
                except Exception:
                    continue
                if d < eff_from or d > eff_to:
                    continue
                vals = vals or {}
                spend_d = float(vals.get("spend_usd") or 0)
                impr_d = int(vals.get("impressions") or 0)
                clicks_d = int(vals.get("clicks") or 0)
                leads_d = int(vals.get("meta_leads") or 0)
                p3_d = int(vals.get("plays_3s") or 0)
                p25_d = int(vals.get("plays_p25") or 0)
                p50_d = int(vals.get("plays_p50") or 0)
                p75_d = int(vals.get("plays_p75") or 0)
                p100_d = int(vals.get("plays_p100") or 0)
                sp_v += spend_d
                impr_v += impr_d
                clicks_v += clicks_d
                leads_v += leads_d
                p3 += p3_d
                p25 += p25_d
                p50 += p50_d
                p75 += p75_d
                p100 += p100_d
                daily_pts_v.append(
                    VideoAssetDailyPoint(
                        date=d.isoformat(),
                        spend_usd=round(spend_d, 2),
                        impressions=impr_d,
                        clicks=clicks_d,
                        meta_leads=leads_d,
                        plays_3s=p3_d,
                        plays_p25=p25_d,
                        plays_p50=p50_d,
                        plays_p75=p75_d,
                        plays_p100=p100_d,
                    )
                )
            if not daily_pts_v:
                continue
            daily_pts_v.sort(key=lambda p: p.date)
            videos_out.append(
                VideoAssetResponse(
                    video_id=str(slot.get("video_id") or ""),
                    video_name=str(slot.get("video_name") or slot.get("video_id") or "Video"),
                    thumbnail_url=slot.get("thumbnail_url"),
                    video_url=slot.get("video_url"),
                    spend_usd=round(sp_v, 2),
                    impressions=impr_v,
                    clicks=clicks_v,
                    meta_leads=leads_v,
                    plays_3s=p3,
                    plays_p25=p25,
                    plays_p50=p50,
                    plays_p75=p75,
                    plays_p100=p100,
                    daily=daily_pts_v,
                )
            )
        placements_out: List[PlacementResponse] = []
        for key, slot in (cr.placement_metrics or {}).items():
            if not isinstance(slot, dict):
                continue
            daily_pts_p: List[PlacementDailyPoint] = []
            sp_p = impr_p = clicks_p = leads_p = 0
            for day_key, vals in (slot.get("daily") or {}).items():
                try:
                    d = date.fromisoformat(str(day_key)[:10])
                except Exception:
                    continue
                if d < eff_from or d > eff_to:
                    continue
                vals = vals or {}
                spend_d = float(vals.get("spend_usd") or 0)
                impr_d = int(vals.get("impressions") or 0)
                clicks_d = int(vals.get("clicks") or 0)
                leads_d = int(vals.get("meta_leads") or 0)
                sp_p += spend_d
                impr_p += impr_d
                clicks_p += clicks_d
                leads_p += leads_d
                daily_pts_p.append(
                    PlacementDailyPoint(
                        date=d.isoformat(),
                        spend_usd=round(spend_d, 2),
                        impressions=impr_d,
                        clicks=clicks_d,
                        meta_leads=leads_d,
                    )
                )
            if not daily_pts_p:
                continue
            daily_pts_p.sort(key=lambda p: p.date)
            placements_out.append(
                PlacementResponse(
                    key=str(key),
                    label=str(slot.get("label") or key),
                    publisher_platform=slot.get("publisher_platform"),
                    platform_position=slot.get("platform_position"),
                    spend_usd=round(sp_p, 2),
                    impressions=impr_p,
                    clicks=clicks_p,
                    meta_leads=leads_p,
                    daily=daily_pts_p,
                )
            )
        placements_out.sort(key=lambda p: p.spend_usd, reverse=True)
        videos_out.sort(key=lambda v: v.spend_usd, reverse=True)
        if cr.campaign_mapping_id:
            if videos_out:
                video_count_by_cm[cr.campaign_mapping_id] += len(videos_out)
            elif cr.is_video:
                video_count_by_cm[cr.campaign_mapping_id] += 1
        sp_u = float(metrics["spend_usd"])
        m_l = int(metrics["meta_leads"])
        m_cpl = round(sp_u / m_l, 2) if (sp_u > 0 and m_l > 0) else None
        creatives_out.append(
            CreativeItemResponse(
                id=str(cr.id),
                meta_ad_id=cr.meta_ad_id,
                ad_name=cr.ad_name,
                status=cr.status,
                effective_status=cr.effective_status,
                campaign_mapping_id=str(cr.campaign_mapping_id) if cr.campaign_mapping_id else None,
                campaign_name=cname,
                brand_category=bcat,
                meta_ad_account_id=cr.meta_ad_account_id,
                meta_ad_account_name=cr.meta_ad_account_name,
                meta_adset_id=cr.meta_adset_id,
                meta_adset_name=cr.meta_adset_name,
                headline=cr.headline,
                primary_text=cr.primary_text,
                description=cr.description,
                call_to_action=cr.call_to_action,
                thumbnail_url=cr.thumbnail_url,
                image_url=cr.image_url,
                video_id=cr.video_id,
                video_url=cr.video_url,
                is_video=bool(cr.is_video),
                targeting_summary=cr.targeting_summary,
                targeting_detail=cr.targeting_detail if isinstance(cr.targeting_detail, dict) else {},
                audience_size_lower=cr.audience_size_lower,
                audience_size_upper=cr.audience_size_upper,
                adset_daily_budget_usd=float(cr.adset_daily_budget_usd) if cr.adset_daily_budget_usd is not None else None,
                spend_usd=round(sp_u, 2),
                impressions=int(metrics["impressions"]),
                reach=int(metrics["reach"]),
                clicks=int(metrics["clicks"]),
                ctr=metrics["ctr"],
                cpc=metrics["cpc"],
                cpm=metrics["cpm"],
                meta_leads=m_l,
                meta_cpl=m_cpl,
                video_plays_3s=int(metrics["video_plays_3s"]),
                thru_plays=int(metrics.get("thru_plays") or 0),
                avg_watch_seconds=metrics.get("avg_watch_seconds"),
                quality_ranking=cr.quality_ranking,
                engagement_rate_ranking=cr.engagement_rate_ranking,
                conversion_rate_ranking=cr.conversion_rate_ranking,
                meta_updated_time=cr.meta_updated_time,
                last_synced_at=cr.last_synced_at,
                videos=videos_out,
                placements=placements_out,
            )
        )

        # Aggregate Ad Sets
        if cr.meta_adset_id:
            ab = adset_buckets.get(cr.meta_adset_id)
            if ab is None:
                ab = {
                    "meta_adset_id": cr.meta_adset_id,
                    "adset_name": cr.meta_adset_name or cr.meta_adset_id,
                    "campaign_mapping_id": str(cr.campaign_mapping_id) if cr.campaign_mapping_id else None,
                    "campaign_name": cname,
                    "brand_category": bcat,
                    "meta_ad_account_id": cr.meta_ad_account_id,
                    "meta_ad_account_name": cr.meta_ad_account_name,
                    "targeting_summary": cr.targeting_summary,
                    "daily_budget_usd": float(cr.adset_daily_budget_usd) if cr.adset_daily_budget_usd is not None else None,
                    "ads_count": 0,
                    "active_ads_count": 0,
                    "video_ads_count": 0,
                    "spend_usd": 0.0,
                    "impressions": 0,
                    "reach": 0,
                    "clicks": 0,
                    "meta_leads": 0,
                }
                adset_buckets[cr.meta_adset_id] = ab
            ab["ads_count"] += 1
            if (cr.effective_status or cr.status or "").upper() == "ACTIVE":
                ab["active_ads_count"] += 1
            if cr.is_video:
                ab["video_ads_count"] += 1
            ab["spend_usd"] += sp_u
            ab["impressions"] += int(metrics["impressions"])
            ab["reach"] += int(metrics["reach"])
            ab["clicks"] += int(metrics["clicks"])
            ab["meta_leads"] += m_l

    ad_sets_out: List[AdSetSummaryResponse] = []
    for ab in sorted(adset_buckets.values(), key=lambda x: -x["spend_usd"]):
        im = ab["impressions"]
        cl = ab["clicks"]
        sp_u = ab["spend_usd"]
        ml = ab["meta_leads"]
        ad_sets_out.append(
            AdSetSummaryResponse(
                **{
                    **ab,
                    "spend_usd": round(sp_u, 2),
                    "ctr": round((cl / im) * 100.0, 2) if im > 0 else None,
                    "meta_cpl": round(sp_u / ml, 2) if (sp_u > 0 and ml > 0) else None,
                }
            )
        )

    # 5. Enrich CampaignMatrixRows with Meta delivery metrics & daily series
    enriched_campaigns: List[EnrichedCampaignRow] = []
    acct_map: Dict[str, MetaAdAccountSummary] = {}

    kpi_spend = 0.0
    kpi_est_any = False
    kpi_impr = 0
    kpi_reach = 0
    kpi_clicks = 0
    kpi_meta_leads = 0
    kpi_crm_leads = 0
    kpi_worked = 0
    kpi_interested = 0
    kpi_stips = 0
    kpi_appt = 0
    kpi_show = 0
    kpi_sold = 0

    for c in cohort.campaigns:
        cm_uuid = UUID(c.campaign_mapping_id) if c.campaign_mapping_id else None
        cm = cm_by_id.get(cm_uuid) if cm_uuid else None
        ma = meta_agg.get(cm_uuid) if cm_uuid else None

        impr = ma["impressions"] if ma else 0
        reach = ma["reach"] if ma else 0
        clicks = ma["clicks"] if ma else 0
        m_leads = ma["meta_leads"] if ma else 0
        freq = round(ma["freq_sum"] / ma["freq_cnt"], 2) if (ma and ma["freq_cnt"] > 0) else None
        # Use exact Meta spend over [eff_from, eff_to] whenever synced spend rows exist
        # (prevents UTC date-shift from pulling an extra day from cohort spend calculation)
        if ma is not None and (ma["spend_usd"] > 0 or ma["impressions"] > 0):
            spend_val = round(ma["spend_usd"], 2)
            spend_est = False
        else:
            # No Meta delivery in this range. Do not invent spend from the daily budget.
            spend_val = 0.0
            spend_est = False
        ctr_val = round((clicks / impr) * 100.0, 2) if impr > 0 else None
        cpc_val = round(spend_val / clicks, 2) if (spend_val > 0 and clicks > 0) else None
        cpm_val = round((spend_val / impr) * 1000.0, 2) if (spend_val > 0 and impr > 0) else None
        meta_cpl_val = round(spend_val / m_leads, 2) if (spend_val > 0 and m_leads > 0) else None

        daily_pts: List[DailyMetricPoint] = []
        if ma and ma["daily"]:
            for dkey in sorted(ma["daily"].keys()):
                dv = ma["daily"][dkey]
                daily_pts.append(
                    DailyMetricPoint(
                        date=dkey,
                        spend_usd=round(dv["spend_usd"], 2),
                        impressions=dv["impressions"],
                        clicks=dv["clicks"],
                        meta_leads=dv["meta_leads"],
                    )
                )

        row_dict = c.model_dump()
        # CampaignMatrixRow already includes delivery/daily fields — mutate the
        # dump in place so EnrichedCampaignRow never gets duplicate kwargs.
        if cm and (cm.meta_status or "").strip():
            row_dict["is_active"] = (cm.meta_status or "").strip().upper() == "ACTIVE"
            row_dict["meta_status"] = cm.meta_status
        row_dict["total_spend"] = spend_val
        row_dict["spend_estimated"] = spend_est
        row_dict["cpl"] = round(spend_val / c.leads, 2) if (spend_val > 0 and c.leads > 0) else None
        row_dict["cost_per_appt"] = round(spend_val / c.appt_set, 2) if (spend_val > 0 and c.appt_set > 0) else None
        row_dict["cost_per_sale"] = round(spend_val / c.converted, 2) if (spend_val > 0 and c.converted > 0) else None
        row_dict["impressions"] = impr
        row_dict["reach"] = reach
        row_dict["clicks"] = clicks
        row_dict["meta_leads"] = m_leads
        row_dict["meta_cpl"] = meta_cpl_val
        row_dict["meta_campaign_id"] = cm.meta_campaign_id if cm else None
        row_dict["meta_ad_account_id"] = cm.meta_ad_account_id if cm else None
        row_dict["meta_ad_account_name"] = cm.meta_ad_account_name if cm else None
        row_dict["meta_last_synced_at"] = cm.meta_last_synced_at if cm else None
        row_dict["frequency"] = freq
        row_dict["ctr"] = ctr_val
        row_dict["cpc"] = cpc_val
        row_dict["cpm"] = cpm_val
        row_dict["creatives_count"] = creatives_count_by_cm.get(cm_uuid, 0) if cm_uuid else 0
        row_dict["video_creatives_count"] = video_count_by_cm.get(cm_uuid, 0) if cm_uuid else 0
        row_dict["daily_series"] = daily_pts
        enriched = EnrichedCampaignRow(**row_dict)
        enriched_campaigns.append(enriched)

        kpi_spend += spend_val
        if spend_est and spend_val > 0:
            kpi_est_any = True
        kpi_impr += impr
        kpi_reach += reach
        kpi_clicks += clicks
        kpi_meta_leads += m_leads
        kpi_crm_leads += c.leads
        kpi_worked += c.worked
        kpi_interested += c.interested
        kpi_stips += c.stips
        kpi_appt += c.appt_set
        kpi_show += c.showed_up
        kpi_sold += c.converted

        if cm and cm.meta_ad_account_id:
            a_sum = acct_map.get(cm.meta_ad_account_id)
            if a_sum is None:
                a_sum = MetaAdAccountSummary(
                    ad_account_id=cm.meta_ad_account_id,
                    name=cm.meta_ad_account_name or cm.meta_ad_account_id,
                )
                acct_map[cm.meta_ad_account_id] = a_sum
            a_sum.campaigns_count += 1
            if row_dict["is_active"]:
                a_sum.active_count += 1
            a_sum.spend_usd = round(a_sum.spend_usd + spend_val, 2)

    kpis = CampaignsAnalysisKPIs(
        total_spend_usd=round(kpi_spend, 2),
        spend_estimated_any=kpi_est_any,
        impressions=kpi_impr,
        reach=kpi_reach,
        clicks=kpi_clicks,
        ctr=round((kpi_clicks / kpi_impr) * 100.0, 2) if kpi_impr > 0 else None,
        cpc=round(kpi_spend / kpi_clicks, 2) if (kpi_spend > 0 and kpi_clicks > 0) else None,
        cpm=round((kpi_spend / kpi_impr) * 1000.0, 2) if (kpi_spend > 0 and kpi_impr > 0) else None,
        meta_leads=kpi_meta_leads,
        crm_leads=kpi_crm_leads,
        blended_cpl=round(kpi_spend / kpi_crm_leads, 2) if (kpi_spend > 0 and kpi_crm_leads > 0) else None,
        worked=kpi_worked,
        interested=kpi_interested,
        stips=kpi_stips,
        appt_set=kpi_appt,
        showed_up=kpi_show,
        show_rate_pct=round((kpi_show / kpi_appt) * 100.0, 1) if kpi_appt > 0 else 0.0,
        cost_per_show=round(kpi_spend / kpi_show, 2) if (kpi_spend > 0 and kpi_show > 0) else None,
        sold=kpi_sold,
        cost_per_sale=round(kpi_spend / kpi_sold, 2) if (kpi_spend > 0 and kpi_sold > 0) else None,
    )

    meta_configured = bool((settings.meta_access_token or "").strip() and settings.meta_ad_account_ids_list)
    from app.services.campaign_settings_service import get_campaign_settings
    camp_cfg = await get_campaign_settings(db)

    return CampaignsAnalysisResponse(
        meta_configured=meta_configured,
        last_synced_at=last_synced_at,
        display_currency=camp_cfg["display_currency"],
        currency_symbol=camp_cfg["currency_symbol"],
        fx_rate_from_usd=camp_cfg["fx_rate_from_usd"],
        metrics_sync_enabled=camp_cfg["metrics_sync_enabled"],
        leads_sync_enabled=camp_cfg["leads_sync_enabled"],
        leads_last_synced_at=camp_cfg["leads_last_synced_at"],
        date_from=eff_from,
        date_to=eff_to,
        ad_accounts=sorted(acct_map.values(), key=lambda a: a.name.lower()),
        available_brands=cohort.available_brands,
        kpis=kpis,
        campaigns=enriched_campaigns,
        creatives=creatives_out,
        ad_sets=ad_sets_out,
    )


def _require_super_admin(user: User) -> User:
    if user.role != UserRole.SUPER_ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Super Admins can manage Campaign Settings",
        )
    return user


@router.get("/settings", response_model=CampaignSettingsResponse)
async def get_super_admin_campaign_settings(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
):
    """Super Admin Campaign Settings: currency, Meta leads & metrics sync status and last pull times."""
    _require_super_admin(current_user)
    from app.services.campaign_settings_service import SUPPORTED_CURRENCIES, get_campaign_settings
    from app.services.meta_lead_ingestion_service import get_assigned_pages

    cfg = await get_campaign_settings(db)
    # Fallback last metrics sync timestamp from CampaignMapping if SystemSetting hasn't recorded one yet
    if not cfg["metrics_last_synced_at"]:
        latest_cm = (
            await db.execute(select(func.max(CampaignMapping.meta_last_synced_at)))
        ).scalar_one_or_none()
        if latest_cm is not None:
            cfg["metrics_last_synced_at"] = latest_cm.isoformat()

    pages_dict = await get_assigned_pages() if (settings.meta_access_token or "").strip() else {}
    pages_list = [{"id": p["id"], "name": p["name"]} for p in pages_dict.values()]
    base_url = (settings.backend_url or "https://api.tikuncrm.com").rstrip("/")
    webhook_url = f"{base_url}/api/v1/integrations/meta/webhook"

    return CampaignSettingsResponse(
        display_currency=cfg["display_currency"],
        currency_symbol=cfg["currency_symbol"],
        fx_rate_from_usd=cfg["fx_rate_from_usd"],
        supported_currencies=[
            {"code": c["code"], "symbol": c["symbol"], "label": c["label"]}
            for c in SUPPORTED_CURRENCIES.values()
        ],
        metrics_sync_enabled=cfg["metrics_sync_enabled"],
        leads_sync_enabled=cfg["leads_sync_enabled"],
        metrics_last_synced_at=cfg["metrics_last_synced_at"],
        metrics_last_status=cfg["metrics_last_status"],
        leads_last_synced_at=cfg["leads_last_synced_at"],
        leads_last_status=cfg["leads_last_status"],
        meta_configured=bool((settings.meta_access_token or "").strip() and settings.meta_ad_account_ids_list),
        ad_account_ids=settings.meta_ad_account_ids_list,
        pages_connected=pages_list,
        webhook_url=webhook_url,
        verify_token=settings.meta_verify_token,
        metrics_interval_minutes=int(settings.meta_sync_interval_minutes or 15),
        leads_poll_interval_minutes=int(settings.meta_lead_poll_interval_minutes or 3),
    )


@router.patch("/settings", response_model=CampaignSettingsResponse)
async def patch_super_admin_campaign_settings(
    payload: CampaignSettingsUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
):
    """Update reporting currency or pause/resume Meta leads & metrics sync."""
    _require_super_admin(current_user)
    from app.services.campaign_settings_service import update_campaign_settings

    try:
        await update_campaign_settings(
            db,
            display_currency=payload.display_currency,
            metrics_sync_enabled=payload.metrics_sync_enabled,
            leads_sync_enabled=payload.leads_sync_enabled,
            updated_by=current_user.id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    return await get_super_admin_campaign_settings(db=db, current_user=current_user)


@router.post("/poll-leads")
async def trigger_meta_leads_poll(
    hours_back: int = Query(24, ge=1, le=168),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
):
    """Manually pull recent Meta Lead Ads across all assigned Pages."""
    _require_super_admin(current_user)
    from app.services.meta_lead_ingestion_service import poll_recent_meta_leads
    return await poll_recent_meta_leads(db, hours_back=hours_back)


@router.post("/sync")
async def trigger_meta_sync(
    days_back: int = Query(7, ge=1, le=186),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
):
    """Trigger an immediate strictly READ-ONLY Meta Ads sync."""
    _require_viewer(current_user)
    return await sync_meta_ads_readonly(
        db,
        days_back=days_back,
        include_creatives=True,
        include_activities=True,
    )


@router.post("/subscribe-pages")
async def subscribe_meta_pages_for_leadgen(
    current_user: User = Depends(deps.get_current_active_user),
):
    """Subscribe all assigned Facebook Pages to the instant `leadgen` webhook."""
    _require_viewer(current_user)
    from app.services.meta_lead_ingestion_service import subscribe_all_pages_to_leadgen_webhook
    return await subscribe_all_pages_to_leadgen_webhook()
