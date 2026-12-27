"""Typed read tools for Tikun AI. All queries are access-scoped ORM."""
from __future__ import annotations

from datetime import date
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.access_scope import apply_dealership_scope_to_query, get_accessible_dealership_ids
from app.core.permissions import UserRole
from app.models.appointment import Appointment, AppointmentStatus, AppointmentType
from app.models.campaign_mapping import CampaignMapping
from app.models.customer import Customer
from app.models.follow_up import FollowUp, FollowUpStatus
from app.models.lead import Lead
from app.models.lead_campaign import LeadCampaign
from app.models.user import User
from app.services.ai_assistant_resolvers import (
    ResolveError,
    default_pool_for_user,
    parse_date_window,
    resolve_campaign,
    resolve_person,
    resolve_source,
    resolve_stage,
)
from app.services.ai_crm_stats import run_crm_stats


TEAM_ROLES = [
    UserRole.BDC,
    UserRole.DEALERSHIP_ADMIN,
    UserRole.DEALERSHIP_OWNER,
    UserRole.SALESPERSON,
    UserRole.SUPER_ADMIN,
]


def _lead_order():
    return func.coalesce(Lead.last_inbound_at, Lead.created_at).desc()


def _person_name(user: Optional[User]) -> Optional[str]:
    if not user:
        return None
    return f"{user.first_name or ''} {user.last_name or ''}".strip() or None


