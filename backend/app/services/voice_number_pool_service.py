"""
Sticky DID pool: one Twilio number per customer for calls and SMS.

New customers are spread across active pool numbers. Later calls and texts
reuse that same number. Paused/spam numbers stay reachable for inbound
callbacks but are not used for new outbound assignment.
"""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import List, Optional
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.call_log import CallDirection, CallLog, CallStatus
from app.models.customer import Customer
from app.models.dealership import Dealership
from app.models.dealership_voice_number import (
    POOL_STATUSES,
    STATUS_ACTIVE,
    STATUS_PAUSED,
    STATUS_SPAM,
    DealershipVoiceNumber,
)
from app.models.lead import Lead
from app.models.notification import NotificationType
from app.services.dealership_twilio_config_service import (
    digits_last10,
    get_effective_twilio_config,
)
from app.services.sms_service import sms_service

logger = logging.getLogger(__name__)

INTRO_CATEGORY = "conversation"
SPAM_LOOKBACK = timedelta(hours=24)
SPAM_MIN_OUTBOUND = 40
SPAM_MAX_ANSWER_RATE = 0.08
SPAM_PEER_MIN_ANSWER_RATE = 0.20


def normalize_pool_number(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    formatted = sms_service.format_phone_number(raw)
    if formatted:
        return formatted
    digits = "".join(c for c in raw if c.isdigit())
    if len(digits) == 10:
        return f"+1{digits}"
    if len(digits) == 11 and digits.startswith("1"):
        return f"+{digits}"
    return raw.strip() or None


def _same_number(a: Optional[str], b: Optional[str]) -> bool:
    return bool(a and b and digits_last10(a) == digits_last10(b) and len(digits_last10(a)) >= 10)


async def list_pool_numbers(
    db: AsyncSession, dealership_id: UUID
) -> List[DealershipVoiceNumber]:
    result = await db.execute(
        select(DealershipVoiceNumber)
        .where(DealershipVoiceNumber.dealership_id == dealership_id)
        .order_by(
            DealershipVoiceNumber.is_primary.desc(),
            DealershipVoiceNumber.created_at.asc(),
        )
    )
    return list(result.scalars().all())


async def find_pool_number(
    db: AsyncSession, phone: Optional[str]
) -> Optional[DealershipVoiceNumber]:
    key = digits_last10(phone or "")
    if len(key) < 10:
        return None
    result = await db.execute(select(DealershipVoiceNumber))
    for row in result.scalars().all():
        if digits_last10(row.phone_number) == key:
            return row
    return None


async def find_dealership_id_by_pool_number(
    db: AsyncSession, phone: Optional[str]
) -> Optional[UUID]:
    row = await find_pool_number(db, phone)
    return row.dealership_id if row else None


async def ensure_pool_seeded(db: AsyncSession, dealership_id: UUID) -> List[DealershipVoiceNumber]:
    """Make sure the current voice/SMS DID is in the pool as the primary number."""
    rows = await list_pool_numbers(db, dealership_id)
    effective = await get_effective_twilio_config(db, dealership_id)
    seeds = []
    for raw in (effective.voice_caller_id_number, effective.sms_from_number):
        number = normalize_pool_number(raw)
        if number and number not in seeds:
            seeds.append(number)
    existing_keys = {digits_last10(r.phone_number) for r in rows}
    changed = False
    for index, number in enumerate(seeds):
        if digits_last10(number) in existing_keys:
            continue
        taken = await find_pool_number(db, number)
        if taken:
            continue
        db.add(
            DealershipVoiceNumber(
                dealership_id=dealership_id,
                phone_number=number,
                is_primary=index == 0 and not any(r.is_primary for r in rows),
                status=STATUS_ACTIVE,
                label="Primary" if index == 0 else None,
            )
        )
        changed = True
        existing_keys.add(digits_last10(number))
    if changed:
        await db.flush()
        rows = await list_pool_numbers(db, dealership_id)
    if rows and not any(r.is_primary for r in rows):
        rows[0].is_primary = True
        await db.flush()
    return rows


async def add_pool_number(
    db: AsyncSession,
    dealership_id: UUID,
    phone_number: str,
    label: Optional[str] = None,
    twilio_sid: Optional[str] = None,
) -> DealershipVoiceNumber:
    number = normalize_pool_number(phone_number)
    if not number:
        raise ValueError("Invalid phone number")
    existing = await find_pool_number(db, number)
    if existing:
        if existing.dealership_id != dealership_id:
            raise ValueError("That number is already in another dealership pool")
        return existing
    await ensure_pool_seeded(db, dealership_id)
    row = DealershipVoiceNumber(
        dealership_id=dealership_id,
        phone_number=number,
        twilio_sid=twilio_sid,
        label=label,
        is_primary=False,
        status=STATUS_ACTIVE,
    )
    db.add(row)
    await db.flush()
    return row


async def assigned_customer_counts(
    db: AsyncSession, dealership_id: UUID
) -> dict[str, int]:
    result = await db.execute(
        select(Customer.assigned_twilio_number, func.count(Customer.id))
        .where(Customer.assigned_twilio_number.is_not(None))
        .group_by(Customer.assigned_twilio_number)
    )
    counts: dict[str, int] = {}
    pool = await list_pool_numbers(db, dealership_id)
    pool_keys = {digits_last10(r.phone_number): r.phone_number for r in pool}
    for number, count in result.all():
        key = digits_last10(number)
        if key in pool_keys:
            counts[pool_keys[key]] = int(count)
    return counts


def _active_rows(rows: List[DealershipVoiceNumber]) -> List[DealershipVoiceNumber]:
    return [r for r in rows if r.status == STATUS_ACTIVE]


async def _pick_least_assigned(
    db: AsyncSession, dealership_id: UUID, rows: List[DealershipVoiceNumber]
) -> Optional[DealershipVoiceNumber]:
    active = _active_rows(rows)
    if not active:
        return None
    counts = await assigned_customer_counts(db, dealership_id)
    active.sort(key=lambda r: (counts.get(r.phone_number, 0), 0 if not r.is_primary else 1, r.created_at))
    return active[0]


async def _load_customer_for_assignment(
    db: AsyncSession,
    customer: Optional[Customer] = None,
    customer_id: Optional[UUID] = None,
    lead: Optional[Lead] = None,
    phone: Optional[str] = None,
) -> Optional[Customer]:
    if customer is not None:
        return customer
    if customer_id:
        return await db.get(Customer, customer_id)
    if lead and lead.customer_id:
        return await db.get(Customer, lead.customer_id)
    if phone:
        suffix = digits_last10(phone)
        if len(suffix) >= 10:
            result = await db.execute(
                select(Customer).where(Customer.phone.ilike(f"%{suffix}")).limit(1)
            )
            return result.scalar_one_or_none()
    return None


async def resolve_customer_did(
    db: AsyncSession,
    dealership_id: Optional[UUID],
    *,
    customer: Optional[Customer] = None,
    customer_id: Optional[UUID] = None,
    lead: Optional[Lead] = None,
    phone: Optional[str] = None,
    inbound_to: Optional[str] = None,
    persist: bool = True,
) -> Optional[str]:
    """
    Return the sticky DID for this customer, assigning one when needed.

    inbound_to pins the customer to the number they just called or texted,
    as long as that DID belongs to this dealership pool.
    """
    if not dealership_id:
        return None
    rows = await ensure_pool_seeded(db, dealership_id)
    if not rows:
        effective = await get_effective_twilio_config(db, dealership_id)
        return normalize_pool_number(
            effective.voice_caller_id_number or effective.sms_from_number
        )

    customer = await _load_customer_for_assignment(
        db, customer=customer, customer_id=customer_id, lead=lead, phone=phone
    )

    inbound_row = None
    if inbound_to:
        inbound_row = next((r for r in rows if _same_number(r.phone_number, inbound_to)), None)

    assigned = None
    if customer and customer.assigned_twilio_number:
        assigned = next(
            (r for r in rows if _same_number(r.phone_number, customer.assigned_twilio_number)),
            None,
        )

    chosen: Optional[DealershipVoiceNumber] = None
    if assigned and assigned.status == STATUS_ACTIVE:
        chosen = assigned
    elif inbound_row:
        # First contact on this DID, or the old assignment is no longer usable.
        chosen = inbound_row if inbound_row.status == STATUS_ACTIVE else None
        if chosen is None:
            chosen = await _pick_least_assigned(db, dealership_id, rows) or inbound_row
    else:
        chosen = await _pick_least_assigned(db, dealership_id, rows)

    if not chosen:
        chosen = next((r for r in rows if r.is_primary), rows[0])

    if persist and customer and chosen and customer.assigned_twilio_number != chosen.phone_number:
        customer.assigned_twilio_number = chosen.phone_number
        await db.flush()

    return chosen.phone_number if chosen else None


async def resolve_sms_from_for_phone(
    db: AsyncSession,
    dealership_id: Optional[UUID],
    phone: Optional[str],
    customer: Optional[Customer] = None,
    lead: Optional[Lead] = None,
) -> Optional[str]:
    return await resolve_customer_did(
        db,
        dealership_id,
        customer=customer,
        lead=lead,
        phone=phone,
        persist=True,
    )


async def update_pool_number(
    db: AsyncSession,
    row: DealershipVoiceNumber,
    *,
    label: Optional[str] = None,
    status: Optional[str] = None,
    spam_reason: Optional[str] = None,
    is_primary: Optional[bool] = None,
    notify: bool = True,
) -> DealershipVoiceNumber:
    previous_status = row.status
    if label is not None:
        row.label = label
    if is_primary is True:
        others = await list_pool_numbers(db, row.dealership_id)
        for other in others:
            other.is_primary = other.id == row.id
        row.is_primary = True
    if status is not None:
        if status not in POOL_STATUSES:
            raise ValueError("status must be active, paused, or spam")
        row.status = status
        if status == STATUS_SPAM:
            row.spam_reason = spam_reason or row.spam_reason or "Marked as spam"
            row.spam_marked_at = utc_now()
        elif status == STATUS_ACTIVE:
            row.spam_reason = None
            row.spam_marked_at = None
        elif status == STATUS_PAUSED and spam_reason:
            row.spam_reason = spam_reason
    row.updated_at = utc_now()
    await db.flush()

    if notify and previous_status == STATUS_ACTIVE and row.status in {STATUS_PAUSED, STATUS_SPAM}:
        await notify_pool_number_paused(db, row)
    return row


async def notify_pool_number_paused(db: AsyncSession, row: DealershipVoiceNumber) -> None:
    from app.core.permissions import UserRole
    from app.models.user import User
    from app.services.notification_service import NotificationService

    result = await db.execute(
        select(User).where(
            User.dealership_id == row.dealership_id,
            User.is_active == True,
            User.role.in_([UserRole.DEALERSHIP_ADMIN, UserRole.DEALERSHIP_OWNER, UserRole.SUPER_ADMIN]),
        )
    )
    recipients = list(result.scalars().all())
    super_admins = await db.execute(
        select(User).where(User.role == UserRole.SUPER_ADMIN, User.is_active == True)
    )
    by_id = {u.id: u for u in recipients}
    for user in super_admins.scalars().all():
        by_id[user.id] = user

    status_label = "spam" if row.status == STATUS_SPAM else "paused"
    title = f"Calling number {status_label}: {row.phone_number}"
    message = (
        f"{row.phone_number} was removed from outbound rotation"
        + (f" ({row.spam_reason})" if row.spam_reason else "")
        + ". Callbacks to this number still ring the CRM. Customers on this number will get a new caller ID on the next outbound call."
    )
    notif = NotificationService(db)
    for user in by_id.values():
        try:
            await notif.create_notification(
                user_id=user.id,
                notification_type=NotificationType.VOICE_NUMBER_SPAM,
                title=title,
                message=message,
                link="/settings/dealership",
                related_id=row.id,
                related_type="voice_number",
                send_push=True,
                send_email=True,
                send_sms=False,
            )
        except Exception as e:
            logger.warning("Failed to notify %s about paused DID %s: %s", user.id, row.phone_number, e)


def intro_sms_body(dealership_name: str, language: Optional[str], did: str) -> str:
    name = dealership_name or "our dealership"
    pretty = did
    if (language or "").lower().startswith("en"):
        return (
            f"Hi, this is {name}. You can reply to this text or call us back at {pretty}. "
            "Save this number so you always reach the same team."
        )
    return (
        f"Hola, le escribimos de {name}. Puede responder a este mensaje o llamarnos al {pretty}. "
        "Guarde este número para contactarnos siempre con el mismo equipo."
    )


async def send_number_intro_sms(
    db: AsyncSession,
    *,
    customer: Optional[Customer],
    dealership_id: Optional[UUID],
    lead_id: Optional[UUID] = None,
    did: Optional[str] = None,
) -> bool:
    """One-time text telling the customer they can message/call this same number."""
    if not customer or not customer.phone or not dealership_id:
        return False
    if customer.number_intro_sms_sent_at or customer.sms_opted_out:
        return False

    assigned = did or await resolve_customer_did(
        db, dealership_id, customer=customer, persist=True
    )
    if not assigned:
        return False

    language = None
    if lead_id:
        lead = await db.get(Lead, lead_id)
        language = lead.language if lead else None
    dealership = await db.get(Dealership, dealership_id)
    body = intro_sms_body(dealership.name if dealership else "", language, assigned)

    from app.services.sms_conversation_service import SMSConversationService

    ok, _, error = await SMSConversationService(db).send_sms(
        to_number=customer.phone,
        body=body,
        user_id=None,
        lead_id=lead_id,
        dealership_id=dealership_id,
        category=INTRO_CATEGORY,
        from_phone=assigned,
    )
    if ok:
        customer.number_intro_sms_sent_at = utc_now()
        await db.flush()
        return True
    logger.info("DID intro SMS not sent for customer %s: %s", customer.id, error)
    return False


async def maybe_send_intro_after_call(db: AsyncSession, call_log: CallLog) -> None:
    if not call_log.dealership_id:
        return
    customer = None
    if call_log.customer_id:
        customer = await db.get(Customer, call_log.customer_id)
    if customer is None:
        phone = call_log.to_number if call_log.direction == CallDirection.OUTBOUND else call_log.from_number
        customer = await _load_customer_for_assignment(db, phone=phone)
    if not customer:
        return
    did = (
        call_log.from_number
        if call_log.direction == CallDirection.OUTBOUND
        else call_log.to_number
    )
    await resolve_customer_did(
        db,
        call_log.dealership_id,
        customer=customer,
        inbound_to=call_log.to_number if call_log.direction == CallDirection.INBOUND else None,
        persist=True,
    )
    await send_number_intro_sms(
        db,
        customer=customer,
        dealership_id=call_log.dealership_id,
        lead_id=call_log.lead_id,
        did=did,
    )


async def run_pool_spam_health_check(db: AsyncSession) -> int:
    """
    Pause a DID when its recent outbound answer rate collapses versus the rest of the pool.
    Manual mark-as-spam remains the primary control; this is a safety net.
    """
    since = utc_now() - SPAM_LOOKBACK
    result = await db.execute(select(DealershipVoiceNumber).where(DealershipVoiceNumber.status == STATUS_ACTIVE))
    rows = list(result.scalars().all())
    paused = 0
    by_dealership: dict[UUID, List[DealershipVoiceNumber]] = {}
    for row in rows:
        by_dealership.setdefault(row.dealership_id, []).append(row)

    for dealership_id, pool in by_dealership.items():
        if len(pool) < 2:
            continue
        stats = []
        for row in pool:
            key = digits_last10(row.phone_number)
            outbound = await db.execute(
                select(CallLog.status, func.count(CallLog.id))
                .where(
                    CallLog.dealership_id == dealership_id,
                    CallLog.direction == CallDirection.OUTBOUND,
                    CallLog.created_at >= since,
                    CallLog.from_number.ilike(f"%{key}"),
                )
                .group_by(CallLog.status)
            )
            counts = {status: int(count) for status, count in outbound.all()}
            total = sum(counts.values())
            answered = counts.get(CallStatus.COMPLETED, 0) + counts.get(CallStatus.IN_PROGRESS, 0)
            rate = (answered / total) if total else 1.0
            stats.append((row, total, rate))

        healthy_rates = [rate for _, total, rate in stats if total >= 10]
        peer_rate = (sum(healthy_rates) / len(healthy_rates)) if healthy_rates else 1.0
        for row, total, rate in stats:
            if total < SPAM_MIN_OUTBOUND:
                continue
            if rate <= SPAM_MAX_ANSWER_RATE and peer_rate >= SPAM_PEER_MIN_ANSWER_RATE:
                await update_pool_number(
                    db,
                    row,
                    status=STATUS_SPAM,
                    spam_reason=(
                        f"Auto-paused: {int(rate * 100)}% answer rate over {total} outbound calls "
                        f"in 24h (pool average {int(peer_rate * 100)}%)"
                    ),
                    notify=True,
                )
                paused += 1
                logger.warning("Auto-paused spam DID %s for dealership %s", row.phone_number, dealership_id)
    if paused:
        await db.commit()
    return paused


async def run_pool_spam_health_check_job() -> None:
    from app.db.database import async_session_maker

    try:
        async with async_session_maker() as db:
            paused = await run_pool_spam_health_check(db)
            if paused:
                logger.info("Pool spam health check paused %s number(s)", paused)
    except Exception:
        logger.exception("Pool spam health check failed")
