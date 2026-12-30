"""Per-user notification on/off preferences."""
from __future__ import annotations

from typing import Any, Dict, Iterable, Optional
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models.notification import NotificationType
from app.models.user import User

INCOMING_CALL = "INCOMING_CALL"
EMAIL_ENABLED = "email_enabled"

TYPE_CATALOG = [
    {"key": "SALES_COACHING", "group": "Sales Boss", "label": "Sales Boss coaching", "description": "Misses, next lines, no-shows, and check-in coaching"},
    {"key": "NEW_LEAD", "group": "Leads", "label": "New lead", "description": "When a new lead arrives in the dealership"},
    {"key": "LEAD_ASSIGNED", "group": "Leads", "label": "Lead assigned", "description": "When a lead is assigned to you"},
    {"key": "LEAD_UPDATED", "group": "Leads", "label": "Lead updated", "description": "When a lead status changes"},
    {"key": "LEAD_MULTI_CAMPAIGN", "group": "Leads", "label": "Duplicate lead", "description": "When a lead appears in another campaign"},
    {"key": "SKATE_ALERT", "group": "Leads", "label": "Skate alert", "description": "When someone acts on a lead assigned to another person"},
    {"key": "WHATSAPP_NEW_LEAD", "group": "Conversations", "label": "New WhatsApp lead", "description": "When an unknown number starts a WhatsApp conversation"},
    {"key": "WHATSAPP_RECEIVED", "group": "Conversations", "label": "WhatsApp message", "description": "When a lead sends a WhatsApp message"},
    {"key": "SMS_RECEIVED", "group": "Conversations", "label": "Text message", "description": "When a lead sends an SMS"},
    {"key": "EMAIL_RECEIVED", "group": "Conversations", "label": "Email reply", "description": "When a lead replies by email"},
    {"key": "MENTION", "group": "Conversations", "label": "Mention", "description": "When someone @mentions you in a note"},
    {"key": "FOLLOW_UP_SCHEDULED", "group": "Follow-ups", "label": "Follow-up scheduled", "description": "When a follow-up is scheduled"},
    {"key": "FOLLOW_UP_DUE", "group": "Follow-ups", "label": "Follow-up due", "description": "When a follow-up is due"},
    {"key": "FOLLOW_UP_OVERDUE", "group": "Follow-ups", "label": "Follow-up overdue", "description": "When a follow-up is missed"},
    {"key": "APPOINTMENT_REMINDER", "group": "Appointments", "label": "Appointment reminder", "description": "Reminders before scheduled appointments"},
    {"key": "APPOINTMENT_MISSED", "group": "Appointments", "label": "Missed appointment", "description": "When an appointment is missed"},
    {"key": INCOMING_CALL, "group": "Calls", "label": "Incoming call", "description": "Softphone ring when the CRM tab is in the background"},
    {"key": "MISSED_CALL", "group": "Calls", "label": "Missed call", "description": "When an inbound call is not answered"},
    {"key": "VOICEMAIL", "group": "Calls", "label": "Voicemail", "description": "When a caller leaves a voicemail"},
    {"key": "VOICE_NUMBER_SPAM", "group": "Calls", "label": "Spam number", "description": "When a pool number is paused after a spam label"},
    {"key": "ADMIN_REMINDER", "group": "System", "label": "Admin reminder", "description": "Reminders sent by a manager"},
    {"key": "SYSTEM", "group": "System", "label": "System", "description": "Other system notifications"},
]

KNOWN_KEYS = {item["key"] for item in TYPE_CATALOG}


def default_preferences() -> Dict[str, Any]:
    prefs = {key: True for key in KNOWN_KEYS}
    prefs[EMAIL_ENABLED] = True
    return prefs


def normalize_preferences(raw: Optional[dict]) -> Dict[str, Any]:
    prefs = default_preferences()
    if not isinstance(raw, dict):
        return prefs
    for key, value in raw.items():
        if key == EMAIL_ENABLED or key in KNOWN_KEYS:
            prefs[key] = bool(value)
    return prefs


def type_enabled(prefs: Dict[str, Any], key: str) -> bool:
    return bool(prefs.get(key, True))


async def get_user_preferences(db: AsyncSession, user_id: UUID) -> Dict[str, Any]:
    raw = (
        await db.execute(select(User.notification_preferences).where(User.id == user_id))
    ).scalar_one_or_none()
    return normalize_preferences(raw)


async def user_wants_type(db: AsyncSession, user_id: UUID, notification_type: NotificationType | str) -> bool:
    key = notification_type.value if isinstance(notification_type, NotificationType) else str(notification_type).upper()
    prefs = await get_user_preferences(db, user_id)
    return type_enabled(prefs, key)


async def user_wants_email(db: AsyncSession, user_id: UUID) -> bool:
    prefs = await get_user_preferences(db, user_id)
    return bool(prefs.get(EMAIL_ENABLED, True))


async def filter_users_for_type(db: AsyncSession, user_ids: Iterable[UUID], key: str) -> list[UUID]:
    allowed: list[UUID] = []
    for user_id in user_ids:
        if await user_wants_type(db, user_id, key):
            allowed.append(user_id)
    return allowed


async def save_user_preferences(db: AsyncSession, user: User, updates: Dict[str, Any]) -> Dict[str, Any]:
    current = normalize_preferences(user.notification_preferences)
    for key, value in (updates or {}).items():
        if key == EMAIL_ENABLED or key in KNOWN_KEYS:
            current[key] = bool(value)
    user.notification_preferences = current
    flag_modified(user, "notification_preferences")
    await db.flush()
    return current


def catalog_with_values(prefs: Dict[str, Any]) -> Dict[str, Any]:
    normalized = normalize_preferences(prefs)
    return {
        "email_enabled": bool(normalized.get(EMAIL_ENABLED, True)),
        "types": [
            {**item, "enabled": bool(normalized.get(item["key"], True))}
            for item in TYPE_CATALOG
        ],
        "values": normalized,
    }