async def search_leads(
    db: AsyncSession,
    user: User,
    args: dict,
    tz_name: str,
) -> Dict[str, Any]:
    from app.api.v1.endpoints.leads import _build_leads_list_select, enrich_leads_with_relations

    try:
        pool = default_pool_for_user(user, args.get("pool"))
        stage = await resolve_stage(
            db, user, stage_id=args.get("stage_id"), stage_name=args.get("stage") or args.get("stage_name")
        )
        source = resolve_source(args.get("source")) if args.get("source") else None
        campaign = await resolve_campaign(
            db,
            user,
            campaign_id=args.get("campaign_mapping_id"),
            campaign_name=args.get("campaign") or args.get("campaign_name"),
        )
        assigned = None
        if args.get("assigned_to") or args.get("assigned_to_name"):
            assigned = await resolve_person(
                db,
                user,
                user_id=args.get("assigned_to"),
                name=args.get("assigned_to_name"),
            )
        bdc_agent = None
        if args.get("bdc_agent_id") or args.get("bdc_agent_name"):
            bdc_agent = await resolve_person(
                db,
                user,
                user_id=args.get("bdc_agent_id"),
                name=args.get("bdc_agent_name"),
                roles=[UserRole.BDC],
            )
        date_from, date_to, date_label = parse_date_window(
            date_from=args.get("date_from"),
            date_to=args.get("date_to"),
            period=args.get("period"),
            tz_name=tz_name,
        )
    except ResolveError as exc:
        return {"error": exc.message}

    accessible = await get_accessible_dealership_ids(db, user)
    page_size = min(int(args.get("page_size") or 20), 50)

    query_pool = pool
    bdc_mine = user.role == UserRole.BDC and pool == "mine"
    if bdc_mine:
        query_pool = None

    query = _build_leads_list_select(
        user,
        accessible,
        pool=query_pool,
        assigned_to=assigned.id if assigned else None,
        bdc_agent_id=bdc_agent.id if bdc_agent else None,
        stage_id=stage.id if stage else None,
        source=source,
        search=args.get("search"),
        is_active=args.get("is_active"),
        date_from=date_from,
        date_to=date_to,
        intake=args.get("intake"),
        fresh_only=args.get("fresh_only"),
        campaign_mapping_id=campaign.id if campaign else None,
        down_min=args.get("down_min"),
        down_max=args.get("down_max"),
        has_license=args.get("has_license"),
        has_ssn_stip=args.get("has_ssn_stip"),
        has_dl_stip=args.get("has_dl_stip"),
        is_business=args.get("is_business"),
        language=args.get("language"),
        dealership_id=None,
    )
    if bdc_mine:
        query = query.where(
            or_(Lead.bdc_assigned_to_id == user.id, Lead.assigned_to == user.id)
        )

    outcome = str(args.get("outcome") or "").strip().lower()
    if outcome in {"sold", "sale", "won"}:
        outcome = "converted"
    if outcome == "converted":
        query = query.where(Lead.outcome == "converted")
    elif outcome == "lost":
        query = query.where(Lead.outcome == "lost")
    elif outcome == "open":
        query = query.where(or_(Lead.outcome.is_(None), Lead.outcome.notin_(["converted", "lost"])))
    elif outcome:
        return {"error": "outcome must be converted, lost, or open."}

    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar() or 0
    query = query.order_by(_lead_order()).limit(page_size)
    leads = list((await db.execute(query)).scalars().all())
    enriched = await enrich_leads_with_relations(db, leads)

    rows = []
    lead_ids = []
    for item in enriched[:page_size]:
        if isinstance(item, dict):
            cust = item.get("customer") or {}
            stage_info = item.get("stage") or {}
            assigned_user = item.get("assigned_to_user") or {}
            bdc_user = item.get("bdc_assigned_to_user") or {}
            lead_id = str(item.get("id"))
            rows.append(
                {
                    "id": lead_id,
                    "name": f"{cust.get('first_name') or ''} {cust.get('last_name') or ''}".strip() or "Unknown",
                    "phone": cust.get("phone"),
                    "stage": stage_info.get("display_name") or stage_info.get("name"),
                    "source": item.get("source"),
                    "outcome": item.get("outcome"),
                    "is_active": item.get("is_active"),
                    "down_payment": item.get("down_payment"),
                    "has_ssn_stip": item.get("has_ssn_stip"),
                    "has_dl_stip": item.get("has_dl_stip"),
                    "is_business": item.get("is_business"),
                    "assigned_to_name": (
                        f"{assigned_user.get('first_name') or ''} {assigned_user.get('last_name') or ''}".strip()
                        or None
                    ),
                    "bdc_assigned_to_name": (
                        f"{bdc_user.get('first_name') or ''} {bdc_user.get('last_name') or ''}".strip()
                        or None
                    ),
                    "created_at": item.get("created_at"),
                    "last_inbound_at": item.get("last_inbound_at"),
                }
            )
        else:
            cust = getattr(item, "customer", None)
            lead_id = str(item.id)
            rows.append(
                {
                    "id": lead_id,
                    "name": (
                        f"{getattr(cust, 'first_name', '') or ''} {getattr(cust, 'last_name', '') or ''}".strip()
                        or "Unknown"
                    ),
                    "phone": getattr(cust, "phone", None),
                    "stage": getattr(getattr(item, "stage", None), "display_name", None)
                    or getattr(getattr(item, "stage", None), "name", None),
                    "source": item.source.value if getattr(item, "source", None) else None,
                    "outcome": item.outcome,
                    "is_active": item.is_active,
                    "down_payment": float(item.down_payment) if item.down_payment is not None else None,
                    "has_ssn_stip": bool(item.has_ssn_stip),
                    "has_dl_stip": bool(item.has_dl_stip),
                    "is_business": getattr(item, "is_business", None),
                    "created_at": item.created_at.isoformat() if item.created_at else None,
                    "last_inbound_at": item.last_inbound_at.isoformat() if item.last_inbound_at else None,
                }
            )
        lead_ids.append(lead_id)

    filter_params = {
        k: v
        for k, v in {
            "pool": pool,
            "search": args.get("search"),
            "stage_id": str(stage.id) if stage else None,
            "stage": stage.display_name if stage else None,
            "source": source.value if source else None,
            "campaign_mapping_id": str(campaign.id) if campaign else None,
            "campaign": str(campaign.id) if campaign else None,
            "assigned_to": str(assigned.id) if assigned else None,
            "bdc_agent_id": str(bdc_agent.id) if bdc_agent else None,
            "date_from": date_from.isoformat() if date_from else None,
            "date_to": date_to.isoformat() if date_to else None,
            "period": date_label,
            "outcome": outcome or None,
            "down_min": args.get("down_min"),
            "down_max": args.get("down_max"),
            "has_ssn_stip": args.get("has_ssn_stip"),
            "has_dl_stip": args.get("has_dl_stip"),
            "is_business": args.get("is_business"),
            "is_active": args.get("is_active"),
            "language": args.get("language"),
        }.items()
        if v is not None
    }
    data_used = ", ".join(f"{k.replace('_', ' ')}: {v}" for k, v in filter_params.items()) or "all leads you can see"
    return {
        "total": total,
        "returned": len(rows),
        "leads": rows,
        "lead_ids": lead_ids,
        "filter_params": filter_params,
        "data_used": data_used,
    }


