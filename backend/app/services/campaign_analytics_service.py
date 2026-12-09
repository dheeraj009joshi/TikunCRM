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
from sqlalchemy.orm import selectinload

from app.core.timezone import utc_now
from app.utils.timezone import DEFAULT_DEALERSHIP_TIMEZONE, local_today, to_local_date
from app.models.activity import Activity, ActivityType
from app.models.appointment import Appointment, AppointmentStatus
from app.models.campaign_extensions import CampaignChangeLog, CampaignPublication, CampaignSpendEntry
from app.models.campaign_mapping import CampaignMapping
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


def _is_daily_budget_rate_change(log: Any) -> bool:
    """Return True if a CampaignChangeLog represents a daily budget rate change."""
    cat = str(getattr(log, "category", "") or "").lower()
    if cat != "budget":
        return False
    summary = str(getattr(log, "summary", "") or "").lower()
    if (
        summary.startswith("logged spend")
        or "budget type" in summary
        or "planned total" in summary
    ):
        return False
    new_v = _parse_money_value(getattr(log, "new_value", None))
    prev_v = _parse_money_value(getattr(log, "previous_value", None))
    return (new_v is not None and new_v > 0) or (prev_v is not None and prev_v > 0)


def _log_effective_date(log: Any) -> Optional[date]:
    eff_at = getattr(log, "effective_at", None)
    if not eff_at:
        return None
    return eff_at.date() if isinstance(eff_at, datetime) else eff_at


def _prepare_budget_timeline(
    budget_change_logs: List[Any],
) -> List[Tuple[date, Optional[float], Optional[float]]]:
    """Extract chronologically sorted (effective_date, prev_rate, new_rate) tuples."""
    rate_logs = [
        log for log in budget_change_logs
        if _is_daily_budget_rate_change(log) and _log_effective_date(log) is not None
    ]
    rate_logs.sort(
        key=lambda lg: (
            _log_effective_date(lg) or date.min,
            getattr(lg, "created_at", None) or datetime.min.replace(tzinfo=timezone.utc),
        )
    )
    timeline: List[Tuple[date, Optional[float], Optional[float]]] = []
    for lg in rate_logs:
        eff_d = _log_effective_date(lg)
        if eff_d is None:
            continue
        prev_v = _parse_money_value(getattr(lg, "previous_value", None))
        new_v = _parse_money_value(getattr(lg, "new_value", None))
        timeline.append((eff_d, prev_v, new_v))
    return timeline


def resolve_daily_budget_rate_on_date(
    target_date: date,
    current_daily_budget: Optional[float],
    timeline: List[Tuple[date, Optional[float], Optional[float]]],
) -> Optional[float]:
    """Determine the effective daily budget rate on a specific calendar date."""
    if not timeline:
        return current_daily_budget if (current_daily_budget is not None and current_daily_budget > 0) else None

    first_eff, first_prev, first_new = timeline[0]
    if target_date < first_eff:
        if first_prev is not None and first_prev > 0:
            return first_prev
        if first_new is not None and first_new > 0:
            return first_new
        return current_daily_budget if (current_daily_budget is not None and current_daily_budget > 0) else None

    latest_idx = -1
    for idx, (eff_d, _prev_v, _new_v) in enumerate(timeline):
        if eff_d <= target_date:
            latest_idx = idx
        else:
            break

    if latest_idx == -1:
        return current_daily_budget if (current_daily_budget is not None and current_daily_budget > 0) else None

    _eff_d, _prev_v, latest_new = timeline[latest_idx]
    if latest_idx == len(timeline) - 1 and current_daily_budget is not None and current_daily_budget > 0:
        return current_daily_budget
    if latest_new is not None and latest_new > 0:
        return latest_new
    return current_daily_budget if (current_daily_budget is not None and current_daily_budget > 0) else None


