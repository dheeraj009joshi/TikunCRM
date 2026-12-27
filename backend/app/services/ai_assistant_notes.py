"""Count unique leads from notes, lost reasons, and timeline text."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.access_scope import apply_dealership_scope_to_lead_query, get_accessible_dealership_ids
from app.core.permissions import UserRole
from app.models.activity import Activity, ActivityType
from app.models.customer import Customer
from app.models.lead import Lead
from app.models.lead_stage import LeadStage
from app.models.user import User
from app.services.crm_content_search_service import extract_activity_content
from app.services.lead_milestones import INTERESTED_STAGE_KEYS


BOUGHT_ELSEWHERE_PATTERNS = (
    "%bought somewhere else%",
    "%bought elsewhere%",
    "%purchased elsewhere%",
    "%purchased somewhere else%",
    "%brought somewhere else%",
    "%bought from another%",
    "%bought at another%",
    "%went somewhere else%",
    "%another dealer%",
    "%other dealer%",
    "%somewhere else%",
)

def _phrase_clause(column, patterns: tuple[str, ...]):
    return or_(*[column.ilike(pattern) for pattern in patterns])


async def analyze_lead_notes(
    db: AsyncSession,
    user: User,
    *,
    topic: Optional[str] = None,
    phrases: Optional[List[str]] = None,
    were_interested: bool = False,
    limit: int = 8,
) -> Dict[str, Any]:
    patterns = tuple(f"%{p.strip()}%" for p in (phrases or []) if p and p.strip())
    if topic == "bought_elsewhere":
        patterns = BOUGHT_ELSEWHERE_PATTERNS
    if not patterns:
        return {"error": "No note phrases to search.", "unique_lead_count": 0, "leads": []}

    accessible = await get_accessible_dealership_ids(db, user)
    activity_text = func.concat(
        func.coalesce(Activity.description, ""),
        " ",
        func.coalesce(cast(Activity.meta_data["content"], String), ""),
        " ",
        func.coalesce(cast(Activity.meta_data["notes"], String), ""),
        " ",
        func.coalesce(cast(Activity.meta_data["body"], String), ""),
        " ",
        func.coalesce(cast(Activity.meta_data["body_preview"], String), ""),
    )
    lost_reason = cast(Lead.meta_data["lost_reason"], String)

    matching_activity_leads = (
        select(Activity.lead_id)
        .where(Activity.lead_id.isnot(None))
        .where(_phrase_clause(activity_text, patterns))
    )
    lead_match = or_(
        Lead.id.in_(matching_activity_leads),
        _phrase_clause(func.coalesce(Lead.notes, ""), patterns),
        _phrase_clause(func.coalesce(lost_reason, ""), patterns),
    )

    query = (
        select(Lead, Customer, LeadStage)
        .join(Customer, Lead.customer_id == Customer.id)
        .outerjoin(LeadStage, Lead.stage_id == LeadStage.id)
        .where(lead_match)
    )
    query = apply_dealership_scope_to_lead_query(query, accessible, Lead)
    if user.role == UserRole.SALESPERSON:
        query = query.where(Lead.assigned_to == user.id)
    elif user.role == UserRole.BDC:
        pass

    if were_interested:
        interested_stage_ids = select(LeadStage.id).where(
            or_(
                LeadStage.name.in_(tuple(INTERESTED_STAGE_KEYS)),
                LeadStage.display_name.ilike("%interested%"),
            )
        )
        interested_history = select(Activity.lead_id).where(
            Activity.type == ActivityType.STATUS_CHANGED,
            or_(
                cast(Activity.meta_data["new_status"], String).ilike("%interested%"),
                cast(Activity.meta_data["old_status"], String).ilike("%interested%"),
            ),
        )
        query = query.where(
            or_(
                Lead.interested_at.isnot(None),
                Lead.stage_id.in_(interested_stage_ids),
                Lead.id.in_(interested_history),
            )
        )

    count_q = select(func.count()).select_from(query.order_by(None).subquery())
    unique_lead_count = int((await db.execute(count_q)).scalar() or 0)

    rows = (
        await db.execute(
            query.order_by(func.coalesce(Lead.last_activity_at, Lead.created_at).desc()).limit(limit)
        )
    ).all()

    leads = []
    lead_ids = []
    for lead, customer, stage in rows:
        snippet = await _best_snippet(db, lead, patterns)
        lead_ids.append(str(lead.id))
        leads.append(
            {
                "id": str(lead.id),
                "name": f"{customer.first_name or ''} {customer.last_name or ''}".strip() or "Unknown",
                "stage": (stage.display_name if stage else None) or (stage.name if stage else None),
                "outcome": lead.outcome,
                "phone": customer.phone,
                "snippet": snippet,
            }
        )

    topic_label = (
        "interested and bought somewhere else"
        if topic == "bought_elsewhere" and were_interested
        else "bought somewhere else"
        if topic == "bought_elsewhere"
        else "matching notes"
    )
    answer = f"{unique_lead_count} leads match {topic_label}."
    return {
        "unique_lead_count": unique_lead_count,
        "total": unique_lead_count,
        "leads": leads,
        "lead_ids": lead_ids,
        "grouped_leads": [
            {
                "lead_id": row["id"],
                "lead_name": row["name"],
                "stage": row["stage"],
                "phone": row["phone"],
                "snippets": [{"snippet": row["snippet"], "activity_label": "Note"}],
            }
            for row in leads
        ],
        "answer": answer,
        "data_used": topic_label,
        "metrics": {
            "unique_lead_count": unique_lead_count,
            "sample_size": len(leads),
            "were_interested": were_interested,
            "topic": topic,
        },
        "note": (
            "unique_lead_count is the number of distinct leads. "
            "Do not use activity hit counts or the sample size as the answer."
        ),
    }


async def _best_snippet(db: AsyncSession, lead: Lead, patterns: tuple[str, ...]) -> str:
    if lead.notes:
        lowered = lead.notes.lower()
        if any(p.strip("%") in lowered for p in patterns):
            return lead.notes[:220]
    lost_reason = (lead.meta_data or {}).get("lost_reason") if isinstance(lead.meta_data, dict) else None
    if lost_reason:
        return str(lost_reason)[:220]
    rows = (
        await db.execute(
            select(Activity)
            .where(Activity.lead_id == lead.id)
            .order_by(Activity.created_at.desc())
            .limit(12)
        )
    ).scalars().all()
    for activity in rows:
        text = extract_activity_content(activity)
        lowered = text.lower()
        if any(p.strip("%") in lowered for p in patterns):
            return text[:220]
    return (lead.notes or "")[:220]