async def summarize_leads(db: AsyncSession, user: User, args: dict, tz_name: str) -> Dict[str, Any]:
    payload = dict(args or {})
    if not isinstance(payload.get("filters"), dict):
        top_level = {
            key: payload[key]
            for key in (
                "pool",
                "stage",
                "stage_name",
                "stage_id",
                "source",
                "campaign",
                "campaign_name",
                "campaign_mapping_id",
                "period",
                "date_from",
                "date_to",
                "outcome",
                "is_active",
                "has_stip",
                "has_ssn_stip",
                "has_dl_stip",
                "has_license",
                "is_business",
                "down_min",
                "down_max",
                "language",
            )
            if key in payload
        }
        if top_level:
            payload["filters"] = top_level
    # Resolve human filters into the stats engine's expected keys.
    try:
        for key in ("filters", "numerator", "denominator"):
            block = payload.get(key)
            if isinstance(block, dict):
                payload[key] = await _normalize_stat_filters(db, user, block, tz_name)
        counts = payload.get("counts")
        if isinstance(counts, list):
            normalized = []
            for item in counts:
                if isinstance(item, dict):
                    filters = item.get("filters") or item
                    normalized.append(
                        {
                            "name": item.get("name") or "count",
                            "filters": await _normalize_stat_filters(db, user, filters, tz_name),
                        }
                    )
            payload["counts"] = normalized
    except ResolveError as exc:
        return {"error": exc.message}

    # Date windows become created_within_days only as fallback; prefer explicit dates via search.
    result = await run_crm_stats(db, user, payload)
    if result.get("error"):
        return result
    result["data_used"] = result.get("scope") or "leads you can see"
    return result


async def _normalize_stat_filters(
    db: AsyncSession, user: User, raw: Dict[str, Any], tz_name: str
) -> Dict[str, Any]:
    filters = dict(raw or {})
    if filters.get("source"):
        source = resolve_source(filters["source"])
        filters["source"] = source.value if source else filters["source"]
    if filters.get("stage") or filters.get("stage_name") or filters.get("stage_id"):
        stage = await resolve_stage(
            db,
            user,
            stage_id=filters.get("stage_id"),
            stage_name=filters.get("stage") or filters.get("stage_name"),
        )
        if stage:
            filters["stage"] = stage.name
    date_from, date_to, label = parse_date_window(
        date_from=filters.get("date_from"),
        date_to=filters.get("date_to"),
        period=filters.get("period"),
        tz_name=tz_name,
    )
    if date_from:
        filters["date_from"] = date_from.isoformat()
    if date_to:
        filters["date_to"] = date_to.isoformat()
    if label:
        filters["period_label"] = label
    if filters.get("campaign") or filters.get("campaign_name") or filters.get("campaign_mapping_id"):
        campaign = await resolve_campaign(
            db,
            user,
            campaign_id=filters.get("campaign_mapping_id"),
            campaign_name=filters.get("campaign") or filters.get("campaign_name"),
        )
        if campaign:
            filters["campaign_mapping_id"] = str(campaign.id)
    return filters


async def list_team(db: AsyncSession, user: User, args: Optional[dict] = None) -> Dict[str, Any]:
    args = args or {}
    scope = await get_accessible_dealership_ids(db, user)
    stmt = select(User).where(User.is_active == True, User.role.in_(TEAM_ROLES))  # noqa: E712
    if scope is not None:
        if not scope:
            return {"people": []}
        stmt = stmt.where(User.dealership_id.in_(scope))
    role_filter = str(args.get("role") or "").strip().lower()
    if role_filter:
        try:
            stmt = stmt.where(User.role == UserRole(role_filter))
        except ValueError:
            return {"error": "role must be bdc, dealership_admin, or super_admin"}
    rows = list((await db.execute(stmt.order_by(User.first_name).limit(100))).scalars().all())
    people = [
        {
            "id": str(u.id),
            "name": _person_name(u),
            "role": u.role.value if hasattr(u.role, "value") else str(u.role),
        }
        for u in rows
    ]
    return {"people": people, "salespersons": people}