def resolve_campaign_active_bounds(
    *,
    started_at: Optional[datetime],
    ended_at: Optional[datetime],
    is_active: bool,
    first_lead_at: Optional[datetime],
    last_lead_at: Optional[datetime],
    today: Optional[date] = None,
) -> Tuple[Optional[date], Optional[date]]:
    """Resolve the active [start_date, end_date] of a campaign, never extending into the future."""
    ref_today = today or utc_now().date()
    camp_start: Optional[date] = None
    if started_at is not None:
        camp_start = started_at.date() if isinstance(started_at, datetime) else started_at
    elif first_lead_at is not None:
        camp_start = first_lead_at.date() if isinstance(first_lead_at, datetime) else first_lead_at

    camp_end: Optional[date] = None
    if ended_at is not None:
        ed = ended_at.date() if isinstance(ended_at, datetime) else ended_at
        camp_end = min(ed, ref_today)
    elif not is_active:
        if last_lead_at is not None:
            ld = last_lead_at.date() if isinstance(last_lead_at, datetime) else last_lead_at
            camp_end = min(ld, ref_today)
        elif camp_start is not None:
            camp_end = min(camp_start, ref_today)
    else:
        camp_end = ref_today

    if camp_start is not None and camp_end is not None and camp_start > camp_end:
        camp_end = camp_start
    return camp_start, camp_end


