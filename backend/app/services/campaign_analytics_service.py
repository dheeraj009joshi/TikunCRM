"""
Campaign-Level Analytics Service.

Computes fast, consistent funnel and cost metrics per CampaignMapping
using the exact same definitions as lead_cohort_analytics_service.py.
Accounts for both primary Lead.campaign_mapping_id and multi-campaign
LeadCampaign links so repeat customers appear in every campaign they entered.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import re
from typing import Any, Dict, List, Optional, Set, Tuple
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.activity import Activity, ActivityType
from app.models.appointment import Appointment, AppointmentStatus
from app.models.campaign_extensions import CampaignChangeLog, CampaignSpendEntry
from app.models.customer import Customer
from app.models.lead import Lead
from app.models.lead_campaign import LeadCampaign
from app.models.lead_stage import LeadStage
from app.models.lead_stip_document import LeadStipDocument
from app.models.customer_stip_document import CustomerStipDocument
from app.models.user import User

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

WORK_ACTIVITY_TYPES = {
    ActivityType.CALL_LOGGED,
    ActivityType.SMS_SENT,
    ActivityType.EMAIL_SENT,
    ActivityType.WHATSAPP_SENT,
    ActivityType.NOTE_ADDED,
    ActivityType.STATUS_CHANGED,
    ActivityType.APPOINTMENT_SCHEDULED,
}


def _pct(num: int, den: int) -> float:
    if den <= 0:
        return 0.0
    return round((num / den) * 100.0, 1)


def _date_bounds(
    date_from: Optional[date],
    date_to: Optional[date],
) -> Tuple[Optional[datetime], Optional[datetime]]:
    start_dt = (
        datetime.combine(date_from, time.min, tzinfo=timezone.utc)
        if date_from
        else None
    )
    end_dt = (
        datetime.combine(date_to, time.max, tzinfo=timezone.utc)
        if date_to
        else None
    )
    return start_dt, end_dt


async def _load_campaign_lead_links(
    db: AsyncSession,
    mapping_ids: Set[UUID],
    start_dt: Optional[datetime],
    end_dt: Optional[datetime],
) -> Dict[UUID, Set[UUID]]:
    """
    Return {mapping_id: set(lead_id)} combining Lead.campaign_mapping_id
    and LeadCampaign.campaign_mapping_id, filtered by lead created_at if bounds given.
    """
    if not mapping_ids:
        return {}

    links: Dict[UUID, Set[UUID]] = defaultdict(set)

    # 1. Primary campaign_mapping_id on leads
    q1 = select(Lead.campaign_mapping_id, Lead.id).where(
        Lead.campaign_mapping_id.in_(mapping_ids)
    )
    if start_dt is not None:
        q1 = q1.where(Lead.created_at >= start_dt)
    if end_dt is not None:
        q1 = q1.where(Lead.created_at <= end_dt)

    for mid, lid in (await db.execute(q1)).all():
        if mid is not None:
            links[mid].add(lid)

    # 2. Multi-campaign associations in lead_campaigns
    q2 = (
        select(LeadCampaign.campaign_mapping_id, LeadCampaign.lead_id)
        .join(Lead, Lead.id == LeadCampaign.lead_id)
        .where(LeadCampaign.campaign_mapping_id.in_(mapping_ids))
    )
    if start_dt is not None:
        q2 = q2.where(
            or_(LeadCampaign.added_at >= start_dt, Lead.created_at >= start_dt)
        )
    if end_dt is not None:
        q2 = q2.where(
            or_(LeadCampaign.added_at <= end_dt, Lead.created_at <= end_dt)
        )

    for mid, lid in (await db.execute(q2)).all():
        if mid is not None:
            links[mid].add(lid)

    return links


async def get_campaigns_metrics_map(
    db: AsyncSession,
    mapping_ids: Set[UUID],
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
) -> Dict[UUID, Dict[str, Any]]:
    """
    Batch compute key funnel + spend metrics for a set of campaign mappings.
    """
    if not mapping_ids:
        return {}

    start_dt, end_dt = _date_bounds(date_from, date_to)
    links = await _load_campaign_lead_links(db, mapping_ids, start_dt, end_dt)

    all_lead_ids: Set[UUID] = set()
    for lids in links.values():
        all_lead_ids.update(lids)

    # Load lead basics + stages
    leads_by_id: Dict[UUID, Any] = {}
    stages_by_id: Dict[UUID, LeadStage] = {}
    worked_lead_ids: Set[UUID] = set()
    appt_set_lead_ids: Set[UUID] = set()
    showed_lead_ids: Set[UUID] = set()
    no_show_lead_ids: Set[UUID] = set()

    if all_lead_ids:
        stage_rows = (await db.execute(select(LeadStage))).scalars().all()
        stages_by_id = {s.id: s for s in stage_rows}

        lead_rows = (
            await db.execute(
                select(
                    Lead.id,
                    Lead.stage_id,
                    Lead.outcome,
                    Lead.created_at,
                    Lead.last_inbound_at,
                    Lead.first_contacted_at,
                    Lead.partner_store_id,
                    Lead.customer_id,
                ).where(Lead.id.in_(all_lead_ids))
            )
        ).all()
        for r in lead_rows:
            leads_by_id[r.id] = r
            st = stages_by_id.get(r.stage_id)
            if r.first_contacted_at is not None or (st and st.name.lower() != "new"):
                worked_lead_ids.add(r.id)

        # Worked via activities
        act_rows = (
            await db.execute(
                select(Activity.lead_id)
                .where(
                    Activity.lead_id.in_(all_lead_ids),
                    Activity.type.in_(WORK_ACTIVITY_TYPES),
                )
                .distinct()
            )
        ).all()
        for (lid,) in act_rows:
            if lid:
                worked_lead_ids.add(lid)

        # Appointments
        appt_rows = (
            await db.execute(
                select(Appointment.lead_id, Appointment.status).where(
                    Appointment.lead_id.in_(all_lead_ids)
                )
            )
        ).all()
        for lid, st_val in appt_rows:
            if not lid:
                continue
            if st_val in APPT_SET_STATUSES:
                appt_set_lead_ids.add(lid)
            if st_val in APPT_SHOWED_STATUSES:
                showed_lead_ids.add(lid)
            if st_val == AppointmentStatus.NO_SHOW:
                no_show_lead_ids.add(lid)

    # Spend aggregation per campaign
    spend_q = select(
        CampaignSpendEntry.campaign_mapping_id,
        func.coalesce(func.sum(CampaignSpendEntry.amount), 0),
        func.coalesce(func.sum(CampaignSpendEntry.impressions), 0),
        func.coalesce(func.sum(CampaignSpendEntry.clicks), 0),
    ).where(CampaignSpendEntry.campaign_mapping_id.in_(mapping_ids))
    if date_from is not None:
        spend_q = spend_q.where(CampaignSpendEntry.spend_date >= date_from)
    if date_to is not None:
        spend_q = spend_q.where(CampaignSpendEntry.spend_date <= date_to)
    spend_q = spend_q.group_by(CampaignSpendEntry.campaign_mapping_id)

    spend_map: Dict[UUID, Tuple[float, int, int]] = {}
    for mid, amt, imps, clicks in (await db.execute(spend_q)).all():
        spend_map[mid] = (float(amt or 0), int(imps or 0), int(clicks or 0))

    # Build per-campaign summary
    out: Dict[UUID, Dict[str, Any]] = {}
    for mid in mapping_ids:
        lids = links.get(mid, set())
        total = len(lids)
        worked = 0
        interested = 0
        appt_set = 0
        showed = 0
        no_show = 0
        converted = 0
        lost = 0
        partner_sent = 0
        first_lead_at: Optional[datetime] = None
        last_lead_at: Optional[datetime] = None

        for lid in lids:
            lr = leads_by_id.get(lid)
            if not lr:
                continue
            st = stages_by_id.get(lr.stage_id)
            st_name = (st.name.lower() if st else "")
            is_conv = (lr.outcome or "").lower() == "converted" or st_name == "converted"
            is_int = is_conv or st_name in INTERESTED_STAGE_NAMES
            is_lost = (not is_conv) and (
                (lr.outcome or "").lower() == "lost" or st_name in LOST_STAGE_NAMES
            )

            if lid in worked_lead_ids or is_int or is_conv:
                worked += 1
            if is_int:
                interested += 1
            if lid in appt_set_lead_ids:
                appt_set += 1
            if lid in showed_lead_ids:
                showed += 1
            if lid in no_show_lead_ids and lid not in showed_lead_ids:
                no_show += 1
            if is_conv:
                converted += 1
            if is_lost:
                lost += 1
            if lr.partner_store_id is not None:
                partner_sent += 1

            ts = lr.last_inbound_at or lr.created_at
            if lr.created_at and (first_lead_at is None or lr.created_at < first_lead_at):
                first_lead_at = lr.created_at
            if ts and (last_lead_at is None or ts > last_lead_at):
                last_lead_at = ts

        total_spend, impressions, clicks = spend_map.get(mid, (0.0, 0, 0))
        cpl = round(total_spend / total, 2) if (total_spend > 0 and total > 0) else None
        cost_per_appt = round(total_spend / appt_set, 2) if (total_spend > 0 and appt_set > 0) else None
        cost_per_sale = round(total_spend / converted, 2) if (total_spend > 0 and converted > 0) else None

        out[mid] = {
            "total_leads": total,
            "worked": worked,
            "worked_pct": _pct(worked, total),
            "interested": interested,
            "interested_pct": _pct(interested, total),
            "partner_sent": partner_sent,
            "appt_set": appt_set,
            "appt_set_pct": _pct(appt_set, total),
            "showed_up": showed,
            "show_rate_pct": _pct(showed, appt_set),
            "no_show": no_show,
            "converted": converted,
            "converted_pct": _pct(converted, total),
            "lost": lost,
            "lost_pct": _pct(lost, total),
            "first_lead_at": first_lead_at,
            "last_lead_at": last_lead_at,
            "total_spend": round(total_spend, 2),
            "impressions": impressions,
            "clicks": clicks,
            "cpl": cpl,
            "cost_per_appt": cost_per_appt,
            "cost_per_sale": cost_per_sale,
        }

    return out


def _format_period_label(start_d: date, end_d: date) -> str:
    if start_d.month == end_d.month and start_d.year == end_d.year:
        return f"{start_d.strftime('%b')} {start_d.day} – {end_d.day}"
    return f"{start_d.strftime('%b')} {start_d.day} – {end_d.strftime('%b')} {end_d.day}"


def _parse_money_value(raw: Optional[str]) -> Optional[float]:
    if not raw:
        return None
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)", raw.replace(",", ""))
    if not m:
        return None
    try:
        return float(m.group(1))
    except ValueError:
        return None


PERFORMANCE_COMPARISON_CATEGORIES = {"budget", "audience", "ad_copy", "schedule"}


def build_change_comparisons(
    daily_leads_by_date: Dict[date, int],
    daily_spend_by_date: Dict[date, float],
    change_logs: List[Any],
    *,
    default_daily_budget: Optional[float] = None,
    window_days: int = 3,
    today: Optional[date] = None,
) -> List[Dict[str, Any]]:
    """Compute symmetric Before vs After (Spend, Leads, CPL) around meaningful logged changes.

    Skips non-performance changes (like display name renames), never includes future dates,
    and omits comparisons where neither period has any real leads or logged spend.
    """
    ref_today = today or utc_now().date()
    comparisons: List[Dict[str, Any]] = []
    for log in change_logs[:10]:
        category = str(getattr(log, "category", "") or "").lower()
        if category not in PERFORMANCE_COMPARISON_CATEGORIES:
            continue
        eff_at = getattr(log, "effective_at", None)
        if not eff_at:
            continue
        eff_date = eff_at.date() if isinstance(eff_at, datetime) else eff_at
        after_start = eff_date + timedelta(days=1)
        if after_start > ref_today:
            # Change happened today or in the future — wait until at least 1 full day of post-change data exists
            continue
        after_end = min(eff_date + timedelta(days=window_days), ref_today)
        actual_days = (after_end - after_start).days + 1
        before_end = eff_date - timedelta(days=1)
        before_start = eff_date - timedelta(days=actual_days)

        prev_rate = _parse_money_value(getattr(log, "previous_value", None)) if category == "budget" else None
        new_rate = _parse_money_value(getattr(log, "new_value", None)) if category == "budget" else None

        def _window_stats(start_d: date, end_d: date, fallback_daily_rate: Optional[float]) -> Dict[str, Any]:
            leads_cnt = 0
            logged_spend = 0.0
            has_spend = False
            cursor = start_d
            days = 0
            while cursor <= end_d:
                days += 1
                leads_cnt += daily_leads_by_date.get(cursor, 0)
                if cursor in daily_spend_by_date:
                    logged_spend += daily_spend_by_date[cursor]
                    has_spend = True
                cursor += timedelta(days=1)

            spend_estimated = False
            if has_spend:
                spend_val = round(logged_spend, 2)
            elif fallback_daily_rate is not None and fallback_daily_rate > 0:
                spend_val = round(fallback_daily_rate * days, 2)
                spend_estimated = True
            else:
                spend_val = 0.0

            cpl = round(spend_val / leads_cnt, 2) if (leads_cnt > 0 and spend_val > 0) else None
            return {
                "period_label": _format_period_label(start_d, end_d),
                "start_date": start_d.isoformat(),
                "end_date": end_d.isoformat(),
                "spend": spend_val,
                "spend_estimated": spend_estimated,
                "leads": leads_cnt,
                "cpl": cpl,
            }

        before_stats = _window_stats(before_start, before_end, prev_rate or default_daily_budget)
        after_stats = _window_stats(after_start, after_end, new_rate or default_daily_budget)

        # Skip empty comparisons (no leads and no actual logged spend on either side)
        has_real_activity = (
            before_stats["leads"] > 0
            or after_stats["leads"] > 0
            or (before_stats["spend"] > 0 and not before_stats["spend_estimated"])
            or (after_stats["spend"] > 0 and not after_stats["spend_estimated"])
        )
        if not has_real_activity:
            continue

        comparisons.append(
            {
                "change_log_id": str(log.id),
                "summary": log.summary,
                "category": log.category,
                "effective_date": eff_date.isoformat(),
                "before": before_stats,
                "after": after_stats,
            }
        )
    return comparisons


async def get_campaign_detail_analytics(
    db: AsyncSession,
    mapping_id: UUID,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    stage_filter: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    default_daily_budget: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Full analytics payload for one campaign:
    - summary funnel + spend/CPL
    - daily_trend (leads, interested, converted, spend)
    - stage_breakdown
    - paginated leads list with customer, stage, agent, appt/sale outcome
    """
    start_dt, end_dt = _date_bounds(date_from, date_to)
    metrics_map = await get_campaigns_metrics_map(db, {mapping_id}, date_from, date_to)
    summary = metrics_map.get(mapping_id, {})

    links = await _load_campaign_lead_links(db, {mapping_id}, start_dt, end_dt)
    lead_ids = links.get(mapping_id, set())

    stages = {s.id: s for s in (await db.execute(select(LeadStage))).scalars().all()}

    # Load stips count for funnel
    stips_lead_ids: Set[UUID] = set()
    if lead_ids:
        s1 = (
            await db.execute(
                select(LeadStipDocument.lead_id)
                .where(LeadStipDocument.lead_id.in_(lead_ids))
                .distinct()
            )
        ).all()
        for (lid,) in s1:
            if lid:
                stips_lead_ids.add(lid)

    # Load leads with customer & assigned agent
    leads_full: List[Any] = []
    if lead_ids:
        lead_rows = (
            await db.execute(
                select(
                    Lead.id,
                    Lead.customer_id,
                    Lead.stage_id,
                    Lead.outcome,
                    Lead.assigned_to,
                    Lead.bdc_assigned_to_id,
                    Lead.created_at,
                    Lead.last_inbound_at,
                    Lead.is_starred,
                    Lead.language,
                    Lead.partner_store_id,
                    Customer.first_name,
                    Customer.last_name,
                    Customer.phone,
                    Customer.email,
                    Customer.postal_code,
                )
                .join(Customer, Customer.id == Lead.customer_id)
                .where(Lead.id.in_(lead_ids))
                .order_by(Lead.created_at.desc())
            )
        ).all()
        leads_full = list(lead_rows)

        # Also check customer-level stips
        cust_ids = {r.customer_id for r in leads_full if r.customer_id}
        if cust_ids:
            cust_with_stips = {
                cid
                for (cid,) in (
                    await db.execute(
                        select(CustomerStipDocument.customer_id)
                        .where(CustomerStipDocument.customer_id.in_(cust_ids))
                        .distinct()
                    )
                ).all()
            }
            for r in leads_full:
                if r.customer_id in cust_with_stips:
                    stips_lead_ids.add(r.id)

    summary["stips"] = len(stips_lead_ids)
    summary["stips_pct"] = _pct(len(stips_lead_ids), summary.get("total_leads", 0))

    # Stage breakdown + daily leads trend
    stage_counts: Dict[UUID, int] = defaultdict(int)
    daily_leads: Dict[str, Dict[str, Any]] = defaultdict(
        lambda: {"leads": 0, "interested": 0, "converted": 0, "spend": 0.0}
    )

    for r in leads_full:
        stage_counts[r.stage_id] += 1
        day_key = (r.created_at.date().isoformat() if r.created_at else "unknown")
        daily_leads[day_key]["leads"] += 1
        st = stages.get(r.stage_id)
        st_name = st.name.lower() if st else ""
        is_conv = (r.outcome or "").lower() == "converted" or st_name == "converted"
        is_int = is_conv or st_name in INTERESTED_STAGE_NAMES
        if is_int:
            daily_leads[day_key]["interested"] += 1
        if is_conv:
            daily_leads[day_key]["converted"] += 1

    # Merge daily spend into daily_trend
    spend_q = select(CampaignSpendEntry.spend_date, func.sum(CampaignSpendEntry.amount)).where(
        CampaignSpendEntry.campaign_mapping_id == mapping_id
    )
    if date_from is not None:
        spend_q = spend_q.where(CampaignSpendEntry.spend_date >= date_from)
    if date_to is not None:
        spend_q = spend_q.where(CampaignSpendEntry.spend_date <= date_to)
    spend_q = spend_q.group_by(CampaignSpendEntry.spend_date)
    for sp_date, amt in (await db.execute(spend_q)).all():
        day_key = sp_date.isoformat()
        daily_leads[day_key]["spend"] = round(float(amt or 0), 2)

    daily_trend = [
        {"date": k, **v}
        for k, v in sorted(daily_leads.items())
        if k != "unknown"
    ]

    total_leads = len(leads_full)
    stage_breakdown = []
    for sid, cnt in sorted(
        stage_counts.items(),
        key=lambda item: (stages[item[0]].order if item[0] in stages else 999),
    ):
        st = stages.get(sid)
        stage_breakdown.append(
            {
                "stage_id": str(sid),
                "stage_name": st.name if st else "unknown",
                "display_name": st.display_name if st else "Unknown",
                "color": st.color if st else None,
                "count": cnt,
                "pct": _pct(cnt, total_leads),
            }
        )

    # Filter leads for table view
    filtered = leads_full
    if stage_filter and stage_filter != "all":
        sf = stage_filter.lower()
        if sf == "interested":
            filtered = [
                r for r in filtered
                if ((r.outcome or "").lower() == "converted")
                or (stages.get(r.stage_id) and stages[r.stage_id].name.lower() in INTERESTED_STAGE_NAMES)
            ]
        elif sf == "converted":
            filtered = [
                r for r in filtered
                if ((r.outcome or "").lower() == "converted")
                or (stages.get(r.stage_id) and stages[r.stage_id].name.lower() == "converted")
            ]
        else:
            filtered = [
                r for r in filtered
                if stages.get(r.stage_id) and stages[r.stage_id].name.lower() == sf
            ]

    if search and search.strip():
        needle = search.strip().lower()
        filtered = [
            r for r in filtered
            if needle in f"{r.first_name or ''} {r.last_name or ''}".lower()
            or needle in (r.phone or "").lower()
            or needle in (r.email or "").lower()
            or needle in (r.postal_code or "").lower()
        ]

    total_filtered_leads = len(filtered)
    page_rows = filtered[offset : offset + limit]

    # Resolve assigned agent names & latest appointment status for page_rows only
    agent_ids = {
        uid
        for r in page_rows
        for uid in (r.assigned_to, r.bdc_assigned_to_id)
        if uid is not None
    }
    agents_map: Dict[UUID, str] = {}
    if agent_ids:
        for uid, fn, ln in (
            await db.execute(
                select(User.id, User.first_name, User.last_name).where(User.id.in_(agent_ids))
            )
        ).all():
            agents_map[uid] = f"{fn or ''} {ln or ''}".strip() or "Agent"

    page_lead_ids = {r.id for r in page_rows}
    latest_appt_by_lead: Dict[UUID, str] = {}
    if page_lead_ids:
        appts = (
            await db.execute(
                select(Appointment.lead_id, Appointment.status)
                .where(Appointment.lead_id.in_(page_lead_ids))
                .order_by(Appointment.created_at.desc())
            )
        ).all()
        for lid, st_val in appts:
            if lid and lid not in latest_appt_by_lead:
                latest_appt_by_lead[lid] = st_val.value if hasattr(st_val, "value") else str(st_val)

    leads_items = []
    for r in page_rows:
        st = stages.get(r.stage_id)
        agent_id = r.assigned_to or r.bdc_assigned_to_id
        leads_items.append(
            {
                "id": str(r.id),
                "customer_id": str(r.customer_id),
                "customer_name": f"{r.first_name or ''} {r.last_name or ''}".strip() or "Unknown",
                "phone": r.phone,
                "email": r.email,
                "postal_code": r.postal_code,
                "stage_name": st.name if st else "unknown",
                "stage_display_name": st.display_name if st else "Unknown",
                "stage_color": st.color if st else None,
                "assigned_to_name": agents_map.get(agent_id) if agent_id else None,
                "appointment_status": latest_appt_by_lead.get(r.id),
                "is_converted": (r.outcome or "").lower() == "converted" or (st is not None and st.name.lower() == "converted"),
                "is_multi_campaign": bool(r.is_starred),
                "language": r.language,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
        )

    # Compute before/after change comparisons using full campaign history around each change
    change_logs = list(
        (
            await db.execute(
                select(CampaignChangeLog)
                .where(CampaignChangeLog.campaign_mapping_id == mapping_id)
                .order_by(CampaignChangeLog.effective_at.desc(), CampaignChangeLog.created_at.desc())
                .limit(10)
            )
        ).scalars().all()
    )

    change_comparisons: List[Dict[str, Any]] = []
    if change_logs:
        all_links = await _load_campaign_lead_links(db, {mapping_id}, None, None)
        all_lead_ids = all_links.get(mapping_id, set())
        all_leads_by_date: Dict[date, int] = defaultdict(int)
        if all_lead_ids:
            for (c_at,) in (
                await db.execute(
                    select(Lead.created_at).where(Lead.id.in_(all_lead_ids))
                )
            ).all():
                if c_at:
                    all_leads_by_date[c_at.date()] += 1
        all_spend_by_date: Dict[date, float] = {}
        for sp_d, amt in (
            await db.execute(
                select(CampaignSpendEntry.spend_date, func.sum(CampaignSpendEntry.amount))
                .where(CampaignSpendEntry.campaign_mapping_id == mapping_id)
                .group_by(CampaignSpendEntry.spend_date)
            )
        ).all():
            all_spend_by_date[sp_d] = round(float(amt or 0), 2)

        change_comparisons = build_change_comparisons(
            all_leads_by_date,
            all_spend_by_date,
            change_logs,
            default_daily_budget=default_daily_budget,
        )

    return {
        "summary": summary,
        "daily_trend": daily_trend,
        "stage_breakdown": stage_breakdown,
        "leads": leads_items,
        "leads_total": total_filtered_leads,
        "change_comparisons": change_comparisons,
    }
