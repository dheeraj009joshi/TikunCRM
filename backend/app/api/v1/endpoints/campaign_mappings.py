"""
Campaign Mappings & Campaign Analytics Endpoints

- Store / BDC (Dealership Owner, Dealership Admin, BDC): VIEW ONLY
  for campaigns belonging to their organization (Carvamonos), including
  live funnel metrics, leads list, ad copy, change log, and notes.
- Super Admin: FULL EDIT access (display name, active/inactive toggle,
  language, optional advanced campaign settings, spend entries, change logs,
  notes, and WhatsApp templates). Campaigns are auto-created from Google
  Sheets sync — manual add/delete is disabled.
"""
import asyncio
import logging
import os
import tempfile
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Set
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import select, or_, func, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api import deps
from app.core.access_scope import resolve_user_dealership_id
from app.core.permissions import UserRole
from app.core.timezone import utc_now
from app.db.database import get_db
from app.models.campaign_extensions import (
    CampaignChangeLog,
    CampaignNote,
    CampaignPublication,
    CampaignSpendEntry,
)
from app.models.campaign_mapping import CampaignMapping
from app.models.campaign_mapping_version import CampaignMappingVersion
from app.models.dealership import Dealership
from app.models.lead import Lead
from app.models.lead_sync_source import LeadSyncSource
from app.models.user import User
from app.models.whatsapp_template import WhatsAppTemplate
from app.schemas.campaign_mapping import (
    ApplyCampaignVersionResponse,
    CampaignAdvancedSettingsUpdate,
    CampaignChangeLogCreate,
    CampaignChangeLogResponse,
    CampaignChangeLogUpdate,
    CampaignDetailAnalyticsResponse,
    CampaignMappingDisplayNameUpdate,
    CampaignMappingForDealership,
    CampaignMappingVersionBrief,
    CampaignMetricsBrief,
    CampaignNoteCreate,
    CampaignNoteResponse,
    CampaignNoteUpdate,
    CampaignPublicationChangeItemCreate,
    CampaignPublicationCreate,
    CampaignPublicationMetrics,
    CampaignPublicationResponse,
    CampaignPublicationUpdate,
    CampaignSpendEntryCreate,
    CampaignSpendEntryResponse,
    CampaignStatusUpdate,
    CampaignWhatsAppTemplateUpdate,
    DealershipCampaignMappingList,
    WhatsAppTemplateBrief,
)
from app.services.campaign_analytics_service import (
    get_campaign_detail_analytics,
    get_campaign_publications_with_metrics,
    get_campaigns_metrics_map,
)
from app.services.campaign_version_service import ensure_current_version

logger = logging.getLogger(__name__)
router = APIRouter()


def get_campaign_viewer():
    """Super Admin, Manager (dealership admin/owner), or BDC can view campaigns."""
    async def _check_role(
        current_user: User = Depends(deps.get_current_active_user),
    ) -> User:
        allowed_roles = {
            UserRole.SUPER_ADMIN,
            UserRole.DEALERSHIP_OWNER,
            UserRole.DEALERSHIP_ADMIN,
            UserRole.BDC,
        }
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only managers, BDC agents, or super admins can access campaigns",
            )
        return current_user

    return _check_role


def get_campaign_editor():
    """Super Admin and BDC can edit campaign details, journal changes, spend, and notes."""
    async def _check_role(
        current_user: User = Depends(deps.get_current_active_user),
    ) -> User:
        allowed_roles = {
            UserRole.SUPER_ADMIN,
            UserRole.BDC,
        }
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only Super Admin or BDC can update campaign details",
            )
        return current_user

    return _check_role


async def _assert_can_view_mapping(
    db: AsyncSession,
    current_user: User,
    mapping: CampaignMapping,
) -> None:
    """Super Admin: any. Others: mapping must belong to their org dealership."""
    if current_user.role == UserRole.SUPER_ADMIN:
        return

    org_id = await resolve_user_dealership_id(db, current_user)
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User is not assigned to a dealership",
        )

    mapping_dealership_id = mapping.dealership_id
    if mapping_dealership_id is None and mapping.sync_source:
        mapping_dealership_id = mapping.sync_source.default_dealership_id

    if mapping_dealership_id != org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only view campaigns assigned to your organization",
        )


def _meta_owns_status(mapping: CampaignMapping) -> bool:
    return bool((mapping.meta_campaign_id or "").strip() or (mapping.meta_status or "").strip())


def _effective_mapping_active(mapping: CampaignMapping) -> bool:
    """Meta effective_status wins for linked campaigns. Manual campaigns use is_active."""
    status = (mapping.meta_status or "").strip()
    if status:
        return status.upper() == "ACTIVE"
    return bool(mapping.is_active)


def _user_display_name(user: Optional[User]) -> Optional[str]:
    if not user:
        return None
    full = f"{user.first_name or ''} {user.last_name or ''}".strip()
    return full or user.email


def _build_mapping_response(
    m: CampaignMapping,
    metrics_dict: Optional[Dict[str, Any]] = None,
) -> CampaignMappingForDealership:
    """Build a CampaignMappingForDealership response with live metrics + advanced settings."""
    wa_template_brief = None
    if m.whatsapp_template:
        wa_template_brief = WhatsAppTemplateBrief(
            id=m.whatsapp_template.id,
            content_sid=m.whatsapp_template.content_sid,
            name=m.whatsapp_template.name,
            variable_names=m.whatsapp_template.variable_names or [],
        )

    versions = sorted(
        list(getattr(m, "versions", None) or []),
        key=lambda version: version.created_at,
        reverse=True,
    )
    current_id = versions[0].id if versions else None
    metrics = CampaignMetricsBrief(**(metrics_dict or {}))

    effective_dealership_name = None
    if m.dealership:
        effective_dealership_name = m.dealership.name
    elif m.sync_source and m.sync_source.default_dealership:
        effective_dealership_name = m.sync_source.default_dealership.name

    return CampaignMappingForDealership(
        id=m.id,
        sync_source_id=m.sync_source_id,
        sync_source_name=(
            (m.sync_source.display_name or m.sync_source.name)
            if m.sync_source else "Unknown"
        ),
        match_pattern=m.match_pattern,
        match_type=m.match_type,
        display_name=m.display_name,
        targeting_message=m.targeting_message,
        language=(m.language if m.language in ("es", "en") else "es"),
        dealership_id=m.dealership_id or (m.sync_source.default_dealership_id if m.sync_source else None),
        dealership_name=effective_dealership_name,
        is_active=_effective_mapping_active(m),
        is_auto_mapped=bool(getattr(m, "is_auto_mapped", False)),
        meta_campaign_id=m.meta_campaign_id,
        meta_status=m.meta_status,
        meta_ad_account_name=m.meta_ad_account_name,
        meta_last_synced_at=m.meta_last_synced_at,
        leads_matched=metrics.total_leads,
        updated_at=m.updated_at,
        started_at=m.started_at or metrics.first_lead_at,
        ended_at=m.ended_at,
        objective=m.objective,
        owner_name=m.owner_name,
        currency=m.currency or "USD",
        budget_type=m.budget_type,
        budget_amount=float(m.budget_amount) if m.budget_amount is not None else None,
        planned_total_budget=float(m.planned_total_budget) if m.planned_total_budget is not None else None,
        target_locations=m.target_locations,
        offer_details=m.offer_details,
        landing_page_url=m.landing_page_url,
        ad_primary_text=m.ad_primary_text,
        ad_headline=m.ad_headline,
        form_details=m.form_details,
        metrics=metrics,
        whatsapp_template_id=m.whatsapp_template_id,
        whatsapp_template=wa_template_brief,
        whatsapp_auto_send=m.whatsapp_auto_send,
        versions=[
            CampaignMappingVersionBrief(
                id=version.id,
                display_name=version.display_name,
                targeting_message=version.targeting_message,
                created_at=version.created_at,
                is_current=version.id == current_id,
            )
            for version in versions
        ],
    )


