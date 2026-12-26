"""Resolve everyday CRM language into typed lead/appointment filters.

Invalid names are errors. Callers must not silently drop a filter the user asked for.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.access_scope import get_accessible_dealership_ids
from app.core.permissions import UserRole
from app.models.campaign_mapping import CampaignMapping
from app.models.lead import LeadSource
from app.models.lead_stage import LeadStage
from app.models.user import User
from app.utils.timezone import day_bounds_utc, get_zone

SOURCE_ALIASES = {
    "meta": LeadSource.META_ADS,
    "facebook": LeadSource.META_ADS,
    "facebook ads": LeadSource.META_ADS,
    "fb": LeadSource.META_ADS,
    "instagram": LeadSource.META_ADS,
    "meta ads": LeadSource.META_ADS,
    "meta_ads": LeadSource.META_ADS,
    "google": LeadSource.GOOGLE_SHEETS,
    "sheets": LeadSource.GOOGLE_SHEETS,
    "google sheets": LeadSource.GOOGLE_SHEETS,
    "google_sheets": LeadSource.GOOGLE_SHEETS,
    "manual": LeadSource.MANUAL,
    "website": LeadSource.WEBSITE,
    "web": LeadSource.WEBSITE,
    "referral": LeadSource.REFERRAL,
    "walk in": LeadSource.WALK_IN,
    "walk-in": LeadSource.WALK_IN,
    "walk_in": LeadSource.WALK_IN,
    "whatsapp": LeadSource.WHATSAPP_INBOUND,
    "whatsapp inbound": LeadSource.WHATSAPP_INBOUND,
    "whatsapp_inbound": LeadSource.WHATSAPP_INBOUND,
    "sms": LeadSource.SMS_INBOUND,
    "sms inbound": LeadSource.SMS_INBOUND,
    "sms_inbound": LeadSource.SMS_INBOUND,
    "text": LeadSource.SMS_INBOUND,
}

STAGE_ALIASES = {
    "follow up": "follow_up",
    "follow-up": "follow_up",
    "followup": "follow_up",
    "in showroom": "in_showroom",
    "showroom": "in_showroom",
    "manager review": "manager_review",
    "not interested": "not_interested",
    "couldnt qualify": "couldnt_qualify",
    "couldn't qualify": "couldnt_qualify",
    "sold": "converted",
    "sale": "converted",
    "won": "converted",
}


class ResolveError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def parse_uuid(value: Any) -> Optional[UUID]:
    if value is None or value == "":
        return None
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        return None


def resolve_source(raw: Any) -> Optional[LeadSource]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, LeadSource):
        return raw
    text = str(raw).strip().lower().replace("-", " ")
    compact = text.replace(" ", "_")
    if text in SOURCE_ALIASES:
        return SOURCE_ALIASES[text]
    if compact in SOURCE_ALIASES:
        return SOURCE_ALIASES[compact]
    for source in LeadSource:
        if source.value == compact or source.name.lower() == compact:
            return source
    raise ResolveError(
        f"Could not match source '{raw}'. Use Meta, Google Sheets, WhatsApp, SMS, website, referral, walk-in, or manual."
    )


def normalize_stage_query(raw: str) -> str:
    text = " ".join(str(raw).strip().lower().replace("_", " ").split())
    return STAGE_ALIASES.get(text, text.replace(" ", "_"))


async def resolve_stage(
    db: AsyncSession,
    user: User,
    *,
    stage_id: Any = None,
    stage_name: Any = None,
) -> Optional[LeadStage]:
    if stage_id:
        uid = parse_uuid(stage_id)
        if uid:
            row = await db.execute(select(LeadStage).where(LeadStage.id == uid))
            stage = row.scalar_one_or_none()
            if not stage:
                raise ResolveError("That pipeline stage was not found.")
            return stage
        # Model passed a name in the id field.
        stage_name = stage_id

    if not stage_name:
        return None

    query = str(stage_name).strip()
    normalized = normalize_stage_query(query)
    scope = await get_accessible_dealership_ids(db, user)
    stmt = select(LeadStage).where(LeadStage.is_active == True)  # noqa: E712
    if scope is not None:
        if not scope:
            raise ResolveError("No dealership access to resolve stages.")
        stmt = stmt.where(
            (LeadStage.dealership_id.is_(None)) | (LeadStage.dealership_id.in_(scope))
        )
    rows = list((await db.execute(stmt.order_by(LeadStage.order))).scalars().all())
    exact: List[LeadStage] = []
    partial: List[LeadStage] = []
    q_lower = query.lower()
    for stage in rows:
        names = {stage.name.lower(), (stage.display_name or "").lower()}
        if normalized in {stage.name.lower()} or q_lower in names:
            exact.append(stage)
        elif any(q_lower in name or normalized in name for name in names if name):
            partial.append(stage)
    matches = exact or partial
    if not matches:
        raise ResolveError(
            f"Could not match stage '{query}'. Call list_stages and use a display name such as Follow Up or Interested."
        )
    # Prefer dealership-specific over global when both match.
    matches.sort(key=lambda s: (s.dealership_id is None, s.order or 0))
    return matches[0]


async def resolve_person(
    db: AsyncSession,
    user: User,
    *,
    user_id: Any = None,
    name: Any = None,
    roles: Optional[List[UserRole]] = None,
) -> User:
    scope = await get_accessible_dealership_ids(db, user)
    if user_id:
        uid = parse_uuid(user_id)
        if not uid:
            raise ResolveError("That person id is not valid.")
        row = await db.execute(
            select(User).where(User.id == uid, User.is_active == True)  # noqa: E712
        )
        candidate = row.scalar_one_or_none()
        if not candidate:
            raise ResolveError("That person was not found.")
        if scope is not None and candidate.dealership_id not in scope:
            raise ResolveError("That person is outside your access.")
        if roles and candidate.role not in roles:
            raise ResolveError("That person cannot be assigned in this role.")
        return candidate

    if not name or not str(name).strip():
        raise ResolveError("Say which person to use, by name.")

    q = str(name).strip()
    stmt = select(User).where(User.is_active == True)  # noqa: E712
    if roles:
        stmt = stmt.where(User.role.in_(roles))
    if scope is not None:
        if not scope:
            raise ResolveError("No dealership access to look up people.")
        stmt = stmt.where(User.dealership_id.in_(scope))
    stmt = stmt.where(
        or_(
            User.first_name.ilike(f"%{q}%"),
            User.last_name.ilike(f"%{q}%"),
            func.concat(User.first_name, " ", User.last_name).ilike(f"%{q}%"),
        )
    ).limit(8)
    matches = list((await db.execute(stmt)).scalars().all())
    if not matches:
        raise ResolveError(f"Could not find a team member named '{q}'. Call list_team.")
    ql = q.lower()
    exact = [
        m
        for m in matches
        if f"{m.first_name or ''} {m.last_name or ''}".strip().lower() == ql
    ]
    chosen = exact or matches
    if len(chosen) > 1 and not exact:
        names = ", ".join(
            f"{m.first_name} {m.last_name}".strip() for m in chosen[:5]
        )
        raise ResolveError(f"Several people match '{q}': {names}. Use the full name.")
    return chosen[0]


async def resolve_campaign(
    db: AsyncSession,
    user: User,
    *,
    campaign_id: Any = None,
    campaign_name: Any = None,
) -> Optional[CampaignMapping]:
    if campaign_id:
        uid = parse_uuid(campaign_id)
        if not uid:
            campaign_name = campaign_id
        else:
            row = await db.execute(select(CampaignMapping).where(CampaignMapping.id == uid))
            mapping = row.scalar_one_or_none()
            if not mapping:
                raise ResolveError("That campaign was not found.")
            return mapping
    if not campaign_name:
        return None
    q = str(campaign_name).strip()
    scope = await get_accessible_dealership_ids(db, user)
    stmt = select(CampaignMapping).where(
        or_(
            CampaignMapping.display_name.ilike(f"%{q}%"),
            CampaignMapping.match_pattern.ilike(f"%{q}%"),
        )
    )
    if scope is not None:
        if not scope:
            raise ResolveError("No dealership access to look up campaigns.")
        stmt = stmt.where(
            (CampaignMapping.dealership_id.is_(None))
            | (CampaignMapping.dealership_id.in_(scope))
        )
    matches = list((await db.execute(stmt.limit(8))).scalars().all())
    if not matches:
        raise ResolveError(f"Could not match campaign '{q}'.")
    exact = [
        m
        for m in matches
        if (m.display_name or "").lower() == q.lower()
        or (m.match_pattern or "").lower() == q.lower()
    ]
    chosen = exact or matches
    if len(chosen) > 1 and not exact:
        names = ", ".join(m.display_name for m in chosen[:5])
        raise ResolveError(f"Several campaigns match '{q}': {names}. Use the full campaign name.")
    return chosen[0]


def parse_iso_datetime(raw: Any, tz_name: str) -> Optional[datetime]:
    if raw is None or raw == "":
        return None
    if isinstance(raw, datetime):
        value = raw
    else:
        text = str(raw).strip()
        try:
            if len(text) == 10 and text[4] == "-" and text[7] == "-":
                day = date.fromisoformat(text)
                start, _end = day_bounds_utc(day, tz_name)
                return start
            value = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ResolveError(f"Could not read datetime '{raw}'. Use YYYY-MM-DD or ISO datetime.") from exc
    if value.tzinfo is None:
        value = value.replace(tzinfo=get_zone(tz_name))
    return value


def parse_date_window(
    *,
    date_from: Any = None,
    date_to: Any = None,
    period: Any = None,
    tz_name: str,
) -> Tuple[Optional[datetime], Optional[datetime], Optional[str]]:
    """Return UTC bounds and a human label."""
    zone = get_zone(tz_name)
    today = datetime.now(zone).date()
    label = None
    start_day: Optional[date] = None
    end_day: Optional[date] = None

    if period:
        key = str(period).strip().lower().replace("_", " ")
        if key in {"today"}:
            start_day = end_day = today
            label = f"today ({today.isoformat()})"
        elif key in {"yesterday"}:
            start_day = end_day = today - timedelta(days=1)
            label = f"yesterday ({start_day.isoformat()})"
        elif key in {"this week", "week"}:
            start_day = today - timedelta(days=today.weekday())
            end_day = today
            label = f"this week ({start_day.isoformat()} to {end_day.isoformat()})"
        elif key in {"last week"}:
            this_monday = today - timedelta(days=today.weekday())
            start_day = this_monday - timedelta(days=7)
            end_day = this_monday - timedelta(days=1)
            label = f"last week ({start_day.isoformat()} to {end_day.isoformat()})"
        elif key in {"this month", "month"}:
            start_day = today.replace(day=1)
            end_day = today
            label = f"this month ({start_day.isoformat()} to {end_day.isoformat()})"
        elif key in {"last month"}:
            first_this = today.replace(day=1)
            end_day = first_this - timedelta(days=1)
            start_day = end_day.replace(day=1)
            label = f"last month ({start_day.isoformat()} to {end_day.isoformat()})"
        elif key in {"last saturday", "saturday"}:
            days_since_saturday = (today.weekday() - 5) % 7
            start_day = end_day = today - timedelta(days=days_since_saturday or 7)
            if days_since_saturday == 0:
                start_day = end_day = today
            label = f"Saturday ({start_day.isoformat()})"
        else:
            raise ResolveError(
                f"Could not read period '{period}'. Use today, yesterday, this week, last week, this month, or last month."
            )

    start = parse_iso_datetime(date_from, tz_name) if date_from else None
    end = parse_iso_datetime(date_to, tz_name) if date_to else None
    if date_to and isinstance(date_to, str) and len(str(date_to).strip()) == 10:
        day = date.fromisoformat(str(date_to).strip())
        _start, end = day_bounds_utc(day, tz_name)

    if start_day:
        start, _ = day_bounds_utc(start_day, tz_name)
        _, end = day_bounds_utc(end_day or start_day, tz_name)
    elif start or end:
        label = " to ".join(
            part
            for part in (
                start.astimezone(zone).date().isoformat() if start else None,
                end.astimezone(zone).date().isoformat() if end else None,
            )
            if part
        )
    return start, end, label


def default_pool_for_user(user: User, requested: Any) -> Optional[str]:
    if requested in {"mine", "unassigned", "all"}:
        return None if requested == "all" else requested
    if requested:
        raise ResolveError("pool must be mine, unassigned, or all.")
    if user.role == UserRole.SALESPERSON:
        return "mine"
    return None