def compute_campaign_window_spend(
    *,
    window_start: Optional[date],
    window_end: Optional[date],
    campaign_start: Optional[date],
    campaign_end: Optional[date],
    budget_type: Optional[str],
    budget_amount: Optional[float],
    manual_spend_by_date: Dict[date, float],
    budget_change_logs: List[Any],
    today: Optional[date] = None,
    prefer_actual_spend_only: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    Compute total spend for a campaign across [window_start, window_end], combining:
    - Exact CampaignSpendEntry amounts (Meta API / manual) for dates where spend was logged
    - Daily budget estimates ONLY when this campaign has no actual Meta/manual spend rows
      (never invent spend on paused / zero-delivery days once Meta sync is the source of truth)
    - Prorated lifetime budget when budget_type == 'lifetime' and no actual spend exists
    """
    ref_today = today or utc_now().date()
    btype = (budget_type or "daily").lower()
    b_amt = float(budget_amount) if (budget_amount is not None and float(budget_amount) > 0) else None

    # Clamp query window end to today so future days never accrue spend
    q_start = window_start
    q_end = min(window_end, ref_today) if window_end is not None else ref_today

    # Effective active window for budget estimation
    eff_start: Optional[date] = None
    eff_end: Optional[date] = None
    if campaign_start is not None and campaign_end is not None:
        eff_start = max(q_start, campaign_start) if q_start is not None else campaign_start
        eff_end = min(q_end, campaign_end)
    elif q_start is not None and campaign_end is not None:
        eff_start = q_start
        eff_end = min(q_end, campaign_end)

    if eff_start is not None and eff_end is not None and eff_start > eff_end:
        eff_start = None
        eff_end = None

    # Pre-calculate lifetime daily rate if applicable
    lifetime_daily_rate: Optional[float] = None
    if btype == "lifetime" and b_amt is not None:
        if campaign_start is not None and campaign_end is not None and campaign_end >= campaign_start:
            total_campaign_days = (campaign_end - campaign_start).days + 1
            lifetime_daily_rate = b_amt / max(1, total_campaign_days)
        elif eff_start is not None and eff_end is not None:
            total_campaign_days = (eff_end - eff_start).days + 1
            lifetime_daily_rate = b_amt / max(1, total_campaign_days)

    timeline = _prepare_budget_timeline(budget_change_logs) if btype != "lifetime" else []

    actual_spend = 0.0
    estimated_spend = 0.0
    daily_spend_map: Dict[date, float] = {}

    # 1. Include all actual spend entries within query window
    for sp_d, amt in manual_spend_by_date.items():
        if q_start is not None and sp_d < q_start:
            continue
        if q_end is not None and sp_d > q_end:
            continue
        val = float(amt or 0.0)
        if val > 0:
            actual_spend += val
            daily_spend_map[sp_d] = round(val, 2)

    # Once Meta/manual spend exists for this campaign, trust those rows only.
    # Filling empty days with daily-budget guesses invents spend while paused / overnight.
    has_any_actual = any(float(v or 0) > 0 for v in manual_spend_by_date.values())
    use_estimates = (
        prefer_actual_spend_only is False
        if prefer_actual_spend_only is not None
        else (not has_any_actual)
    )

    # 2. Fill remaining active days with budget estimate (only when no actual Meta spend exists)
    active_days = 0
    rate_sum = 0.0
    rate_days = 0
    if use_estimates and eff_start is not None and eff_end is not None:
        cursor = eff_start
        while cursor <= eff_end:
            active_days += 1
            if btype == "lifetime":
                rate = lifetime_daily_rate
            else:
                rate = resolve_daily_budget_rate_on_date(cursor, b_amt, timeline)

            if rate is not None and rate > 0:
                rate_sum += rate
                rate_days += 1
                if cursor not in daily_spend_map:
                    estimated_spend += rate
                    daily_spend_map[cursor] = round(rate, 2)
            cursor += timedelta(days=1)
    elif eff_start is not None and eff_end is not None:
        active_days = (eff_end - eff_start).days + 1
        # Still surface the current daily budget for display without inventing spend
        if btype != "lifetime" and b_amt is not None and b_amt > 0:
            rate_sum = b_amt
            rate_days = 1

    total_spend = round(actual_spend + estimated_spend, 2)
    spend_estimated = estimated_spend > 0

    # Effective daily budget to display: current daily budget or derived daily rate
    if btype == "lifetime":
        effective_daily_budget = round(lifetime_daily_rate, 2) if lifetime_daily_rate is not None else None
    elif rate_days > 0:
        effective_daily_budget = round(rate_sum / rate_days, 2)
    else:
        effective_daily_budget = round(b_amt, 2) if b_amt is not None else None

    return {
        "total_spend": total_spend,
        "actual_spend": round(actual_spend, 2),
        "estimated_spend": round(estimated_spend, 2),
        "spend_estimated": spend_estimated,
        "active_days": active_days,
        "daily_budget": effective_daily_budget,
        "daily_spend_map": daily_spend_map,
    }


async def get_campaigns_metrics_map(
    db: AsyncSession,
    mapping_ids: Set[UUID],
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
) -> Dict[UUID, Dict[str, Any]]:
    """
    Batch compute key funnel + spend metrics for a set of campaign mappings.
    Combines logged CampaignSpendEntry amounts with configured daily/lifetime
    budgets (and historical budget change logs) so Spend and CPL are always accurate.
    """
    if not mapping_ids:
        return {}

    start_dt, end_dt = _date_bounds(date_from, date_to)
    links = await _load_campaign_lead_links(db, mapping_ids, start_dt, end_dt)

    # Load campaign mapping budget & schedule metadata
    mapping_meta_rows = (
        await db.execute(
            select(
                CampaignMapping.id,
                CampaignMapping.started_at,
                CampaignMapping.ended_at,
                CampaignMapping.is_active,
                CampaignMapping.budget_type,
                CampaignMapping.budget_amount,
            ).where(CampaignMapping.id.in_(mapping_ids))
        )
    ).all()
    mapping_meta: Dict[UUID, Any] = {r.id: r for r in mapping_meta_rows}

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

    # Manual daily spend aggregation per campaign & date
    spend_daily_q = select(
        CampaignSpendEntry.campaign_mapping_id,
        CampaignSpendEntry.spend_date,
        func.coalesce(func.sum(CampaignSpendEntry.amount), 0),
        func.coalesce(func.sum(CampaignSpendEntry.impressions), 0),
        func.coalesce(func.sum(CampaignSpendEntry.clicks), 0),
    ).where(CampaignSpendEntry.campaign_mapping_id.in_(mapping_ids))
    if date_from is not None:
        spend_daily_q = spend_daily_q.where(CampaignSpendEntry.spend_date >= date_from)
    if date_to is not None:
        spend_daily_q = spend_daily_q.where(CampaignSpendEntry.spend_date <= date_to)
    spend_daily_q = spend_daily_q.group_by(
        CampaignSpendEntry.campaign_mapping_id, CampaignSpendEntry.spend_date
    )

    manual_spend_by_mapping: Dict[UUID, Dict[date, float]] = defaultdict(dict)
    impressions_by_mapping: Dict[UUID, int] = defaultdict(int)
    clicks_by_mapping: Dict[UUID, int] = defaultdict(int)
    for mid, sp_d, amt, imps, clicks in (await db.execute(spend_daily_q)).all():
        manual_spend_by_mapping[mid][sp_d] = float(amt or 0)
        impressions_by_mapping[mid] += int(imps or 0)
        clicks_by_mapping[mid] += int(clicks or 0)

    # Budget change logs per campaign for accurate historical daily rates
    budget_logs_by_mapping: Dict[UUID, List[CampaignChangeLog]] = defaultdict(list)
    b_logs = (
        await db.execute(
            select(CampaignChangeLog)
            .where(
                CampaignChangeLog.campaign_mapping_id.in_(mapping_ids),
                CampaignChangeLog.category == "budget",
            )
            .order_by(CampaignChangeLog.effective_at.asc(), CampaignChangeLog.created_at.asc())
        )
    ).scalars().all()
    for lg in b_logs:
        budget_logs_by_mapping[lg.campaign_mapping_id].append(lg)

    # Build per-campaign summary
    ref_today = utc_now().date()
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

        meta = mapping_meta.get(mid)
        camp_start, camp_end = resolve_campaign_active_bounds(
            started_at=meta.started_at if meta else None,
            ended_at=meta.ended_at if meta else None,
            is_active=bool(meta.is_active) if meta else True,
            first_lead_at=first_lead_at,
            last_lead_at=last_lead_at,
            today=ref_today,
        )
        spend_info = compute_campaign_window_spend(
            window_start=date_from,
            window_end=date_to,
            campaign_start=camp_start,
            campaign_end=camp_end,
            budget_type=meta.budget_type if meta else None,
            budget_amount=float(meta.budget_amount) if (meta and meta.budget_amount is not None) else None,
            manual_spend_by_date=manual_spend_by_mapping.get(mid, {}),
            budget_change_logs=budget_logs_by_mapping.get(mid, []),
            today=ref_today,
        )

        total_spend = spend_info["total_spend"]
        impressions = impressions_by_mapping.get(mid, 0)
        clicks = clicks_by_mapping.get(mid, 0)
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
            "total_spend": total_spend,
            "spend_estimated": spend_info["spend_estimated"],
            "daily_budget": spend_info["daily_budget"],
            "active_days": spend_info["active_days"],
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

    # Merge daily spend (manual entries + daily budget rate fallback) into daily_trend
    spend_q = select(CampaignSpendEntry.spend_date, func.sum(CampaignSpendEntry.amount)).where(
        CampaignSpendEntry.campaign_mapping_id == mapping_id
    )
    if date_from is not None:
        spend_q = spend_q.where(CampaignSpendEntry.spend_date >= date_from)
    if date_to is not None:
        spend_q = spend_q.where(CampaignSpendEntry.spend_date <= date_to)
    spend_q = spend_q.group_by(CampaignSpendEntry.spend_date)
    manual_daily_spend: Dict[date, float] = {}
    for sp_date, amt in (await db.execute(spend_q)).all():
        manual_daily_spend[sp_date] = round(float(amt or 0), 2)
        daily_leads[sp_date.isoformat()]["spend"] = manual_daily_spend[sp_date]

    # Fill estimated daily budget spend for days in daily_leads without manual spend entries
    mapping_budget_row = (
        await db.execute(
            select(
                CampaignMapping.started_at,
                CampaignMapping.ended_at,
                CampaignMapping.is_active,
                CampaignMapping.budget_type,
                CampaignMapping.budget_amount,
            ).where(CampaignMapping.id == mapping_id)
        )
    ).first()
    if mapping_budget_row and mapping_budget_row.budget_amount is not None:
        b_logs_all = list(
            (
                await db.execute(
                    select(CampaignChangeLog)
                    .where(
                        CampaignChangeLog.campaign_mapping_id == mapping_id,
                        CampaignChangeLog.category == "budget",
                    )
                    .order_by(CampaignChangeLog.effective_at.asc(), CampaignChangeLog.created_at.asc())
                )
            ).scalars().all()
        )
        c_start, c_end = resolve_campaign_active_bounds(
            started_at=mapping_budget_row.started_at,
            ended_at=mapping_budget_row.ended_at,
            is_active=bool(mapping_budget_row.is_active),
            first_lead_at=summary.get("first_lead_at"),
            last_lead_at=summary.get("last_lead_at"),
        )
        resolved = compute_campaign_window_spend(
            window_start=date_from,
            window_end=date_to,
            campaign_start=c_start,
            campaign_end=c_end,
            budget_type=mapping_budget_row.budget_type,
            budget_amount=float(mapping_budget_row.budget_amount),
            manual_spend_by_date=manual_daily_spend,
            budget_change_logs=b_logs_all,
        )
        for sp_d, sp_amt in resolved["daily_spend_map"].items():
            dk = sp_d.isoformat()
            if dk in daily_leads and daily_leads[dk]["spend"] <= 0:
                daily_leads[dk]["spend"] = sp_amt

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


def _ensure_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def compute_publication_windows(
    publications_asc: List[Any],
    *,
    now: Optional[datetime] = None,
    timezone_name: Optional[str] = None,
) -> List[Tuple[datetime, datetime, Optional[datetime], date, date]]:
    """
    For chronologically sorted publications [Pub 1, Pub 2, ...], compute non-overlapping
    windows:
      (lead_win_start, lead_win_end, effective_end_at, spend_start_date, spend_end_date)

    - Leads match `lead_win_start <= ev_dt < lead_win_end` (or `<=` when ongoing/explicit ended_at).
    - Spend covers `[spend_start_date, spend_end_date]` inclusive without double-counting
      boundary days between consecutive publications.
    - Calendar day boundaries use the dealership timezone so timeline days match Leads Analysis.
    """
    tz_name = timezone_name or DEFAULT_DEALERSHIP_TIMEZONE
    ref_now = _ensure_utc(now or utc_now())
    ref_today = local_today(tz_name)
    windows: List[Tuple[datetime, datetime, Optional[datetime], date, date]] = []

    for idx, pub in enumerate(publications_asc):
        pub_dt = _ensure_utc(pub.published_at)
        pub_local_day = to_local_date(pub_dt, tz_name)
        next_pub = publications_asc[idx + 1] if idx + 1 < len(publications_asc) else None

        explicit_end = _ensure_utc(pub.ended_at) if getattr(pub, "ended_at", None) else None
        effective_end_at: Optional[datetime] = explicit_end

        if next_pub is not None:
            next_dt = _ensure_utc(next_pub.published_at)
            if effective_end_at is None or next_dt < effective_end_at:
                effective_end_at = next_dt

        lead_win_start = pub_dt
        if effective_end_at is not None:
            end_local_day = to_local_date(effective_end_at, tz_name)
            if end_local_day > pub_local_day:
                # Boundary local day belongs to the next publication
                lead_end = effective_end_at
                spend_end = min(end_local_day - timedelta(days=1), ref_today)
            else:
                # Two publications on the same local calendar day — split by exact timestamp
                lead_end = effective_end_at
                spend_end = min(pub_local_day, ref_today)
        else:
            lead_end = ref_now
            spend_end = ref_today

        spend_start = pub_local_day
        if spend_end < spend_start:
            spend_end = spend_start

        windows.append((lead_win_start, lead_end, effective_end_at, spend_start, spend_end))

    return windows


def apply_publication_deltas(metrics_asc: List[Dict[str, Any]], pub_numbers_asc: List[int]) -> None:
    """Populate is_baseline, vs_publication_number, and *_delta fields in-place."""
    for idx, m in enumerate(metrics_asc):
        if idx == 0:
            m["is_baseline"] = True
            m["vs_publication_number"] = None
            continue
        prev = metrics_asc[idx - 1]
        m["is_baseline"] = False
        m["vs_publication_number"] = pub_numbers_asc[idx - 1]
        m["leads_delta"] = m["leads"] - prev["leads"]
        if m.get("daily_budget") is not None and prev.get("daily_budget") is not None:
            m["daily_budget_delta"] = round(m["daily_budget"] - prev["daily_budget"], 2)
        else:
            m["daily_budget_delta"] = None
        m["spend_delta"] = round((m.get("spend") or 0.0) - (prev.get("spend") or 0.0), 2)
        if m.get("cpl") is not None and prev.get("cpl") is not None:
            m["cpl_delta"] = round(m["cpl"] - prev["cpl"], 2)
        else:
            m["cpl_delta"] = None
        for pct_key in (
            "worked_pct",
            "interested_pct",
            "stips_pct",
            "partner_sent_pct",
            "appt_set_pct",
            "show_rate_pct",
            "no_show_pct",
            "converted_pct",
            "lost_pct",
        ):
            m[f"{pct_key}_delta"] = round((m.get(pct_key) or 0.0) - (prev.get(pct_key) or 0.0), 1)


async def get_campaign_publications_with_metrics(
    db: AsyncSession,
    mapping: CampaignMapping,
) -> List[Dict[str, Any]]:
    """
    Load all publications for a campaign (newest first) with nested changes and
    computed per-publication funnel + spend/CPL metrics + deltas vs previous publication.
    """
    pubs_asc = list(
        (
            await db.execute(
                select(CampaignPublication)
                .where(CampaignPublication.campaign_mapping_id == mapping.id)
                .options(
                    selectinload(CampaignPublication.creator),
                    selectinload(CampaignPublication.changes).selectinload(CampaignChangeLog.creator),
                )
                .order_by(CampaignPublication.published_at.asc(), CampaignPublication.publication_number.asc())
            )
        ).scalars().all()
    )
    if not pubs_asc:
        return []

    now_utc = utc_now()
    # Prefer dealership timezone when available on the mapping's dealership
    tz_name = DEFAULT_DEALERSHIP_TIMEZONE
    try:
        from app.models.dealership import Dealership
        if getattr(mapping, "dealership_id", None):
            tz_row = (
                await db.execute(
                    select(Dealership.timezone).where(Dealership.id == mapping.dealership_id)
                )
            ).scalar_one_or_none()
            if tz_row:
                from app.utils.timezone import resolve_dealership_timezone
                tz_name = resolve_dealership_timezone(tz_row)
    except Exception:
        pass
    ref_today = local_today(tz_name)
    windows = compute_publication_windows(pubs_asc, now=now_utc, timezone_name=tz_name)

    # Load all leads associated with this campaign (primary + multi-campaign)
    direct_rows = (
        await db.execute(
            select(Lead.id, Lead.created_at, Lead.last_inbound_at).where(
                Lead.campaign_mapping_id == mapping.id
            )
        )
    ).all()
    lc_rows = (
        await db.execute(
            select(LeadCampaign.lead_id, LeadCampaign.added_at).where(
                LeadCampaign.campaign_mapping_id == mapping.id
            )
        )
    ).all()

    events_by_lead: Dict[UUID, datetime] = {}
    for lid, c_at, in_at in direct_rows:
        dt = in_at or c_at
        if dt is not None:
            events_by_lead[lid] = _ensure_utc(dt)
    for lid, added_at in lc_rows:
        if added_at is None:
            continue
        dt = _ensure_utc(added_at)
        prev = events_by_lead.get(lid)
        if prev is None or dt > prev:
            events_by_lead[lid] = dt

    all_lead_ids = set(events_by_lead.keys())
    leads_by_id: Dict[UUID, Any] = {}
    stages_by_id: Dict[UUID, LeadStage] = {}
    worked_ids: Set[UUID] = set()
    appt_set_ids: Set[UUID] = set()
    showed_ids: Set[UUID] = set()
    no_show_ids: Set[UUID] = set()
    stip_lead_ids: Set[UUID] = set()

    if all_lead_ids:
        stages_by_id = {s.id: s for s in (await db.execute(select(LeadStage))).scalars().all()}
        lead_rows = (
            await db.execute(
                select(
                    Lead.id,
                    Lead.stage_id,
                    Lead.outcome,
                    Lead.first_contacted_at,
                    Lead.last_contacted_at,
                    Lead.partner_store_id,
                    Lead.sold_partner_store_id,
                    Lead.customer_id,
                    Lead.secondary_customer_id,
                    Lead.created_at,
                    Lead.last_inbound_at,
                ).where(Lead.id.in_(all_lead_ids))
            )
        ).all()
        cust_ids: Set[UUID] = set()
        for r in lead_rows:
            leads_by_id[r.id] = r
            if r.customer_id:
                cust_ids.add(r.customer_id)
            if r.secondary_customer_id:
                cust_ids.add(r.secondary_customer_id)
            st = stages_by_id.get(r.stage_id)
            if r.first_contacted_at is not None or r.last_contacted_at is not None or (st and st.name.lower() != "new"):
                worked_ids.add(r.id)

        for (lid,) in (
            await db.execute(
                select(Activity.lead_id)
                .where(Activity.lead_id.in_(all_lead_ids), Activity.type.in_(WORK_ACTIVITY_TYPES))
                .distinct()
            )
        ).all():
            if lid:
                worked_ids.add(lid)

        for lid, st_val, ps_id in (
            await db.execute(
                select(Appointment.lead_id, Appointment.status, Appointment.partner_store_id).where(
                    Appointment.lead_id.in_(all_lead_ids)
                )
            )
        ).all():
            if not lid:
                continue
            if st_val in APPT_SET_STATUSES:
                appt_set_ids.add(lid)
            if st_val in APPT_SHOWED_STATUSES:
                showed_ids.add(lid)
            if st_val == AppointmentStatus.NO_SHOW:
                no_show_ids.add(lid)

        for (lid,) in (
            await db.execute(
                select(LeadStipDocument.lead_id)
                .where(LeadStipDocument.lead_id.in_(all_lead_ids))
                .distinct()
            )
        ).all():
            if lid:
                stip_lead_ids.add(lid)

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
            for r in lead_rows:
                if (r.customer_id and r.customer_id in cust_with_stips) or (
                    r.secondary_customer_id and r.secondary_customer_id in cust_with_stips
                ):
                    stip_lead_ids.add(r.id)

    # Actual Meta/manual spend + Meta leads by day + budget change logs
    manual_spend: Dict[date, float] = {}
    meta_leads_by_date: Dict[date, int] = {}
    for sp_d, amt, m_leads in (
        await db.execute(
            select(
                CampaignSpendEntry.spend_date,
                func.sum(CampaignSpendEntry.amount),
                func.coalesce(func.sum(CampaignSpendEntry.meta_leads), 0),
            )
            .where(CampaignSpendEntry.campaign_mapping_id == mapping.id)
            .group_by(CampaignSpendEntry.spend_date)
        )
    ).all():
        manual_spend[sp_d] = float(amt or 0)
        meta_leads_by_date[sp_d] = int(m_leads or 0)

    budget_logs = list(
        (
            await db.execute(
                select(CampaignChangeLog)
                .where(
                    CampaignChangeLog.campaign_mapping_id == mapping.id,
                    CampaignChangeLog.category == "budget",
                )
                .order_by(CampaignChangeLog.effective_at.asc(), CampaignChangeLog.created_at.asc())
            )
        ).scalars().all()
    )

    total_campaign_leads = len(all_lead_ids)
    first_lead_at = min(events_by_lead.values()) if events_by_lead else None
    last_lead_at = max(events_by_lead.values()) if events_by_lead else None
    camp_start, camp_end = resolve_campaign_active_bounds(
        started_at=mapping.started_at,
        ended_at=mapping.ended_at,
        is_active=bool(mapping.is_active),
        first_lead_at=first_lead_at,
        last_lead_at=last_lead_at,
        today=ref_today,
    )

    metrics_asc: List[Dict[str, Any]] = []
    pub_numbers_asc: List[int] = []
    for idx, pub in enumerate(pubs_asc):
        win_start, win_end, effective_end_at, spend_start, spend_end = windows[idx]
        is_last_ongoing = effective_end_at is None
        m_leads = m_worked = m_int = m_stips = m_sent = m_appt = m_show = m_ns = m_conv = m_lost = 0

        for lid, ev_dt in events_by_lead.items():
            if is_last_ongoing:
                if ev_dt < win_start or ev_dt > win_end:
                    continue
            else:
                if ev_dt < win_start or ev_dt >= win_end:
                    continue
            lr = leads_by_id.get(lid)
            if not lr:
                continue
            m_leads += 1
            st = stages_by_id.get(lr.stage_id)
            st_name = st.name.lower() if st else ""
            is_c = (lr.outcome or "").lower() == "converted" or st_name == "converted"
            is_l = ((lr.outcome or "").lower() == "lost" or st_name in LOST_STAGE_NAMES) and not is_c
            is_i = is_c or st_name in INTERESTED_STAGE_NAMES
            if lid in worked_ids or is_i or is_c:
                m_worked += 1
            if is_i:
                m_int += 1
            if lid in stip_lead_ids:
                m_stips += 1
            if lr.partner_store_id is not None or lr.sold_partner_store_id is not None:
                m_sent += 1
            if lid in appt_set_ids:
                m_appt += 1
            if lid in showed_ids:
                m_show += 1
            if lid in no_show_ids and lid not in showed_ids:
                m_ns += 1
            if is_c:
                m_conv += 1
            if is_l:
                m_lost += 1

        sp_info = compute_campaign_window_spend(
            window_start=spend_start,
            window_end=spend_end,
            campaign_start=camp_start or spend_start,
            campaign_end=camp_end or spend_end,
            budget_type=mapping.budget_type,
            budget_amount=float(mapping.budget_amount) if mapping.budget_amount is not None else None,
            manual_spend_by_date=manual_spend,
            budget_change_logs=budget_logs,
            today=ref_today,
        )
        pub_spend = sp_info["total_spend"]
        # Meta leads for this publication window (from daily insights — source of truth for delivery)
        m_meta_leads = 0
        cursor_d = spend_start
        while cursor_d <= spend_end:
            m_meta_leads += int(meta_leads_by_date.get(cursor_d, 0))
            cursor_d += timedelta(days=1)
        # Prefer Meta CPL when Meta leads exist; otherwise CRM CPL
        cpl_base = m_meta_leads if m_meta_leads > 0 else m_leads
        pub_cpl = round(pub_spend / cpl_base, 2) if (pub_spend > 0 and cpl_base > 0) else None

        metrics_asc.append(
            {
                "leads": m_leads,
                "meta_leads": m_meta_leads,
                "share_pct": _pct(m_leads, total_campaign_leads),
                "daily_budget": sp_info["daily_budget"],
                "spend": pub_spend,
                "spend_estimated": sp_info["spend_estimated"],
                "cpl": pub_cpl,
                "worked": m_worked,
                "worked_pct": _pct(m_worked, m_leads),
                "interested": m_int,
                "interested_pct": _pct(m_int, m_leads),
                "stips": m_stips,
                "stips_pct": _pct(m_stips, m_leads),
                "partner_sent": m_sent,
                "partner_sent_pct": _pct(m_sent, m_leads),
                "appt_set": m_appt,
                "appt_set_pct": _pct(m_appt, m_leads),
                "showed_up": m_show,
                "show_rate_pct": _pct(m_show, m_appt),
                "no_show": m_ns,
                "no_show_pct": _pct(m_ns, m_appt),
                "converted": m_conv,
                "converted_pct": _pct(m_conv, m_leads),
                "lost": m_lost,
                "lost_pct": _pct(m_lost, m_leads),
            }
        )
        pub_numbers_asc.append(pub.publication_number)

    apply_publication_deltas(metrics_asc, pub_numbers_asc)

    # Return newest first
    results: List[Dict[str, Any]] = []
    for idx in range(len(pubs_asc) - 1, -1, -1):
        pub = pubs_asc[idx]
        _, _, effective_end_at, _, _ = windows[idx]
        results.append(
            {
                "publication": pub,
                "effective_end_at": effective_end_at,
                "metrics": metrics_asc[idx],
            }
        )
    return results