async def _load_mapping(db: AsyncSession, mapping_id: UUID) -> CampaignMapping:
    query = (
        select(CampaignMapping)
        .where(CampaignMapping.id == mapping_id)
        .options(
            selectinload(CampaignMapping.sync_source).selectinload(LeadSyncSource.default_dealership),
            selectinload(CampaignMapping.dealership),
            selectinload(CampaignMapping.whatsapp_template),
            selectinload(CampaignMapping.versions),
        )
    )
    mapping = (await db.execute(query)).scalar_one_or_none()
    if not mapping:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Campaign not found",
        )
    return mapping


INTERNAL_DEFAULT_CATEGORIES = {"display_name", "schedule", "status", "language"}


def _default_change_scope(category: str, video_url: Optional[str] = None) -> str:
    if (video_url or "").strip():
        return "external"
    return "internal" if category in INTERNAL_DEFAULT_CATEGORIES else "external"


def _add_change_log(
    db: AsyncSession,
    mapping_id: UUID,
    user_id: UUID,
    category: str,
    summary: str,
    previous_value: Optional[str] = None,
    new_value: Optional[str] = None,
    reason: Optional[str] = None,
    is_manual: bool = False,
    effective_at: Optional[datetime] = None,
    review_date: Optional[date] = None,
    video_url: Optional[str] = None,
    scope: Optional[str] = None,
) -> CampaignChangeLog:
    resolved_scope = scope if scope in ("external", "internal") else _default_change_scope(category, video_url)
    row = CampaignChangeLog(
        campaign_mapping_id=mapping_id,
        category=category,
        scope=resolved_scope,
        summary=summary[:255],
        previous_value=previous_value,
        new_value=new_value,
        reason=(reason or "").strip() or None,
        effective_at=effective_at or utc_now(),
        review_date=review_date,
        video_url=(video_url or "").strip() or None,
        is_manual=is_manual,
        created_by=user_id,
    )
    db.add(row)
    return row


async def _mirror_video_url_background(
    log_ids: List[UUID],
    mapping_id: UUID,
    source_url: str,
) -> None:
    """Download an external video URL and store it in Azure Blob Storage in the background."""
    try:
        from app.db.database import async_session_maker
        from app.services.azure_storage_service import azure_storage_service

        azure_url = await azure_storage_service.mirror_video_url_to_azure(
            source_url=source_url,
            campaign_mapping_id=mapping_id,
        )
        if not azure_url or azure_url == source_url:
            return

        async with async_session_maker() as bg_db:
            rows = (
                await bg_db.execute(
                    select(CampaignChangeLog).where(CampaignChangeLog.id.in_(log_ids))
                )
            ).scalars().all()
            for r in rows:
                if r.video_url == source_url:
                    r.video_url = azure_url
            await bg_db.commit()
            logger.info(f"Mirrored video URL to Azure for {len(rows)} change log(s): {azure_url}")
    except Exception as exc:
        logger.warning(f"Background video URL mirror task failed: {exc}")


def _schedule_video_url_mirror(
    log_ids: List[UUID],
    mapping_id: UUID,
    source_url: Optional[str],
) -> None:
    """Schedule background Azure mirroring if source_url is an external HTTP(S) URL."""
    if not log_ids or not source_url:
        return
    url = source_url.strip()
    if not url.lower().startswith(("http://", "https://")):
        return
    if ".blob.core.windows.net/" in url.lower():
        return
    try:
        asyncio.create_task(_mirror_video_url_background(list(log_ids), mapping_id, url))
    except RuntimeError:
        pass


@router.get("/", response_model=DealershipCampaignMappingList)
async def list_my_campaign_mappings(
    include_inactive: bool = Query(True, description="Include inactive campaigns"),
    date_from: Optional[date] = Query(None, description="Metrics start date (YYYY-MM-DD)"),
    date_to: Optional[date] = Query(None, description="Metrics end date (YYYY-MM-DD)"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    """
    List campaigns with live funnel and spend analytics.
    - Super Admin: all campaigns across all sync sources
    - Store / BDC: read-only list for their organization (Carvamonos)
    """
    load_opts = (
        selectinload(CampaignMapping.sync_source).selectinload(LeadSyncSource.default_dealership),
        selectinload(CampaignMapping.dealership),
        selectinload(CampaignMapping.whatsapp_template),
        selectinload(CampaignMapping.versions),
    )

    if current_user.role == UserRole.SUPER_ADMIN:
        conditions = [LeadSyncSource.is_active == True]
        if not include_inactive:
            conditions.append(CampaignMapping.is_active == True)

        query = (
            select(CampaignMapping)
            .join(LeadSyncSource, CampaignMapping.sync_source_id == LeadSyncSource.id)
            .where(*conditions)
            .options(*load_opts)
            .order_by(CampaignMapping.is_active.desc(), CampaignMapping.created_at.desc())
        )
        mappings = list((await db.execute(query)).scalars().all())
        mapping_ids = {m.id for m in mappings}
        metrics_map = await get_campaigns_metrics_map(db, mapping_ids, date_from, date_to)
        items = [_build_mapping_response(m, metrics_map.get(m.id)) for m in mappings]

        return DealershipCampaignMappingList(
            dealership_id=UUID("00000000-0000-0000-0000-000000000000"),
            dealership_name="All Dealerships",
            items=items,
            total=len(items),
        )

    org_id = await resolve_user_dealership_id(db, current_user)
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User is not assigned to a dealership",
        )

    dealership = (
        await db.execute(select(Dealership).where(Dealership.id == org_id))
    ).scalar_one_or_none()
    if not dealership:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Dealership not found",
        )

    conditions = [
        LeadSyncSource.is_active == True,
        or_(
            CampaignMapping.dealership_id == org_id,
            (CampaignMapping.dealership_id.is_(None))
            & (LeadSyncSource.default_dealership_id == org_id),
        ),
    ]
    if not include_inactive:
        conditions.append(CampaignMapping.is_active == True)

    query = (
        select(CampaignMapping)
        .join(LeadSyncSource, CampaignMapping.sync_source_id == LeadSyncSource.id)
        .where(*conditions)
        .options(*load_opts)
        .order_by(CampaignMapping.is_active.desc(), CampaignMapping.created_at.desc())
    )
    mappings = list((await db.execute(query)).scalars().all())
    mapping_ids = {m.id for m in mappings}
    metrics_map = await get_campaigns_metrics_map(db, mapping_ids, date_from, date_to)
    items = [_build_mapping_response(m, metrics_map.get(m.id)) for m in mappings]

    return DealershipCampaignMappingList(
        dealership_id=dealership.id,
        dealership_name=dealership.name,
        items=items,
        total=len(items),
    )