async def search_appointments(
    db: AsyncSession, user: User, args: dict, tz_name: str
) -> Dict[str, Any]:
    try:
        date_from, date_to, date_label = parse_date_window(
            date_from=args.get("date_from"),
            date_to=args.get("date_to"),
            period=args.get("period") or ("today" if args.get("today_only") else None),
            tz_name=tz_name,
        )
        status = None
        if args.get("status"):
            raw_status = str(args["status"]).strip().lower().replace("-", "_").replace(" ", "_")
            if raw_status in {"noshow", "no_show"}:
                raw_status = "no_show"
            try:
                status = AppointmentStatus(raw_status)
            except ValueError as exc:
                raise ResolveError(
                    "Appointment status must be scheduled, confirmed, arrived, in_showroom, in_progress, completed, cancelled, no_show, rescheduled, or sold."
                ) from exc
        appt_type = None
        if args.get("appointment_type"):
            try:
                appt_type = AppointmentType(str(args["appointment_type"]).strip().lower())
            except ValueError as exc:
                raise ResolveError("appointment_type must be phone_call, email, in_person, video_call, or other.") from exc
    except ResolveError as exc:
        return {"error": exc.message}

    accessible = await get_accessible_dealership_ids(db, user)
    stmt = (
        select(Appointment)
        .options(selectinload(Appointment.lead).selectinload(Lead.customer))
        .order_by(Appointment.scheduled_at.asc())
    )
    count_stmt = select(func.count(Appointment.id))
    if accessible is not None:
        if user.role == UserRole.SALESPERSON:
            stmt = stmt.where(Appointment.assigned_to == user.id)
            count_stmt = count_stmt.where(Appointment.assigned_to == user.id)
        else:
            stmt = apply_dealership_scope_to_query(stmt, accessible, Appointment.dealership_id)
            count_stmt = apply_dealership_scope_to_query(count_stmt, accessible, Appointment.dealership_id)
    if status:
        stmt = stmt.where(Appointment.status == status)
        count_stmt = count_stmt.where(Appointment.status == status)
    if appt_type:
        stmt = stmt.where(Appointment.appointment_type == appt_type)
        count_stmt = count_stmt.where(Appointment.appointment_type == appt_type)
    if date_from:
        stmt = stmt.where(Appointment.scheduled_at >= date_from)
        count_stmt = count_stmt.where(Appointment.scheduled_at >= date_from)
    if date_to:
        stmt = stmt.where(Appointment.scheduled_at <= date_to)
        count_stmt = count_stmt.where(Appointment.scheduled_at <= date_to)

    total = int((await db.execute(count_stmt)).scalar() or 0)
    limit = min(int(args.get("limit") or 20), 50)
    rows = list((await db.execute(stmt.limit(limit))).scalars().all())

    status_rows = (
        await db.execute(
            count_stmt.with_only_columns(cast(Appointment.status, String), func.count(Appointment.id)).group_by(
                Appointment.status
            )
        )
    ).all()
    by_status = {str(row[0]): int(row[1] or 0) for row in status_rows}

    items = []
    for appt in rows:
        lead = appt.lead
        customer = getattr(lead, "customer", None) if lead else None
        items.append(
            {
                "id": str(appt.id),
                "lead_id": str(appt.lead_id) if appt.lead_id else None,
                "lead_name": (
                    f"{getattr(customer, 'first_name', '') or ''} {getattr(customer, 'last_name', '') or ''}".strip()
                    or None
                ),
                "scheduled_at": appt.scheduled_at.isoformat() if appt.scheduled_at else None,
                "status": appt.status.value if hasattr(appt.status, "value") else str(appt.status),
                "appointment_type": (
                    appt.appointment_type.value
                    if hasattr(appt.appointment_type, "value")
                    else str(appt.appointment_type)
                ),
            }
        )
    data_used = date_label or "all dates"
    if status:
        data_used += f", status {status.value}"
    return {
        "total": total,
        "by_status": by_status,
        "appointments": items,
        "data_used": data_used,
        "note": "Check-ins are showroom visits, not an appointment status.",
    }


