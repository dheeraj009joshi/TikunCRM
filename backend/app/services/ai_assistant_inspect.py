"""Full-record readers for Tikun AI.

These tools give the copilot the same kind of source data a person would open
on the lead page: timeline, transcripts, and the SMS/WhatsApp thread.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.access_scope import user_can_access_lead
from app.models.activity import Activity, ActivityType
from app.models.appointment import Appointment
from app.models.call_log import CallLog
from app.models.customer import Customer
from app.models.follow_up import FollowUp
from app.models.lead import Lead
from app.models.showroom_visit import ShowroomVisit
from app.models.sms_log import SMSLog
from app.models.user import User
from app.models.whatsapp_log import WhatsAppLog

MAX_EVENTS = 120
MAX_THREAD = 80
TRANSCRIPT_LIMIT = 8000


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


def _clip(text: Optional[str], limit: int = TRANSCRIPT_LIMIT) -> Optional[str]:
    if text is None:
        return None
    raw = str(text)
    if len(raw) <= limit:
        return raw
    return raw[: limit - 1].rstrip() + "…"


def _customer_name(customer: Optional[Customer]) -> str:
    if not customer:
        return "Unknown"
    return f"{customer.first_name or ''} {customer.last_name or ''}".strip() or "Unknown"


async def resolve_lead(
    db: AsyncSession,
    user: User,
    *,
    lead_id: Optional[str] = None,
    search: Optional[str] = None,
) -> Dict[str, Any]:
    if lead_id:
        try:
            uid = UUID(str(lead_id))
        except (ValueError, TypeError):
            return {"error": "lead_id must be a UUID"}
        res = await db.execute(
            select(Lead)
            .options(selectinload(Lead.customer), selectinload(Lead.stage))
            .where(Lead.id == uid)
        )
        lead = res.scalar_one_or_none()
        if not lead:
            return {"error": "Lead not found"}
        if not await user_can_access_lead(db, user, lead.dealership_id, lead.assigned_to):
            return {"error": "You cannot open that lead"}
        return {"lead": lead}

    query = (search or "").strip()
    if not query:
        return {"error": "Pass lead_id or a customer name, phone, or email"}

    like = f"%{query}%"
    stmt = (
        select(Lead)
        .join(Customer, Lead.customer_id == Customer.id)
        .options(selectinload(Lead.customer), selectinload(Lead.stage))
        .where(
            or_(
                Customer.first_name.ilike(like),
                Customer.last_name.ilike(like),
                Customer.phone.ilike(like),
                Customer.email.ilike(like),
            )
        )
        .order_by(Lead.created_at.desc())
        .limit(8)
    )
    rows = list((await db.execute(stmt)).scalars().all())
    visible: List[Lead] = []
    for lead in rows:
        if await user_can_access_lead(db, user, lead.dealership_id, lead.assigned_to):
            visible.append(lead)
    if not visible:
        return {"error": f"No lead matched {query}"}
    if len(visible) > 1:
        return {
            "error": "Several leads matched. Call again with one lead_id.",
            "matches": [
                {
                    "lead_id": str(lead.id),
                    "name": _customer_name(lead.customer),
                    "phone": lead.customer.phone if lead.customer else None,
                    "stage": lead.stage.display_name if lead.stage else None,
                    "created_at": _iso(lead.created_at),
                }
                for lead in visible
            ],
        }
    return {"lead": visible[0]}


def lead_brief(lead: Lead) -> Dict[str, Any]:
    customer = lead.customer
    return {
        "lead_id": str(lead.id),
        "name": _customer_name(customer),
        "phone": customer.phone if customer else None,
        "email": customer.email if customer else None,
        "stage": lead.stage.display_name if lead.stage else None,
        "outcome": lead.outcome,
        "source": lead.source.value if getattr(lead.source, "value", None) else str(lead.source),
        "is_active": lead.is_active,
        "down_payment": float(lead.down_payment) if lead.down_payment is not None else None,
        "interested_in": lead.interested_in,
        "created_at": _iso(lead.created_at),
        "assigned_to": str(lead.assigned_to) if lead.assigned_to else None,
        "bdc_assigned_to_id": str(lead.bdc_assigned_to_id) if lead.bdc_assigned_to_id else None,
    }


async def get_lead_timeline(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    resolved = await resolve_lead(
        db, user, lead_id=args.get("lead_id"), search=args.get("search") or args.get("name")
    )
    if resolved.get("error"):
        return resolved
    lead: Lead = resolved["lead"]
    events: List[Dict[str, Any]] = []

    activities = (
        await db.execute(
            select(Activity)
            .where(Activity.lead_id == lead.id)
            .order_by(Activity.created_at.asc())
            .limit(200)
        )
    ).scalars().all()
    for row in activities:
        events.append(
            {
                "at": _iso(row.created_at),
                "kind": "activity",
                "type": row.type.value if getattr(row.type, "value", None) else str(row.type),
                "description": row.description,
                "meta": row.meta_data or {},
            }
        )

    calls = (
        await db.execute(
            select(CallLog)
            .where(CallLog.lead_id == lead.id)
            .order_by(CallLog.created_at.asc())
            .limit(80)
        )
    ).scalars().all()
    for row in calls:
        events.append(
            {
                "at": _iso(row.started_at or row.created_at),
                "kind": "call",
                "call_id": str(row.id),
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "status": row.status.value if getattr(row.status, "value", None) else str(row.status),
                "duration_seconds": row.duration_seconds,
                "outcome": row.outcome,
                "notes": row.notes,
                "transcript": _clip(row.transcript, 2500),
                "has_transcript": bool(row.transcript),
            }
        )

    sms_rows = (
        await db.execute(
            select(SMSLog)
            .where(or_(SMSLog.lead_id == lead.id, SMSLog.customer_id == lead.customer_id))
            .order_by(SMSLog.created_at.asc())
            .limit(80)
        )
    ).scalars().all()
    for row in sms_rows:
        events.append(
            {
                "at": _iso(row.sent_at or row.created_at),
                "kind": "sms",
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "category": row.category,
                "body": _clip(row.body, 1000),
            }
        )

    wa_rows = (
        await db.execute(
            select(WhatsAppLog)
            .where(
                or_(
                    WhatsAppLog.lead_id == lead.id,
                    WhatsAppLog.customer_id == lead.customer_id,
                )
            )
            .order_by(WhatsAppLog.created_at.asc())
            .limit(80)
        )
    ).scalars().all()
    for row in wa_rows:
        events.append(
            {
                "at": _iso(row.sent_at or row.received_at or row.created_at),
                "kind": "whatsapp",
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "body": _clip(row.body, 1000),
            }
        )

    appointments = (
        await db.execute(
            select(Appointment)
            .where(Appointment.lead_id == lead.id)
            .order_by(Appointment.scheduled_at.asc())
        )
    ).scalars().all()
    for row in appointments:
        events.append(
            {
                "at": _iso(row.scheduled_at),
                "kind": "appointment",
                "appointment_id": str(row.id),
                "status": row.status.value if getattr(row.status, "value", None) else str(row.status),
                "appointment_type": (
                    row.appointment_type.value
                    if getattr(row.appointment_type, "value", None)
                    else str(row.appointment_type)
                ),
                "confirmed_at": _iso(row.confirmed_at),
            }
        )

    visits = (
        await db.execute(
            select(ShowroomVisit)
            .where(ShowroomVisit.lead_id == lead.id)
            .order_by(ShowroomVisit.checked_in_at.asc())
        )
    ).scalars().all()
    for row in visits:
        events.append(
            {
                "at": _iso(row.checked_in_at),
                "kind": "showroom_visit",
                "checked_out_at": _iso(row.checked_out_at),
                "outcome": (
                    row.outcome.value if row.outcome and getattr(row.outcome, "value", None) else row.outcome
                ),
                "notes": row.notes,
            }
        )

    follow_ups = (
        await db.execute(
            select(FollowUp)
            .where(FollowUp.lead_id == lead.id)
            .order_by(FollowUp.scheduled_at.asc())
        )
    ).scalars().all()
    for row in follow_ups:
        events.append(
            {
                "at": _iso(row.scheduled_at),
                "kind": "follow_up",
                "status": row.status.value if getattr(row.status, "value", None) else str(row.status),
                "notes": row.notes,
            }
        )

    events.sort(key=lambda item: item.get("at") or "")
    truncated = len(events) > MAX_EVENTS
    return {
        "lead": lead_brief(lead),
        "event_count": len(events),
        "truncated": truncated,
        "events": events[:MAX_EVENTS],
        "lead_ids": [str(lead.id)],
        "note": (
            "This timeline includes activity rows plus calls, SMS, WhatsApp, "
            "appointments, visits, and follow-ups, even when the activity feed missed them."
        ),
    }


async def get_call_transcript(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    call_id = args.get("call_id")
    if call_id:
        try:
            uid = UUID(str(call_id))
        except (ValueError, TypeError):
            return {"error": "call_id must be a UUID"}
        row = (
            await db.execute(select(CallLog).where(CallLog.id == uid))
        ).scalar_one_or_none()
        if not row:
            return {"error": "Call not found"}
        if row.lead_id:
            resolved = await resolve_lead(db, user, lead_id=str(row.lead_id))
            if resolved.get("error"):
                return resolved
        return {
            "call_id": str(row.id),
            "lead_id": str(row.lead_id) if row.lead_id else None,
            "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
            "status": row.status.value if getattr(row.status, "value", None) else str(row.status),
            "duration_seconds": row.duration_seconds,
            "started_at": _iso(row.started_at or row.created_at),
            "transcript_status": row.transcript_status,
            "transcript": _clip(row.transcript) or "",
            "lead_ids": [str(row.lead_id)] if row.lead_id else [],
        }

    resolved = await resolve_lead(
        db, user, lead_id=args.get("lead_id"), search=args.get("search") or args.get("name")
    )
    if resolved.get("error"):
        return resolved
    lead: Lead = resolved["lead"]
    rows = (
        await db.execute(
            select(CallLog)
            .where(CallLog.lead_id == lead.id)
            .order_by(CallLog.created_at.desc())
            .limit(8)
        )
    ).scalars().all()
    return {
        "lead": lead_brief(lead),
        "calls": [
            {
                "call_id": str(row.id),
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "status": row.status.value if getattr(row.status, "value", None) else str(row.status),
                "duration_seconds": row.duration_seconds,
                "started_at": _iso(row.started_at or row.created_at),
                "transcript_status": row.transcript_status,
                "transcript": _clip(row.transcript) or "",
            }
            for row in rows
        ],
        "lead_ids": [str(lead.id)],
    }


async def get_conversation_thread(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    resolved = await resolve_lead(
        db, user, lead_id=args.get("lead_id"), search=args.get("search") or args.get("name")
    )
    if resolved.get("error"):
        return resolved
    lead: Lead = resolved["lead"]
    messages: List[Dict[str, Any]] = []

    sms_rows = (
        await db.execute(
            select(SMSLog)
            .where(or_(SMSLog.lead_id == lead.id, SMSLog.customer_id == lead.customer_id))
            .order_by(SMSLog.created_at.asc())
            .limit(MAX_THREAD)
        )
    ).scalars().all()
    for row in sms_rows:
        messages.append(
            {
                "at": _iso(row.sent_at or row.created_at),
                "channel": "sms",
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "category": row.category,
                "body": row.body,
            }
        )

    wa_rows = (
        await db.execute(
            select(WhatsAppLog)
            .where(
                or_(
                    WhatsAppLog.lead_id == lead.id,
                    WhatsAppLog.customer_id == lead.customer_id,
                )
            )
            .order_by(WhatsAppLog.created_at.asc())
            .limit(MAX_THREAD)
        )
    ).scalars().all()
    for row in wa_rows:
        messages.append(
            {
                "at": _iso(row.sent_at or row.received_at or row.created_at),
                "channel": "whatsapp",
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "body": row.body,
            }
        )

    messages.sort(key=lambda item: item.get("at") or "")
    return {
        "lead": lead_brief(lead),
        "message_count": len(messages),
        "messages": messages[-MAX_THREAD:],
        "lead_ids": [str(lead.id)],
    }


MAX_SITUATION_LEADS = 20
RECENT_NOTES = 4
RECENT_MESSAGES = 6
RECENT_CALLS = 2


def _activity_text(activity: Activity) -> str:
    meta = activity.meta_data or {}
    content = (
        meta.get("content")
        or meta.get("body")
        or meta.get("body_preview")
        or meta.get("notes")
        or meta.get("summary")
        or activity.description
        or ""
    )
    return str(content).strip()


async def inspect_lead_situations(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    """Read notes, texts, and recent calls for several leads in one pass."""
    raw_ids = args.get("lead_ids") or []
    if isinstance(raw_ids, str):
        raw_ids = [part.strip() for part in raw_ids.split(",") if part.strip()]
    ids: List[UUID] = []
    for value in raw_ids:
        try:
            ids.append(UUID(str(value)))
        except (ValueError, TypeError):
            continue
    if not ids:
        return {"error": "Pass lead_ids from the leads already found in this chat."}
    ids = ids[:MAX_SITUATION_LEADS]

    leads = list(
        (
            await db.execute(
                select(Lead)
                .options(selectinload(Lead.customer), selectinload(Lead.stage))
                .where(Lead.id.in_(ids))
            )
        ).scalars().all()
    )
    visible: List[Lead] = []
    for lead in leads:
        if await user_can_access_lead(db, user, lead.dealership_id, lead.assigned_to):
            visible.append(lead)
    if not visible:
        return {"error": "None of those leads are visible to you."}

    visible_ids = [lead.id for lead in visible]
    customer_ids = [lead.customer_id for lead in visible if lead.customer_id]
    lead_by_customer = {
        lead.customer_id: lead.id for lead in visible if lead.customer_id
    }

    activities = list(
        (
            await db.execute(
                select(Activity)
                .where(Activity.lead_id.in_(visible_ids))
                .order_by(Activity.created_at.desc())
                .limit(400)
            )
        ).scalars().all()
    )
    sms_filter = SMSLog.lead_id.in_(visible_ids)
    wa_filter = WhatsAppLog.lead_id.in_(visible_ids)
    if customer_ids:
        sms_filter = or_(sms_filter, SMSLog.customer_id.in_(customer_ids))
        wa_filter = or_(wa_filter, WhatsAppLog.customer_id.in_(customer_ids))
    sms_rows = list(
        (
            await db.execute(
                select(SMSLog)
                .where(sms_filter)
                .order_by(SMSLog.created_at.desc())
                .limit(240)
            )
        ).scalars().all()
    )
    wa_rows = list(
        (
            await db.execute(
                select(WhatsAppLog)
                .where(wa_filter)
                .order_by(WhatsAppLog.created_at.desc())
                .limit(240)
            )
        ).scalars().all()
    )
    call_rows = list(
        (
            await db.execute(
                select(CallLog)
                .where(CallLog.lead_id.in_(visible_ids))
                .order_by(CallLog.created_at.desc())
                .limit(120)
            )
        ).scalars().all()
    )

    notes_by_lead: Dict[UUID, List[Dict[str, Any]]] = {lead.id: [] for lead in visible}
    for row in activities:
        if not row.lead_id or row.lead_id not in notes_by_lead:
            continue
        if row.type not in {
            ActivityType.NOTE_ADDED,
            ActivityType.STATUS_CHANGED,
            ActivityType.FOLLOW_UP_SCHEDULED,
            ActivityType.FOLLOW_UP_COMPLETED,
            ActivityType.FOLLOW_UP_MISSED,
        }:
            continue
        bucket = notes_by_lead[row.lead_id]
        if len(bucket) >= RECENT_NOTES:
            continue
        text = _clip(_activity_text(row), 280)
        if not text:
            continue
        bucket.append(
            {
                "at": _iso(row.created_at),
                "type": row.type.value if getattr(row.type, "value", None) else str(row.type),
                "text": text,
            }
        )

    messages_by_lead: Dict[UUID, List[Dict[str, Any]]] = {lead.id: [] for lead in visible}
    for row in sms_rows:
        lead_id = row.lead_id or lead_by_customer.get(row.customer_id)
        if not lead_id or lead_id not in messages_by_lead:
            continue
        bucket = messages_by_lead[lead_id]
        if len(bucket) >= RECENT_MESSAGES:
            continue
        bucket.append(
            {
                "at": _iso(row.sent_at or row.created_at),
                "channel": "sms",
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "body": _clip(row.body, 220),
            }
        )
    for row in wa_rows:
        lead_id = row.lead_id or lead_by_customer.get(row.customer_id)
        if not lead_id or lead_id not in messages_by_lead:
            continue
        bucket = messages_by_lead[lead_id]
        if len(bucket) >= RECENT_MESSAGES:
            continue
        bucket.append(
            {
                "at": _iso(row.sent_at or row.received_at or row.created_at),
                "channel": "whatsapp",
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "body": _clip(row.body, 220),
            }
        )
    for lead_id, bucket in messages_by_lead.items():
        bucket.sort(key=lambda item: item.get("at") or "")

    calls_by_lead: Dict[UUID, List[Dict[str, Any]]] = {lead.id: [] for lead in visible}
    for row in call_rows:
        if not row.lead_id or row.lead_id not in calls_by_lead:
            continue
        bucket = calls_by_lead[row.lead_id]
        if len(bucket) >= RECENT_CALLS:
            continue
        bucket.append(
            {
                "at": _iso(row.started_at or row.created_at),
                "direction": row.direction.value if getattr(row.direction, "value", None) else str(row.direction),
                "status": row.status.value if getattr(row.status, "value", None) else str(row.status),
                "outcome": row.outcome,
                "duration_seconds": row.duration_seconds,
                "notes": _clip(row.notes, 180),
                "has_transcript": bool(row.transcript),
            }
        )

    situations = []
    for lead in visible:
        situations.append(
            {
                **lead_brief(lead),
                "recent_notes": notes_by_lead.get(lead.id) or [],
                "recent_messages": messages_by_lead.get(lead.id) or [],
                "recent_calls": calls_by_lead.get(lead.id) or [],
            }
        )

    return {
        "lead_count": len(situations),
        "leads": situations,
        "lead_ids": [str(lead.id) for lead in visible],
        "note": (
            "Use these notes, texts, and calls to describe each lead's situation. "
            "Do not dump raw records back to the user."
        ),
    }