@router.get("/{mapping_id}", response_model=CampaignMappingForDealership)
async def get_campaign_mapping(
    mapping_id: UUID,
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    """Get a single campaign with live metrics and optional advanced settings."""
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    metrics_map = await get_campaigns_metrics_map(db, {mapping.id}, date_from, date_to)
    return _build_mapping_response(mapping, metrics_map.get(mapping.id))


@router.get("/{mapping_id}/analytics", response_model=CampaignDetailAnalyticsResponse)
async def get_campaign_analytics(
    mapping_id: UUID,
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    stage_filter: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    """Detailed campaign funnel, daily trend, stage breakdown, and attributed leads."""
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    daily_budget = (
        float(mapping.budget_amount)
        if (mapping.budget_amount is not None and (mapping.budget_type or "daily") == "daily")
        else None
    )
    data = await get_campaign_detail_analytics(
        db,
        mapping_id=mapping.id,
        date_from=date_from,
        date_to=date_to,
        stage_filter=stage_filter,
        search=search,
        limit=limit,
        offset=offset,
        default_daily_budget=daily_budget,
    )
    src = mapping.sync_source
    meta_status = (mapping.meta_status or "").strip()
    if _meta_owns_status(mapping) and meta_status:
        # Delivery status is Meta's, not the Google Sheet connector's.
        is_receiving = meta_status.upper() == "ACTIVE"
        if is_receiving:
            status_label = "Active"
        elif meta_status.upper() in {"PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"}:
            status_label = "Paused"
        else:
            status_label = meta_status.replace("_", " ").title()
    else:
        is_receiving = bool(
            mapping.is_active
            and src is not None
            and src.is_active
            and not src.last_sync_error
        )
        if src is not None and src.last_sync_error:
            status_label = "Error"
        elif is_receiving:
            status_label = "Receiving"
        else:
            status_label = "Paused"

    return CampaignDetailAnalyticsResponse(
        summary=CampaignMetricsBrief(**data["summary"]),
        daily_trend=data["daily_trend"],
        stage_breakdown=data["stage_breakdown"],
        leads=data["leads"],
        leads_total=data["leads_total"],
        change_comparisons=data.get("change_comparisons", []),
        lead_intake={
            "is_receiving": is_receiving,
            "status_label": status_label,
            "last_lead_at": data["summary"].get("last_lead_at"),
            "sync_source_id": mapping.sync_source_id,
            "sync_source_name": (src.display_name or src.name) if src else "Unknown",
            "last_synced_at": src.last_synced_at if src else None,
            "last_sync_error": src.last_sync_error if src else None,
            "meta_status": mapping.meta_status,
            "sheet_sync_active": bool(src.is_active) if src else False,
        },
    )


@router.put("/{mapping_id}/display-name", response_model=CampaignMappingForDealership)
async def update_campaign_display_name(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    update_in: CampaignMappingDisplayNameUpdate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    """Update display name, targeting message, and language (Super Admin & BDC)."""
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)

    old_display_name = mapping.display_name
    old_targeting = mapping.targeting_message
    old_language = mapping.language

    mapping.display_name = update_in.display_name
    if "targeting_message" in update_in.model_fields_set:
        mapping.targeting_message = (update_in.targeting_message or "").strip() or None
    if "language" in update_in.model_fields_set and update_in.language:
        mapping.language = update_in.language
    mapping.is_auto_mapped = False
    mapping.updated_by = current_user.id

    if old_display_name != mapping.display_name:
        _add_change_log(
            db,
            mapping.id,
            current_user.id,
            category="display_name",
            summary=f"Display name changed to '{mapping.display_name}'",
            previous_value=old_display_name,
            new_value=mapping.display_name,
        )
    if old_targeting != mapping.targeting_message:
        _add_change_log(
            db,
            mapping.id,
            current_user.id,
            category="audience",
            summary="Targeting / audience notes updated",
            previous_value=old_targeting,
            new_value=mapping.targeting_message,
        )
    if old_language != mapping.language:
        _add_change_log(
            db,
            mapping.id,
            current_user.id,
            category="language",
            summary=f"Lead language changed from {old_language.upper()} to {mapping.language.upper()}",
            previous_value=old_language,
            new_value=mapping.language,
        )

    await ensure_current_version(db, mapping, current_user.id)
    if old_display_name != mapping.display_name and mapping.display_name:
        await db.execute(
            text(
                """
                UPDATE leads
                SET meta_data = jsonb_set(
                    COALESCE(meta_data, '{}'::jsonb),
                    '{source_display}',
                    to_jsonb(CAST(:dname AS TEXT))
                )
                WHERE campaign_mapping_id = :mid
                """
            ),
            {"dname": mapping.display_name, "mid": str(mapping.id)},
        )
        await db.execute(
            text(
                """
                UPDATE lead_campaigns
                SET campaign_name = LEFT(CAST(:dname AS TEXT), 255)
                WHERE campaign_mapping_id = :mid
                """
            ),
            {"dname": mapping.display_name, "mid": str(mapping.id)},
        )
    if old_language != mapping.language and mapping.language:
        await db.execute(
            text(
                """
                UPDATE leads
                SET language = :lang
                WHERE campaign_mapping_id = :mid
                   OR id IN (SELECT lead_id FROM lead_campaigns WHERE campaign_mapping_id = :mid)
                """
            ),
            {"lang": mapping.language, "mid": str(mapping.id)},
        )
    await db.commit()
    mapping = await _load_mapping(db, mapping_id)
    metrics_map = await get_campaigns_metrics_map(db, {mapping.id})
    return _build_mapping_response(mapping, metrics_map.get(mapping.id))


@router.patch("/{mapping_id}/status", response_model=CampaignMappingForDealership)
async def update_campaign_status(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    status_in: CampaignStatusUpdate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    """Toggle campaign Active / Inactive (Super Admin & BDC)."""
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    if _meta_owns_status(mapping):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This campaign's status comes from Meta Ads and updates on the next sync.",
        )
    old_active = mapping.is_active
    mapping.is_active = status_in.is_active
    mapping.is_auto_mapped = False
    mapping.updated_by = current_user.id

    if old_active != mapping.is_active:
        _add_change_log(
            db,
            mapping.id,
            current_user.id,
            category="status",
            summary=f"Campaign marked {'Active' if mapping.is_active else 'Inactive'}",
            previous_value="Active" if old_active else "Inactive",
            new_value="Active" if mapping.is_active else "Inactive",
            reason=status_in.reason,
        )

    await db.commit()
    mapping = await _load_mapping(db, mapping_id)
    metrics_map = await get_campaigns_metrics_map(db, {mapping.id})
    return _build_mapping_response(mapping, metrics_map.get(mapping.id))


@router.patch("/{mapping_id}/advanced", response_model=CampaignMappingForDealership)
async def update_campaign_advanced_settings(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    update_in: CampaignAdvancedSettingsUpdate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    """Update campaign details and log changes to the campaign journal (Super Admin & BDC)."""
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    fields = update_in.model_fields_set
    reason = update_in.change_reason
    explicit_scope = update_in.change_scope
    effective_at = update_in.effective_at
    review_date = update_in.review_date
    video_url = (update_in.video_url or "").strip() or None

    def _fmt_currency(val: Any, curr: str) -> str:
        if val is None:
            return "None"
        try:
            f = float(val)
            sym = "$" if curr.upper() == "USD" else f"{curr.upper()} "
            return f"{sym}{int(f)}" if f.is_integer() else f"{sym}{f:.2f}"
        except (TypeError, ValueError):
            return str(val)

    created_logs: List[CampaignChangeLog] = []

    def _log_if_changed(cat: str, label: str, old_val: Any, new_val: Any, custom_summary: Optional[str] = None) -> None:
        if old_val != new_val:
            created_logs.append(
                _add_change_log(
                    db,
                    mapping.id,
                    current_user.id,
                    category=cat,
                    summary=custom_summary or f"{label} updated",
                    previous_value=str(old_val) if old_val is not None else None,
                    new_value=str(new_val) if new_val is not None else None,
                    reason=reason,
                    effective_at=effective_at,
                    review_date=review_date,
                    video_url=video_url,
                    scope=explicit_scope,
                )
            )

    logged_any = False
    version_changed = False
    if "display_name" in fields and update_in.display_name:
        new_dn = update_in.display_name.strip()
        if mapping.display_name != new_dn:
            _log_if_changed("display_name", "Campaign name", mapping.display_name, new_dn)
            logged_any = True
        mapping.display_name = new_dn
        version_changed = True
    if "targeting_message" in fields:
        new_t = (update_in.targeting_message or "").strip() or None
        if mapping.targeting_message != new_t:
            lang_label = "Spanish" if (update_in.language or mapping.language) == "es" else "English"
            _log_if_changed(
                "audience",
                "Customer display message",
                mapping.targeting_message,
                new_t,
                custom_summary=f"Updated the {lang_label} welcome message",
            )
            logged_any = True
        mapping.targeting_message = new_t
        version_changed = True
    if "language" in fields and update_in.language:
        if mapping.language != update_in.language:
            _log_if_changed("language", "Language", mapping.language, update_in.language)
            logged_any = True
        mapping.language = update_in.language
    if "dealership_id" in fields:
        mapping.dealership_id = update_in.dealership_id
    if "is_active" in fields and update_in.is_active is not None and not _meta_owns_status(mapping):
        if mapping.is_active != update_in.is_active:
            created_logs.append(
                _add_change_log(
                    db,
                    mapping.id,
                    current_user.id,
                    category="status",
                    summary=f"Campaign marked {'Active' if update_in.is_active else 'Inactive'}",
                    previous_value="Active" if mapping.is_active else "Inactive",
                    new_value="Active" if update_in.is_active else "Inactive",
                    reason=reason,
                    effective_at=effective_at,
                    review_date=review_date,
                    video_url=video_url,
                    scope=explicit_scope,
                )
            )
            logged_any = True
            mapping.is_active = update_in.is_active
    if "started_at" in fields:
        if mapping.started_at != update_in.started_at:
            _log_if_changed("schedule", "Start date", mapping.started_at, update_in.started_at)
            logged_any = True
        mapping.started_at = update_in.started_at
    if "ended_at" in fields:
        if mapping.ended_at != update_in.ended_at:
            _log_if_changed("schedule", "End date", mapping.ended_at, update_in.ended_at)
            logged_any = True
        mapping.ended_at = update_in.ended_at
    if "objective" in fields:
        mapping.objective = (update_in.objective or "").strip() or None
    if "owner_name" in fields:
        new_owner = (update_in.owner_name or "").strip() or None
        if mapping.owner_name != new_owner:
            _log_if_changed("other", "Owner", mapping.owner_name, new_owner)
            logged_any = True
        mapping.owner_name = new_owner
    if "currency" in fields and update_in.currency:
        mapping.currency = update_in.currency.strip().upper()
    if "budget_type" in fields:
        if mapping.budget_type is not None and mapping.budget_type != update_in.budget_type and (
            "budget_amount" not in fields or mapping.budget_amount == update_in.budget_amount
        ):
            _log_if_changed("budget", "Budget type", mapping.budget_type, update_in.budget_type)
            logged_any = True
        mapping.budget_type = update_in.budget_type
    if "budget_amount" in fields:
        if mapping.budget_amount != update_in.budget_amount:
            curr = mapping.currency or "USD"
            btype = (mapping.budget_type or "daily").lower()
            prev_f = float(mapping.budget_amount) if mapping.budget_amount is not None else None
            new_f = float(update_in.budget_amount) if update_in.budget_amount is not None else None
            if prev_f is not None and new_f is not None and new_f > prev_f:
                summary = f"Increased {btype} budget"
            elif prev_f is not None and new_f is not None and new_f < prev_f:
                summary = f"Decreased {btype} budget"
            else:
                summary = f"Updated {btype} budget"
            created_logs.append(
                _add_change_log(
                    db,
                    mapping.id,
                    current_user.id,
                    category="budget",
                    summary=summary,
                    previous_value=_fmt_currency(mapping.budget_amount, curr) if mapping.budget_amount is not None else None,
                    new_value=_fmt_currency(update_in.budget_amount, curr) if update_in.budget_amount is not None else None,
                    reason=reason,
                    effective_at=effective_at,
                    review_date=review_date,
                    video_url=video_url,
                    scope=explicit_scope,
                )
            )
            logged_any = True
        mapping.budget_amount = update_in.budget_amount
    if "planned_total_budget" in fields:
        if mapping.planned_total_budget != update_in.planned_total_budget:
            _log_if_changed("budget", "Planned total budget", mapping.planned_total_budget, update_in.planned_total_budget)
            logged_any = True
        mapping.planned_total_budget = update_in.planned_total_budget
    if "target_locations" in fields:
        new_loc = (update_in.target_locations or "").strip() or None
        if mapping.target_locations != new_loc:
            _log_if_changed("audience", "Target locations", mapping.target_locations, new_loc)
            logged_any = True
        mapping.target_locations = new_loc
    if "offer_details" in fields:
        new_offer = (update_in.offer_details or "").strip() or None
        if mapping.offer_details != new_offer:
            _log_if_changed("ad_copy", "Offer details", mapping.offer_details, new_offer)
            logged_any = True
        mapping.offer_details = new_offer
    if "landing_page_url" in fields:
        mapping.landing_page_url = (update_in.landing_page_url or "").strip() or None
    if "ad_primary_text" in fields:
        new_copy = (update_in.ad_primary_text or "").strip() or None
        if mapping.ad_primary_text != new_copy:
            _log_if_changed("ad_copy", "Ad primary text", mapping.ad_primary_text, new_copy)
            logged_any = True
        mapping.ad_primary_text = new_copy
    if "ad_headline" in fields:
        new_hl = (update_in.ad_headline or "").strip() or None
        if mapping.ad_headline != new_hl:
            _log_if_changed("ad_copy", "Ad headline", mapping.ad_headline, new_hl)
            logged_any = True
        mapping.ad_headline = new_hl
    if "form_details" in fields:
        new_form = (update_in.form_details or "").strip() or None
        if mapping.form_details != new_form:
            _log_if_changed("ad_copy", "Form details", mapping.form_details, new_form)
            logged_any = True
        mapping.form_details = new_form

    if "internal_note" in fields and update_in.internal_note and update_in.internal_note.strip():
        note_text = update_in.internal_note.strip()
        existing_pinned = (
            await db.execute(
                select(CampaignNote)
                .where(
                    CampaignNote.campaign_mapping_id == mapping.id,
                    CampaignNote.is_pinned == True,
                )
                .order_by(CampaignNote.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if not existing_pinned or existing_pinned.content.strip() != note_text:
            db.add(
                CampaignNote(
                    campaign_mapping_id=mapping.id,
                    content=note_text,
                    is_pinned=True,
                    created_by=current_user.id,
                )
            )

    # If user supplied a change_reason, video URL, or pending video upload without modifying a tracked field, still record it
    if ((reason and reason.strip()) or video_url or update_in.pending_video_upload) and not logged_any:
        created_logs.append(
            _add_change_log(
                db,
                mapping.id,
                current_user.id,
                category="other",
                summary="Campaign details updated",
                reason=reason,
                effective_at=effective_at,
                review_date=review_date,
                video_url=video_url,
            )
        )

    mapping.is_auto_mapped = False
    mapping.updated_by = current_user.id

    if version_changed:
        await ensure_current_version(db, mapping, current_user.id)
        if "display_name" in fields and mapping.display_name:
            await db.execute(
                text(
                    """
                    UPDATE leads
                    SET meta_data = jsonb_set(
                        COALESCE(meta_data, '{}'::jsonb),
                        '{source_display}',
                        to_jsonb(CAST(:dname AS TEXT))
                    )
                    WHERE campaign_mapping_id = :mid
                    """
                ),
                {"dname": mapping.display_name, "mid": str(mapping.id)},
            )
            await db.execute(
                text(
                    """
                    UPDATE lead_campaigns
                    SET campaign_name = LEFT(CAST(:dname AS TEXT), 255)
                    WHERE campaign_mapping_id = :mid
                    """
                ),
                {"dname": mapping.display_name, "mid": str(mapping.id)},
            )
    if "language" in fields and mapping.language:
        await db.execute(
            text(
                """
                UPDATE leads
                SET language = :lang
                WHERE campaign_mapping_id = :mid
                   OR id IN (SELECT lead_id FROM lead_campaigns WHERE campaign_mapping_id = :mid)
                """
            ),
            {"lang": mapping.language, "mid": str(mapping.id)},
        )

    await db.commit()
    created_log_ids = [r.id for r in created_logs if getattr(r, "id", None)]
    if video_url and created_log_ids:
        _schedule_video_url_mirror(created_log_ids, mapping.id, video_url)
    mapping = await _load_mapping(db, mapping_id)
    metrics_map = await get_campaigns_metrics_map(db, {mapping.id})
    resp = _build_mapping_response(mapping, metrics_map.get(mapping.id))
    if created_log_ids:
        resp.latest_change_log_id = created_log_ids[-1]
    return resp


@router.post(
    "/{mapping_id}/versions/{version_id}/apply",
    response_model=ApplyCampaignVersionResponse,
)
async def apply_campaign_version_to_past_leads(
    mapping_id: UUID,
    version_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_super_admin),
) -> Any:
    """Point past leads of this campaign at a saved name/message version (Super Admin only)."""
    mapping = await _load_mapping(db, mapping_id)
    version = (
        await db.execute(
            select(CampaignMappingVersion).where(
                CampaignMappingVersion.id == version_id,
                CampaignMappingVersion.campaign_mapping_id == mapping_id,
            )
        )
    ).scalar_one_or_none()
    if not version:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved name not found")

    lead_result = await db.execute(
        text(
            """
            UPDATE leads
            SET campaign_version_id = :version_id,
                meta_data = jsonb_set(
                    COALESCE(meta_data, '{}'::jsonb),
                    '{source_display}',
                    to_jsonb(CAST(:display_name AS text)),
                    true
                )
            WHERE campaign_mapping_id = :mapping_id
            """
        ),
        {
            "version_id": version.id,
            "display_name": version.display_name,
            "mapping_id": mapping.id,
        },
    )
    await db.execute(
        text(
            """
            UPDATE lead_campaigns
            SET campaign_version_id = :version_id
            WHERE campaign_mapping_id = :mapping_id
            """
        ),
        {"version_id": version.id, "mapping_id": mapping.id},
    )
    await db.commit()

    return ApplyCampaignVersionResponse(
        updated_leads=lead_result.rowcount or 0,
        display_name=version.display_name,
        targeting_message=version.targeting_message,
    )


@router.patch("/{mapping_id}/whatsapp-template", response_model=CampaignMappingForDealership)
async def update_campaign_whatsapp_template(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    update_in: CampaignWhatsAppTemplateUpdate,
    current_user: User = Depends(deps.require_super_admin),
) -> Any:
    """Update WhatsApp template assignment for a campaign (Super Admin only)."""
    mapping = await _load_mapping(db, mapping_id)

    if update_in.whatsapp_template_id is not None:
        template = (
            await db.execute(
                select(WhatsAppTemplate).where(WhatsAppTemplate.id == update_in.whatsapp_template_id)
            )
        ).scalar_one_or_none()
        if not template:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="WhatsApp template not found",
            )

    old_tpl_id = mapping.whatsapp_template_id
    old_auto = mapping.whatsapp_auto_send
    mapping.whatsapp_template_id = update_in.whatsapp_template_id
    mapping.whatsapp_auto_send = update_in.whatsapp_auto_send if update_in.whatsapp_template_id else False
    mapping.updated_by = current_user.id

    if old_tpl_id != mapping.whatsapp_template_id or old_auto != mapping.whatsapp_auto_send:
        _add_change_log(
            db,
            mapping.id,
            current_user.id,
            category="whatsapp",
            summary="WhatsApp follow-up template settings updated",
            previous_value=f"template={old_tpl_id}, auto_send={old_auto}",
            new_value=f"template={mapping.whatsapp_template_id}, auto_send={mapping.whatsapp_auto_send}",
        )

    await db.commit()
    mapping = await _load_mapping(db, mapping_id)
    metrics_map = await get_campaigns_metrics_map(db, {mapping.id})
    return _build_mapping_response(mapping, metrics_map.get(mapping.id))


# --- Spend Entries (View: all allowed viewers, Write: Super Admin only) ---

@router.get("/{mapping_id}/spend", response_model=List[CampaignSpendEntryResponse])
async def list_campaign_spend(
    mapping_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    rows = (
        await db.execute(
            select(CampaignSpendEntry)
            .where(CampaignSpendEntry.campaign_mapping_id == mapping.id)
            .options(selectinload(CampaignSpendEntry.creator))
            .order_by(CampaignSpendEntry.spend_date.desc(), CampaignSpendEntry.created_at.desc())
        )
    ).scalars().all()
    return [
        CampaignSpendEntryResponse(
            id=r.id,
            campaign_mapping_id=r.campaign_mapping_id,
            spend_date=r.spend_date,
            amount=float(r.amount),
            currency=r.currency,
            impressions=r.impressions,
            clicks=r.clicks,
            notes=r.notes,
            created_by_name=_user_display_name(r.creator),
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post("/{mapping_id}/spend", response_model=CampaignSpendEntryResponse, status_code=status.HTTP_201_CREATED)
async def create_campaign_spend(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    entry_in: CampaignSpendEntryCreate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    entry = CampaignSpendEntry(
        campaign_mapping_id=mapping.id,
        spend_date=entry_in.spend_date,
        amount=entry_in.amount,
        currency=(entry_in.currency or mapping.currency or "USD").upper(),
        impressions=entry_in.impressions,
        clicks=entry_in.clicks,
        notes=(entry_in.notes or "").strip() or None,
        created_by=current_user.id,
    )
    db.add(entry)
    _add_change_log(
        db,
        mapping.id,
        current_user.id,
        category="budget",
        summary=f"Logged spend of {entry.currency} {entry.amount} for {entry.spend_date}",
        new_value=f"{entry.currency} {entry.amount}",
        reason=entry.notes,
    )
    await db.commit()
    await db.refresh(entry)
    return CampaignSpendEntryResponse(
        id=entry.id,
        campaign_mapping_id=entry.campaign_mapping_id,
        spend_date=entry.spend_date,
        amount=float(entry.amount),
        currency=entry.currency,
        impressions=entry.impressions,
        clicks=entry.clicks,
        notes=entry.notes,
        created_by_name=_user_display_name(current_user),
        created_at=entry.created_at,
    )


@router.delete("/{mapping_id}/spend/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_campaign_spend(
    mapping_id: UUID,
    entry_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_editor()),
) -> None:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    entry = (
        await db.execute(
            select(CampaignSpendEntry).where(
                CampaignSpendEntry.id == entry_id,
                CampaignSpendEntry.campaign_mapping_id == mapping_id,
            )
        )
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Spend entry not found")
    await db.delete(entry)
    await db.commit()


# --- Change Logs (View: all allowed viewers, Write: Super Admin only) ---

@router.get("/{mapping_id}/change-logs", response_model=List[CampaignChangeLogResponse])
async def list_campaign_change_logs(
    mapping_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    rows = (
        await db.execute(
            select(CampaignChangeLog)
            .where(CampaignChangeLog.campaign_mapping_id == mapping.id)
            .options(selectinload(CampaignChangeLog.creator))
            .order_by(CampaignChangeLog.effective_at.desc(), CampaignChangeLog.created_at.desc())
        )
    ).scalars().all()
    return [
        CampaignChangeLogResponse(
            id=r.id,
            campaign_mapping_id=r.campaign_mapping_id,
            publication_id=r.publication_id,
            category=r.category,
            scope=getattr(r, "scope", None) or "external",
            summary=r.summary,
            previous_value=r.previous_value,
            new_value=r.new_value,
            reason=r.reason,
            effective_at=r.effective_at,
            review_date=r.review_date,
            actual_outcome=r.actual_outcome,
            video_url=r.video_url,
            removed_at=r.removed_at,
            removal_reason=r.removal_reason,
            is_manual=r.is_manual,
            created_by_name=_user_display_name(r.creator),
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post("/{mapping_id}/change-logs/upload-video")
async def upload_campaign_change_video(
    mapping_id: UUID,
    file: UploadFile = File(...),
    change_log_id: Optional[UUID] = Query(None, description="Optional change log entry to attach the uploaded Azure video URL to"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    """
    Upload a video attachment to Azure Blob Storage for a campaign change log entry.
    Streams to disk and uploads in parallel chunks to Azure (supports up to 200 MB).
    If `change_log_id` is passed, automatically attaches the Azure URL to that journal entry.
    """
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)

    from app.services.azure_storage_service import azure_storage_service

    if not azure_storage_service.is_whatsapp_media_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Azure video storage is not configured on the server. You can still paste a video URL.",
        )

    filename = file.filename or "change-video.mp4"
    ext = os.path.splitext(filename)[1].lower()
    ext_mime_map = {
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".m4v": "video/x-m4v",
        ".3gp": "video/3gpp",
        ".mpeg": "video/mpeg",
        ".mpg": "video/mpeg",
        ".ogg": "video/ogg",
        ".ogv": "video/ogg",
        ".avi": "video/x-msvideo",
        ".mkv": "video/x-matroska",
    }

    raw_ct = (file.content_type or "").split(";")[0].strip().lower()
    if not raw_ct or raw_ct == "application/octet-stream":
        raw_ct = ext_mime_map.get(ext, "")

    if not raw_ct.startswith("video/"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '{file.content_type or ext or 'unknown'}'. Please upload an MP4, MOV, or WebM video.",
        )

    max_bytes = 200 * 1024 * 1024  # 200 MB
    tmp_path: Optional[str] = None
    total_size = 0
    try:
        fd, tmp_path = tempfile.mkstemp(prefix="campaign_upload_", suffix=ext or ".mp4")
        with os.fdopen(fd, "wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_size += len(chunk)
                if total_size > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail="Video file exceeds the 200 MB limit.",
                    )
                out_f.write(chunk)

        if total_size == 0:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty.")

        url = await azure_storage_service.upload_campaign_video_file(
            file_path=tmp_path,
            filename=filename,
            content_type=raw_ct,
            campaign_mapping_id=mapping.id,
        )
        if not url:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to upload video to Azure storage.",
            )

        if change_log_id:
            log_row = (
                await db.execute(
                    select(CampaignChangeLog).where(
                        CampaignChangeLog.id == change_log_id,
                        CampaignChangeLog.campaign_mapping_id == mapping.id,
                    )
                )
            ).scalar_one_or_none()
            if log_row:
                log_row.video_url = url
                await db.commit()

        return {
            "url": url,
            "filename": filename,
            "content_type": raw_ct,
            "size": total_size,
            "change_log_id": str(change_log_id) if change_log_id else None,
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


@router.post("/{mapping_id}/change-logs", response_model=CampaignChangeLogResponse, status_code=status.HTTP_201_CREATED)
async def create_campaign_change_log(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    log_in: CampaignChangeLogCreate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    row = CampaignChangeLog(
        campaign_mapping_id=mapping.id,
        publication_id=log_in.publication_id,
        category=log_in.category,
        scope=log_in.scope,
        summary=log_in.summary.strip(),
        previous_value=(log_in.previous_value or "").strip() or None,
        new_value=(log_in.new_value or "").strip() or None,
        reason=(log_in.reason or "").strip() or None,
        effective_at=log_in.effective_at or utc_now(),
        review_date=log_in.review_date,
        video_url=(log_in.video_url or "").strip() or None,
        removed_at=log_in.removed_at,
        removal_reason=(log_in.removal_reason or "").strip() or None,
        is_manual=True,
        created_by=current_user.id,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    if row.video_url:
        _schedule_video_url_mirror([row.id], mapping.id, row.video_url)
    return CampaignChangeLogResponse(
        id=row.id,
        campaign_mapping_id=row.campaign_mapping_id,
        publication_id=row.publication_id,
        category=row.category,
        scope=getattr(row, "scope", None) or "external",
        summary=row.summary,
        previous_value=row.previous_value,
        new_value=row.new_value,
        reason=row.reason,
        effective_at=row.effective_at,
        review_date=row.review_date,
        actual_outcome=row.actual_outcome,
        video_url=row.video_url,
        removed_at=row.removed_at,
        removal_reason=row.removal_reason,
        is_manual=row.is_manual,
        created_by_name=_user_display_name(current_user),
        created_at=row.created_at,
    )


@router.patch("/{mapping_id}/change-logs/{log_id}", response_model=CampaignChangeLogResponse)
async def update_campaign_change_log(
    mapping_id: UUID,
    log_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    log_in: CampaignChangeLogUpdate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    row = (
        await db.execute(
            select(CampaignChangeLog)
            .where(
                CampaignChangeLog.id == log_id,
                CampaignChangeLog.campaign_mapping_id == mapping_id,
            )
            .options(selectinload(CampaignChangeLog.creator))
        )
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Change log entry not found")
    if "publication_id" in log_in.model_fields_set:
        row.publication_id = log_in.publication_id
    if "category" in log_in.model_fields_set and log_in.category:
        row.category = log_in.category
    if "scope" in log_in.model_fields_set and log_in.scope in ("external", "internal"):
        row.scope = log_in.scope
    if "summary" in log_in.model_fields_set and log_in.summary:
        row.summary = log_in.summary.strip()
    if "previous_value" in log_in.model_fields_set:
        row.previous_value = (log_in.previous_value or "").strip() or None
    if "new_value" in log_in.model_fields_set:
        row.new_value = (log_in.new_value or "").strip() or None
    if "review_date" in log_in.model_fields_set:
        row.review_date = log_in.review_date
    if "actual_outcome" in log_in.model_fields_set:
        row.actual_outcome = (log_in.actual_outcome or "").strip() or None
    if "reason" in log_in.model_fields_set:
        row.reason = (log_in.reason or "").strip() or None
    if "video_url" in log_in.model_fields_set:
        row.video_url = (log_in.video_url or "").strip() or None
    if "removed_at" in log_in.model_fields_set:
        row.removed_at = log_in.removed_at
    if "removal_reason" in log_in.model_fields_set:
        row.removal_reason = (log_in.removal_reason or "").strip() or None
    await db.commit()
    await db.refresh(row)
    if "video_url" in log_in.model_fields_set and row.video_url:
        _schedule_video_url_mirror([row.id], mapping.id, row.video_url)
    return CampaignChangeLogResponse(
        id=row.id,
        campaign_mapping_id=row.campaign_mapping_id,
        publication_id=row.publication_id,
        category=row.category,
        scope=getattr(row, "scope", None) or "external",
        summary=row.summary,
        previous_value=row.previous_value,
        new_value=row.new_value,
        reason=row.reason,
        effective_at=row.effective_at,
        review_date=row.review_date,
        actual_outcome=row.actual_outcome,
        video_url=row.video_url,
        removed_at=row.removed_at,
        removal_reason=row.removal_reason,
        is_manual=row.is_manual,
        created_by_name=_user_display_name(row.creator),
        created_at=row.created_at,
    )


@router.delete("/{mapping_id}/change-logs/{log_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_campaign_change_log(
    mapping_id: UUID,
    log_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_editor()),
) -> None:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    row = (
        await db.execute(
            select(CampaignChangeLog).where(
                CampaignChangeLog.id == log_id,
                CampaignChangeLog.campaign_mapping_id == mapping_id,
            )
        )
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Change log entry not found")
    await db.delete(row)
    await db.commit()


# --- Publications (grouped pushes to Meta with nested changes & metrics) ---

def _serialize_change_log(r: CampaignChangeLog, fallback_creator: Optional[User] = None) -> CampaignChangeLogResponse:
    return CampaignChangeLogResponse(
        id=r.id,
        campaign_mapping_id=r.campaign_mapping_id,
        publication_id=r.publication_id,
        category=r.category,
        scope=getattr(r, "scope", None) or "external",
        summary=r.summary,
        previous_value=r.previous_value,
        new_value=r.new_value,
        reason=r.reason,
        effective_at=r.effective_at,
        review_date=r.review_date,
        actual_outcome=r.actual_outcome,
        video_url=r.video_url,
        removed_at=r.removed_at,
        removal_reason=r.removal_reason,
        is_manual=r.is_manual,
        created_by_name=_user_display_name(r.creator or fallback_creator),
        created_at=r.created_at,
    )


@router.get("/{mapping_id}/publications", response_model=List[CampaignPublicationResponse])
async def list_campaign_publications(
    mapping_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    items = await get_campaign_publications_with_metrics(db, mapping)
    return [
        CampaignPublicationResponse(
            id=item["publication"].id,
            campaign_mapping_id=item["publication"].campaign_mapping_id,
            publication_number=item["publication"].publication_number,
            title=item["publication"].title,
            notes=item["publication"].notes,
            published_at=item["publication"].published_at,
            ended_at=item["publication"].ended_at,
            effective_end_at=item["effective_end_at"],
            created_by_name=_user_display_name(item["publication"].creator),
            created_at=item["publication"].created_at,
            changes=[_serialize_change_log(c) for c in (item["publication"].changes or [])],
            metrics=CampaignPublicationMetrics(**item["metrics"]),
        )
        for item in items
    ]


@router.post("/{mapping_id}/publications", response_model=CampaignPublicationResponse, status_code=status.HTTP_201_CREATED)
async def create_campaign_publication(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    pub_in: CampaignPublicationCreate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)

    max_num = (
        await db.execute(
            select(func.coalesce(func.max(CampaignPublication.publication_number), 0)).where(
                CampaignPublication.campaign_mapping_id == mapping.id
            )
        )
    ).scalar_one()
    next_num = int(max_num or 0) + 1
    pub_dt = pub_in.published_at or utc_now()

    pub = CampaignPublication(
        campaign_mapping_id=mapping.id,
        publication_number=next_num,
        title=(pub_in.title or "").strip() or None,
        notes=(pub_in.notes or "").strip() or None,
        published_at=pub_dt,
        ended_at=pub_in.ended_at,
        created_by=current_user.id,
    )
    db.add(pub)
    await db.flush()

    created_changes: List[CampaignChangeLog] = []
    for ch in pub_in.changes:
        cl = CampaignChangeLog(
            campaign_mapping_id=mapping.id,
            publication_id=pub.id,
            category=ch.category,
            scope="external",
            summary=ch.summary.strip(),
            previous_value=(ch.previous_value or "").strip() or None,
            new_value=(ch.new_value or "").strip() or None,
            reason=(ch.reason or "").strip() or None,
            effective_at=pub_dt,
            review_date=ch.review_date,
            video_url=(ch.video_url or "").strip() or None,
            is_manual=True,
            created_by=current_user.id,
        )
        db.add(cl)
        created_changes.append(cl)

    await db.commit()
    await db.refresh(pub)
    for cl in created_changes:
        await db.refresh(cl)
        if cl.video_url:
            _schedule_video_url_mirror([cl.id], mapping.id, cl.video_url)

    # Return hydrated publication with computed metrics
    all_pubs = await get_campaign_publications_with_metrics(db, mapping)
    for item in all_pubs:
        if item["publication"].id == pub.id:
            return CampaignPublicationResponse(
                id=item["publication"].id,
                campaign_mapping_id=item["publication"].campaign_mapping_id,
                publication_number=item["publication"].publication_number,
                title=item["publication"].title,
                notes=item["publication"].notes,
                published_at=item["publication"].published_at,
                ended_at=item["publication"].ended_at,
                effective_end_at=item["effective_end_at"],
                created_by_name=_user_display_name(item["publication"].creator or current_user),
                created_at=item["publication"].created_at,
                changes=[_serialize_change_log(c, current_user) for c in (item["publication"].changes or [])],
                metrics=CampaignPublicationMetrics(**item["metrics"]),
            )

    return CampaignPublicationResponse(
        id=pub.id,
        campaign_mapping_id=pub.campaign_mapping_id,
        publication_number=pub.publication_number,
        title=pub.title,
        notes=pub.notes,
        published_at=pub.published_at,
        ended_at=pub.ended_at,
        effective_end_at=pub.ended_at,
        created_by_name=_user_display_name(current_user),
        created_at=pub.created_at,
        changes=[_serialize_change_log(c, current_user) for c in created_changes],
        metrics=None,
    )


@router.patch("/{mapping_id}/publications/{publication_id}", response_model=CampaignPublicationResponse)
async def update_campaign_publication(
    mapping_id: UUID,
    publication_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    pub_in: CampaignPublicationUpdate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    pub = (
        await db.execute(
            select(CampaignPublication)
            .where(
                CampaignPublication.id == publication_id,
                CampaignPublication.campaign_mapping_id == mapping.id,
            )
            .options(selectinload(CampaignPublication.changes))
        )
    ).scalar_one_or_none()
    if not pub:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Publication not found")

    if "title" in pub_in.model_fields_set:
        pub.title = (pub_in.title or "").strip() or None
    if "notes" in pub_in.model_fields_set:
        pub.notes = (pub_in.notes or "").strip() or None
    if "published_at" in pub_in.model_fields_set and pub_in.published_at is not None:
        pub.published_at = pub_in.published_at
        for ch in pub.changes or []:
            ch.effective_at = pub_in.published_at
    if "ended_at" in pub_in.model_fields_set:
        pub.ended_at = pub_in.ended_at

    await db.commit()
    all_pubs = await get_campaign_publications_with_metrics(db, mapping)
    for item in all_pubs:
        if item["publication"].id == pub.id:
            return CampaignPublicationResponse(
                id=item["publication"].id,
                campaign_mapping_id=item["publication"].campaign_mapping_id,
                publication_number=item["publication"].publication_number,
                title=item["publication"].title,
                notes=item["publication"].notes,
                published_at=item["publication"].published_at,
                ended_at=item["publication"].ended_at,
                effective_end_at=item["effective_end_at"],
                created_by_name=_user_display_name(item["publication"].creator),
                created_at=item["publication"].created_at,
                changes=[_serialize_change_log(c) for c in (item["publication"].changes or [])],
                metrics=CampaignPublicationMetrics(**item["metrics"]),
            )
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Publication not found")


@router.delete("/{mapping_id}/publications/{publication_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_campaign_publication(
    mapping_id: UUID,
    publication_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_editor()),
) -> None:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    pub = (
        await db.execute(
            select(CampaignPublication).where(
                CampaignPublication.id == publication_id,
                CampaignPublication.campaign_mapping_id == mapping.id,
            )
        )
    ).scalar_one_or_none()
    if not pub:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Publication not found")
    await db.delete(pub)
    await db.commit()


@router.post(
    "/{mapping_id}/publications/{publication_id}/changes",
    response_model=CampaignChangeLogResponse,
    status_code=status.HTTP_201_CREATED,
)
async def add_change_to_publication(
    mapping_id: UUID,
    publication_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    change_in: CampaignPublicationChangeItemCreate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    pub = (
        await db.execute(
            select(CampaignPublication).where(
                CampaignPublication.id == publication_id,
                CampaignPublication.campaign_mapping_id == mapping.id,
            )
        )
    ).scalar_one_or_none()
    if not pub:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Publication not found")

    cl = CampaignChangeLog(
        campaign_mapping_id=mapping.id,
        publication_id=pub.id,
        category=change_in.category,
        scope="external",
        summary=change_in.summary.strip(),
        previous_value=(change_in.previous_value or "").strip() or None,
        new_value=(change_in.new_value or "").strip() or None,
        reason=(change_in.reason or "").strip() or None,
        effective_at=pub.published_at,
        review_date=change_in.review_date,
        video_url=(change_in.video_url or "").strip() or None,
        is_manual=True,
        created_by=current_user.id,
    )
    db.add(cl)
    await db.commit()
    await db.refresh(cl)
    if cl.video_url:
        _schedule_video_url_mirror([cl.id], mapping.id, cl.video_url)
    return _serialize_change_log(cl, current_user)


# --- Notes (View: all allowed viewers, Write: Super Admin only) ---

@router.get("/{mapping_id}/notes", response_model=List[CampaignNoteResponse])
async def list_campaign_notes(
    mapping_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_viewer()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    rows = (
        await db.execute(
            select(CampaignNote)
            .where(CampaignNote.campaign_mapping_id == mapping.id)
            .options(selectinload(CampaignNote.creator))
            .order_by(CampaignNote.is_pinned.desc(), CampaignNote.created_at.desc())
        )
    ).scalars().all()
    return [
        CampaignNoteResponse(
            id=r.id,
            campaign_mapping_id=r.campaign_mapping_id,
            content=r.content,
            is_pinned=r.is_pinned,
            created_by_name=_user_display_name(r.creator),
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r in rows
    ]


@router.post("/{mapping_id}/notes", response_model=CampaignNoteResponse, status_code=status.HTTP_201_CREATED)
async def create_campaign_note(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    note_in: CampaignNoteCreate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    note = CampaignNote(
        campaign_mapping_id=mapping.id,
        content=note_in.content.strip(),
        is_pinned=note_in.is_pinned,
        created_by=current_user.id,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return CampaignNoteResponse(
        id=note.id,
        campaign_mapping_id=note.campaign_mapping_id,
        content=note.content,
        is_pinned=note.is_pinned,
        created_by_name=_user_display_name(current_user),
        created_at=note.created_at,
        updated_at=note.updated_at,
    )


@router.patch("/{mapping_id}/notes/{note_id}", response_model=CampaignNoteResponse)
async def update_campaign_note(
    mapping_id: UUID,
    note_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    note_in: CampaignNoteUpdate,
    current_user: User = Depends(get_campaign_editor()),
) -> Any:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    note = (
        await db.execute(
            select(CampaignNote)
            .where(
                CampaignNote.id == note_id,
                CampaignNote.campaign_mapping_id == mapping_id,
            )
            .options(selectinload(CampaignNote.creator))
        )
    ).scalar_one_or_none()
    if not note:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found")
    if "content" in note_in.model_fields_set and note_in.content is not None:
        note.content = note_in.content.strip()
    if "is_pinned" in note_in.model_fields_set and note_in.is_pinned is not None:
        note.is_pinned = note_in.is_pinned
    note.updated_at = utc_now()
    await db.commit()
    await db.refresh(note)
    return CampaignNoteResponse(
        id=note.id,
        campaign_mapping_id=note.campaign_mapping_id,
        content=note.content,
        is_pinned=note.is_pinned,
        created_by_name=_user_display_name(note.creator),
        created_at=note.created_at,
        updated_at=note.updated_at,
    )


@router.delete("/{mapping_id}/notes/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_campaign_note(
    mapping_id: UUID,
    note_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_editor()),
) -> None:
    mapping = await _load_mapping(db, mapping_id)
    await _assert_can_view_mapping(db, current_user, mapping)
    note = (
        await db.execute(
            select(CampaignNote).where(
                CampaignNote.id == note_id,
                CampaignNote.campaign_mapping_id == mapping_id,
            )
        )
    ).scalar_one_or_none()
    if not note:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Note not found")
    await db.delete(note)
    await db.commit()