async def search_follow_ups(
    db: AsyncSession, user: User, args: dict, tz_name: str
) -> Dict[str, Any]:
    try:
        date_from, date_to, date_label = parse_date_window(
            date_from=args.get("date_from"),
            date_to=args.get("date_to"),
            period=args.get("period"),
            tz_name=tz_name,
        )
        status = None
        if args.get("status"):
            raw = str(args["status"]).strip().lower()
            try:
                status = FollowUpStatus(raw)
            except ValueError as exc:
                raise ResolveError("Follow-up status must be pending, completed, missed, or cancelled.") from exc
    except ResolveError as exc:
        return {"error": exc.message}

    accessible = await get_accessible_dealership_ids(db, user)
    stmt = (
        select(FollowUp)
        .join(Lead, FollowUp.lead_id == Lead.id)
        .options(selectinload(FollowUp.lead).selectinload(Lead.customer))
        .order_by(FollowUp.scheduled_at.asc())
    )
    if accessible is not None:
        stmt = apply_dealership_scope_to_query(stmt, accessible, Lead.dealership_id)
        if user.role == UserRole.SALESPERSON:
            stmt = stmt.where(or_(FollowUp.assigned_to == user.id, Lead.assigned_to == user.id))
    if status:
        stmt = stmt.where(FollowUp.status == status)
    if args.get("overdue"):
        from app.core.timezone import utc_now

        stmt = stmt.where(FollowUp.status == FollowUpStatus.PENDING, FollowUp.scheduled_at < utc_now())
    if date_from:
        stmt = stmt.where(FollowUp.scheduled_at >= date_from)
    if date_to:
        stmt = stmt.where(FollowUp.scheduled_at <= date_to)
    if args.get("pool") == "mine" or (user.role == UserRole.BDC and args.get("pool") == "mine"):
        stmt = stmt.where(FollowUp.assigned_to == user.id)

    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0)
    limit = min(int(args.get("limit") or 20), 50)
    rows = list((await db.execute(stmt.limit(limit))).scalars().all())
    items = []
    for fu in rows:
        lead = fu.lead
        customer = getattr(lead, "customer", None) if lead else None
        items.append(
            {
                "id": str(fu.id),
                "lead_id": str(fu.lead_id),
                "lead_name": (
                    f"{getattr(customer, 'first_name', '') or ''} {getattr(customer, 'last_name', '') or ''}".strip()
                    or None
                ),
                "scheduled_at": fu.scheduled_at.isoformat() if fu.scheduled_at else None,
                "status": fu.status.value if hasattr(fu.status, "value") else str(fu.status),
                "notes": (fu.notes or "")[:180] or None,
            }
        )
    return {
        "total": total,
        "follow_ups": items,
        "data_used": date_label or (status.value if status else "follow-ups you can see"),
    }


async def campaign_performance(
    db: AsyncSession, user: User, args: dict, tz_name: str
) -> Dict[str, Any]:
    from app.core.permissions import Permission, has_permission
    from app.services.campaign_analytics_service import get_campaigns_metrics_map

    if not (
        has_permission(user.role, Permission.VIEW_DEALERSHIP_REPORTS)
        or has_permission(user.role, Permission.VIEW_SYSTEM_REPORTS)
        or user.role == UserRole.BDC
    ):
        return {"error": "You do not have permission to view campaign performance."}

    try:
        campaign = await resolve_campaign(
            db,
            user,
            campaign_id=args.get("campaign_mapping_id"),
            campaign_name=args.get("campaign") or args.get("campaign_name") or args.get("search"),
        )
        date_from, date_to, date_label = parse_date_window(
            date_from=args.get("date_from"),
            date_to=args.get("date_to"),
            period=args.get("period"),
            tz_name=tz_name,
        )
    except ResolveError as exc:
        return {"error": exc.message}

    scope = await get_accessible_dealership_ids(db, user)
    stmt = select(CampaignMapping).where(CampaignMapping.is_active == True)  # noqa: E712
    if campaign:
        stmt = stmt.where(CampaignMapping.id == campaign.id)
    elif scope is not None:
        if not scope:
            return {"campaigns": [], "data_used": "no campaign access"}
        stmt = stmt.where(
            (CampaignMapping.dealership_id.is_(None)) | (CampaignMapping.dealership_id.in_(scope))
        )
    mappings = list((await db.execute(stmt.order_by(CampaignMapping.display_name).limit(25))).scalars().all())
    if not mappings:
        return {"error": "No matching campaigns found.", "campaigns": []}

    start_d: Optional[date] = date_from.date() if date_from else None
    end_d: Optional[date] = date_to.date() if date_to else None
    metrics = await get_campaigns_metrics_map(db, {m.id for m in mappings}, start_d, end_d)
    rows = []
    for mapping in mappings:
        data = metrics.get(mapping.id) or {}
        rows.append(
            {
                "id": str(mapping.id),
                "name": mapping.display_name,
                "leads": data.get("leads") or data.get("lead_count") or data.get("total_leads"),
                "interested": data.get("interested"),
                "converted": data.get("converted") or data.get("sold"),
                "spend": data.get("spend") or data.get("total_spend"),
                "cpl": data.get("cpl"),
                "appointments": data.get("appointments") or data.get("appt_set"),
            }
        )
    return {
        "campaigns": rows,
        "data_used": date_label or "all available campaign dates",
        "note": "Metrics come from stored campaign analytics. Missing values mean that metric is not available.",
    }
