"""
Chat worker.

Runs only when a customer replies. Azure OpenAI reads that thread once,
including a new photo, voice note, or video note, and answers like a
person within a few seconds. Facts are saved along the way. It stops
when a visit is set or the customer is done. It never notifies a rep.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.config import settings
from app.core.timezone import utc_now
from app.models.activity import ActivityType
from app.models.ai_lead_worker import AiLeadWorkerState
from app.models.customer import Customer
from app.models.dealership import Dealership
from app.models.lead import Lead
from app.models.sms_log import MessageDirection, SMSLog
from app.models.whatsapp_log import WhatsAppDirection, WhatsAppLog
from app.services.activity import ActivityService

logger = logging.getLogger(__name__)

CHECKLIST = ("zip", "vehicle", "down_payment", "credit")
HANDOFF_REASONS = frozenset({"handoff", "opted_out", "closed"})
FALLBACK_QUESTIONS = {
    "en": {
        "zip": "What's your ZIP code?",
        "vehicle": "Which vehicle or brand are you looking at?",
        "down_payment": "How much are you able to put down?",
        "credit": "About where is your credit, or what score have you seen?",
    },
    "es": {
        "zip": "¿Cuál es tu código postal?",
        "vehicle": "¿Qué vehículo o marca te interesa?",
        "down_payment": "¿Cuánto puedes dar de enganche?",
        "credit": "¿Cómo está tu crédito, o qué puntaje has visto?",
    },
}
NUDGE_PREFIX = {
    "en": ("Checking back in. ", "Good morning. "),
    "es": ("Te escribo de nuevo. ", "Buenos días. "),
}

_pending: dict[str, asyncio.Task] = {}
_ai_bdc_user_id: Optional[UUID] = None
AI_BDC_EMAIL = "carvamonosai@carvamonos.com"
AI_BDC_NAME = "carvamonosAI"


def reply_language(language: Optional[str]) -> str:
    return "es" if (language or "").lower().startswith("es") else "en"


def missing_checklist(
    *,
    postal_code: Optional[str],
    interested_in: Optional[str],
    interested_brand: Optional[str],
    down_payment: Optional[Decimal],
    credit_score: Optional[int],
    credit_note: Optional[str],
) -> list[str]:
    """ZIP, a vehicle or brand, down payment, and a credit signal."""
    missing: list[str] = []
    if not (postal_code or "").strip():
        missing.append("zip")
    if not (interested_in or "").strip() and not (interested_brand or "").strip():
        missing.append("vehicle")
    if down_payment is None:
        missing.append("down_payment")
    if credit_score is None and not (credit_note or "").strip():
        missing.append("credit")
    return missing


def is_worked(**fields: Any) -> bool:
    return not missing_checklist(**fields)


def _clean_zip(value: Any) -> Optional[str]:
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) >= 5:
        return digits[:5]
    return None


def _clean_money(value: Any) -> Optional[Decimal]:
    if value is None or value is False:
        return None
    raw = str(value).strip().replace(",", "").replace("$", "")
    if not raw:
        return None
    try:
        amount = Decimal(raw)
    except (InvalidOperation, ValueError):
        return None
    if amount < 0 or amount > Decimal("1000000"):
        return None
    return amount.quantize(Decimal("0.01"))


def _clean_score(value: Any) -> Optional[int]:
    try:
        score = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    if 300 <= score <= 850:
        return score
    return None


def _clean_text(value: Any, limit: int) -> Optional[str]:
    text = " ".join(str(value or "").split())
    if not text:
        return None
    return text[:limit]


def sanitize_updates(raw: Any) -> list[dict[str, Any]]:
    """Keep only fields the model is allowed to write, with cleaned values."""
    if not isinstance(raw, list):
        return []
    allowed = {
        "postal_code": lambda v: _clean_zip(v),
        "interested_in": lambda v: _clean_text(v, 255),
        "interested_brand": lambda v: _clean_text(v, 100),
        "down_payment": _clean_money,
        "credit_score": _clean_score,
        "credit_note": lambda v: _clean_text(v, 200),
        "budget_range": lambda v: _clean_text(v, 100),
        "memory": lambda v: _clean_text(v, 800),
    }
    cleaned: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        field = item.get("field")
        if field not in allowed and field != "has_license":
            continue
        if field == "has_license":
            if isinstance(item.get("value"), bool):
                cleaned.append({"field": field, "value": item["value"], "replace": bool(item.get("replace"))})
            continue
        value = allowed[field](item.get("value"))
        if value is None:
            continue
        cleaned.append({"field": field, "value": value, "replace": bool(item.get("replace"))})
    return cleaned


def should_write(current: Any, new: Any, replace: bool) -> bool:
    if new is None or new == "":
        return False
    if current is None or current == "":
        return True
    return bool(replace) and current != new


def in_quiet_hours(local_hour: int, quiet_start: int, quiet_end: int) -> bool:
    if quiet_start == quiet_end:
        return False
    if quiet_start < quiet_end:
        return quiet_start <= local_hour < quiet_end
    return local_hour >= quiet_start or local_hour < quiet_end


def _zone(name: Optional[str]) -> ZoneInfo:
    try:
        return ZoneInfo(name or "America/New_York")
    except Exception:
        return ZoneInfo("America/New_York")


def shift_out_of_quiet(
    moment: datetime,
    tz_name: Optional[str],
    quiet_start: int,
    quiet_end: int,
) -> datetime:
    """Move a nudge out of quiet hours to the next quiet-end, in UTC."""
    tz = _zone(tz_name)
    local = moment.astimezone(tz)
    if not in_quiet_hours(local.hour, quiet_start, quiet_end):
        return moment.astimezone(timezone.utc)
    end = local.replace(hour=quiet_end, minute=0, second=0, microsecond=0)
    if end <= local:
        end = end + timedelta(days=1)
    return end.astimezone(timezone.utc)


def schedule_first_nudge(now: datetime, tz_name: Optional[str]) -> datetime:
    return shift_out_of_quiet(
        now + timedelta(hours=2),
        tz_name,
        settings.ai_outbound_quiet_hours_start,
        settings.ai_outbound_quiet_hours_end,
    )


def schedule_morning_nudge(now: datetime, tz_name: Optional[str]) -> datetime:
    tz = _zone(tz_name)
    local = now.astimezone(tz)
    morning = local.replace(
        hour=settings.ai_outbound_quiet_hours_end,
        minute=0,
        second=0,
        microsecond=0,
    )
    if morning <= local + timedelta(hours=1):
        morning = morning + timedelta(days=1)
    return morning.astimezone(timezone.utc)


def fallback_question(language: Optional[str], missing: list[str]) -> Optional[str]:
    if not missing:
        return None
    pack = FALLBACK_QUESTIONS[reply_language(language)]
    return pack[missing[0]]


def nudge_text(language: Optional[str], question: str, morning: bool) -> str:
    prefix = NUDGE_PREFIX[reply_language(language)][1 if morning else 0]
    return f"{prefix}{question}".strip()


def _bare_question(text: str) -> bool:
    return text.startswith(("What's", "Which", "How much", "About where", "¿"))


def _short_text(value: Any, limit: int) -> Optional[str]:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text[:limit] if text else None


def parse_visit_at(value: Any, now: datetime) -> Optional[datetime]:
    """A real future visit time. Vague text is ignored."""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    if parsed < now + timedelta(minutes=30) or parsed > now + timedelta(days=60):
        return None
    return parsed


def parse_model_payload(content: str) -> dict[str, Any]:
    empty = {
        "handoff": False,
        "done": False,
        "reply": None,
        "follow_up": None,
        "visit_at": None,
        "media_note": None,
        "updates": [],
    }
    try:
        data = json.loads(content or "")
    except json.JSONDecodeError:
        return empty
    if not isinstance(data, dict):
        return empty
    empty["handoff"] = bool(data.get("handoff"))
    empty["done"] = bool(data.get("done"))
    empty["reply"] = _short_text(data.get("reply"), 480)
    empty["follow_up"] = _short_text(data.get("follow_up"), 240)
    empty["media_note"] = _short_text(data.get("media_note"), 300)
    visit = data.get("visit_at")
    empty["visit_at"] = visit.strip() if isinstance(visit, str) and visit.strip() else None
    empty["updates"] = sanitize_updates(data.get("updates"))
    return empty


def media_kind(content_type: str, url: str) -> str:
    ct = (content_type or "").lower()
    path = (url or "").lower().split("?", 1)[0]
    if ct.startswith("image/") or path.endswith((".jpg", ".jpeg", ".png", ".webp", ".gif")):
        return "image"
    if ct.startswith("audio/") or path.endswith((".ogg", ".mp3", ".m4a", ".wav", ".amr", ".opus")):
        return "audio"
    if ct.startswith("video/") or path.endswith((".mp4", ".mov", ".3gp", ".webm")):
        return "video"
    return "file"


# Stages the AI is allowed to move. Later pipeline stages stay where a person put them.
_AI_EARLY_STAGES = {"", "new", "contacted", "follow_up", "browsing", "reschedule"}
_AI_HANDS_OFF_STAGES = {
    "in_showroom",
    "negotiation",
    "manager_review",
    "qualified",
    "converted",
    "lost",
    "not_interested",
    "couldnt_qualify",
}


def next_ai_stage(current: Optional[str], *, visit: bool, done: bool, replied: bool) -> Optional[str]:
    """Contacted after a reply, Interested when a visit is booked, Not Interested when they are done."""
    key = (current or "").strip().lower().replace(" ", "_")
    if key in _AI_HANDS_OFF_STAGES:
        return None
    if done and not visit:
        return None if key == "not_interested" else "not_interested"
    if visit and key != "interested":
        return "interested" if key in _AI_EARLY_STAGES or key == "interested" else None
    if replied and key in {"", "new"}:
        return "contacted"
    return None


def quiet_follow_up(language: Optional[str], interested_in: Optional[str], interested_brand: Optional[str]) -> str:
    thing = (interested_in or interested_brand or "").strip()
    if reply_language(language) == "es":
        if thing:
            return f"Sigo aquí si quieres ver el {thing}. ¿Mañana o el sábado?"
        return "Sigo aquí cuando quieras pasar. ¿Mañana o el sábado?"
    if thing:
        return f"Still happy to get you in to see the {thing}. Tomorrow or Saturday?"
    return "Still happy to get you in. Tomorrow or Saturday?"


async def ensure_ai_bdc_user_id(db: AsyncSession) -> Optional[UUID]:
    """The BDC user that owns every AI text, note, status change, and visit."""
    global _ai_bdc_user_id
    if _ai_bdc_user_id is not None:
        return _ai_bdc_user_id
    from sqlalchemy import func

    from app.core.permissions import UserRole
    from app.core.security import get_password_hash
    from app.models.dealership import Dealership
    from app.models.user import User
    from app.models.user_dealership_access import UserDealershipAccess

    result = await db.execute(select(User).where(func.lower(User.email) == AI_BDC_EMAIL))
    user = result.scalar_one_or_none()
    if user is None:
        import secrets

        user = User(
            email=AI_BDC_EMAIL,
            password_hash=get_password_hash(secrets.token_urlsafe(32)),
            first_name=AI_BDC_NAME,
            last_name="BDC",
            role=UserRole.BDC,
            dealership_id=None,
            is_active=True,
            is_verified=True,
            must_change_password=False,
        )
        db.add(user)
        await db.flush()
        logger.info("Created AI BDC user %s", user.id)
    dealerships = await db.execute(select(Dealership.id).where(Dealership.is_active.is_(True)))
    existing = await db.execute(
        select(UserDealershipAccess.dealership_id).where(UserDealershipAccess.user_id == user.id)
    )
    have = set(existing.scalars().all())
    for dealership_id in dealerships.scalars().all():
        if dealership_id not in have:
            db.add(UserDealershipAccess(user_id=user.id, dealership_id=dealership_id))
    await db.flush()
    _ai_bdc_user_id = user.id
    return user.id


def schedule_ai_lead_worker(lead_id: UUID, channel: str, message_sid: str) -> None:
    """Bundle a burst of texts, then qualify. Safe to call from the webhook."""
    if not settings.ai_lead_worker_ready or not message_sid:
        return
    key = str(lead_id)

    async def _wait() -> None:
        try:
            await asyncio.sleep(max(1, int(settings.ai_lead_worker_debounce_seconds)))
            from app.db.database import get_background_session_maker

            async with get_background_session_maker()() as db:
                await process_inbound(db, lead_id, channel, message_sid)
                await db.commit()
        except asyncio.CancelledError:
            return
        except Exception:
            logger.exception("AI lead worker failed for lead %s", lead_id)
        finally:
            current = _pending.get(key)
            if current is asyncio.current_task():
                _pending.pop(key, None)

    previous = _pending.get(key)
    if previous and not previous.done():
        previous.cancel()
    _pending[key] = asyncio.create_task(_wait())


async def process_inbound(
    db: AsyncSession,
    lead_id: UUID,
    channel: str,
    message_sid: str,
) -> None:
    lead = await _load_lead(db, lead_id)
    if lead is None or lead.customer is None:
        return
    actor_id = await ensure_ai_bdc_user_id(db)
    if actor_id is not None:
        lead.bdc_assigned_to_id = actor_id
    latest = await _latest_inbound(db, lead_id, channel)
    if latest is None or latest["sid"] != message_sid:
        return

    state = await _lock_state(db, lead_id, channel, latest["from_number"])
    if state.last_inbound_sid == message_sid or state.handling_sid == message_sid:
        return
    state.handling_sid = message_sid
    state.channel = channel
    state.reply_to = latest["from_number"] or state.reply_to
    await db.flush()

    customer = lead.customer
    if _blocked(lead, customer, channel):
        state.stopped_reason = "opted_out" if _opted_out(customer, channel) else "closed"
        state.next_nudge_at = None
        return
    if state.stopped_reason in HANDOFF_REASONS and state.stopped_reason != "handoff":
        return
    # A new reply after the nudge sequence ends starts the checklist again.
    if state.stopped_reason in {"exhausted", "window_closed"}:
        state.stopped_reason = None
        state.nudge_count = 0

    tz_name = await _timezone_name(db, lead.dealership_id)
    transcript, image_urls = await _prepare_thread(db, lead_id, channel, message_sid)
    if await _human_recently_texted(db, lead_id, channel, actor_id):
        from app.services.partner_inventory import stated_place

        place_name = stated_place(transcript)
        if place_name:
            customer.city = place_name
        state.last_inbound_sid = message_sid
        state.next_nudge_at = utc_now() + timedelta(hours=3)
        return
    lot = await _lot_for_lead(db, lead, customer, transcript)
    from app.services.partner_inventory import cars_near_reply, direct_customer_reply, reply_matches_lot, stated_place

    place_name = stated_place(transcript)
    if place_name:
        customer.city = place_name
        postal = (lot.get("place") or {}).get("postal_code")
        if postal and not customer.postal_code:
            customer.postal_code = postal
    direct = direct_customer_reply(transcript, lot, lead.language)
    if direct:
        payload = {
            "handoff": False,
            "done": False,
            "reply": direct,
            "follow_up": None,
            "visit_at": None,
            "media_note": None,
            "updates": [],
        }
    else:
        lead_file = await _lead_file(db, lead, customer, state, tz_name)
        payload = await _analyze(lead, transcript, image_urls, lot, lead_file)
        if payload.get("reply") and not reply_matches_lot(payload["reply"], lot):
            payload["reply"] = cars_near_reply(lot, lead.language)
    if payload.get("media_note"):
        await _save_media_note(db, channel, message_sid, payload["media_note"])
    changes = _apply_updates(lead, customer, state, payload["updates"])
    visit = parse_visit_at(payload.get("visit_at"), utc_now())
    if visit is not None and not agreed_visit(transcript, lot):
        visit = None
    if visit is not None:
        store_name = await _book_visit(db, lead, visit, actor_id, lot)
        changes.append(f"showroom visit at {store_name}" if store_name else "showroom visit")
    if changes:
        await ActivityService.log_activity(
            db,
            activity_type=ActivityType.LEAD_UPDATED,
            description="AI saved " + ", ".join(changes),
            user_id=actor_id,
            lead_id=lead.id,
            dealership_id=lead.dealership_id,
            meta_data={"source": "ai_lead_worker", "fields": changes},
            update_lead_activity=False,
        )

    state.last_inbound_sid = message_sid
    state.last_question = payload.get("follow_up") or quiet_follow_up(
        lead.language, lead.interested_in, lead.interested_brand
    )
    finished = bool(payload["handoff"] or payload["done"] or visit is not None)
    if payload["handoff"]:
        state.stopped_reason = "handoff"
    elif finished:
        state.stopped_reason = None
    if finished:
        state.worked_at = state.worked_at or utc_now()
        state.next_nudge_at = None
    else:
        state.worked_at = None

    replied = False
    if await _rep_is_in_thread(channel, lead_id):
        state.next_nudge_at = None
    else:
        reply = keep_known_links(payload["reply"], lot)
        if not reply and not finished:
            from app.services.partner_inventory import lot_fallback_reply

            reply = (
                lot_fallback_reply(lot, lead.language)
                or fallback_question(lead.language, _missing_for(lead, customer, state))
                or state.last_question
            )
        if reply:
            replied = await _send(db, lead, state, channel, reply, template=False, actor_id=actor_id)
            if replied:
                await _send_car_photos(db, lead, state, channel, transcript, lot, actor_id)
    await _apply_stage(
        db,
        lead,
        next_ai_stage(
            lead.stage.name if lead.stage else "new",
            visit=visit is not None,
            done=bool(payload["done"]),
            replied=replied,
        ),
        actor_id,
    )
    if not replied or finished:
        return
    state.last_outbound_at = utc_now()
    state.nudge_count = 0
    state.next_nudge_at = schedule_first_nudge(utc_now(), tz_name)


async def run_due_nudges(db: AsyncSession) -> int:
    """Send the 2-hour nudge, the next-morning nudge, then one template. No rep alerts."""
    if not settings.ai_lead_worker_ready:
        return 0
    now = utc_now()
    result = await db.execute(
        select(AiLeadWorkerState)
        .where(
            AiLeadWorkerState.next_nudge_at.is_not(None),
            AiLeadWorkerState.next_nudge_at <= now,
            AiLeadWorkerState.worked_at.is_(None),
            AiLeadWorkerState.stopped_reason.is_(None),
        )
        .limit(50)
    )
    sent = 0
    for state in result.scalars().all():
        try:
            if await _send_nudge(db, state, now):
                sent += 1
        except Exception:
            logger.exception("AI lead nudge failed for lead %s", state.lead_id)
    return sent


async def _send_nudge(db: AsyncSession, state: AiLeadWorkerState, now: datetime) -> bool:
    lead = await _load_lead(db, state.lead_id)
    if lead is None or lead.customer is None:
        state.next_nudge_at = None
        return False
    actor_id = await ensure_ai_bdc_user_id(db)
    if actor_id is not None:
        lead.bdc_assigned_to_id = actor_id
    if _blocked(lead, lead.customer, state.channel):
        state.stopped_reason = "opted_out" if _opted_out(lead.customer, state.channel) else "closed"
        state.next_nudge_at = None
        return False

    tz_name = await _timezone_name(db, lead.dealership_id)
    local_hour = now.astimezone(_zone(tz_name)).hour
    if in_quiet_hours(local_hour, settings.ai_outbound_quiet_hours_start, settings.ai_outbound_quiet_hours_end):
        state.next_nudge_at = shift_out_of_quiet(
            now,
            tz_name,
            settings.ai_outbound_quiet_hours_start,
            settings.ai_outbound_quiet_hours_end,
        )
        return False
    if await _rep_is_in_thread(state.channel, lead.id):
        state.next_nudge_at = now + timedelta(minutes=15)
        return False
    if await _human_recently_texted(db, lead.id, state.channel, actor_id):
        state.next_nudge_at = now + timedelta(hours=3)
        return False

    outside_window = state.channel == "whatsapp" and not await _whatsapp_window_open(db, lead.id)
    if outside_window or state.nudge_count >= 2:
        return await _send_window_template(db, lead, state, actor_id)

    question = state.last_question or quiet_follow_up(
        lead.language, lead.interested_in, lead.interested_brand
    )
    text = question if not _bare_question(question) else nudge_text(
        lead.language, question, morning=state.nudge_count >= 1
    )
    if not await _send(db, lead, state, state.channel, text, template=False, actor_id=actor_id):
        state.next_nudge_at = now + timedelta(minutes=30)
        return False
    state.nudge_count += 1
    state.last_outbound_at = now
    if state.nudge_count == 1:
        state.next_nudge_at = schedule_morning_nudge(now, tz_name)
    elif state.channel == "whatsapp":
        last_inbound = await _latest_inbound(db, lead.id, "whatsapp")
        inbound_at = (last_inbound or {}).get("at") or now
        state.next_nudge_at = inbound_at + timedelta(hours=24)
    else:
        state.nudge_count = 2
        state.next_nudge_at = None
        state.stopped_reason = "exhausted"
    return True


async def _send_window_template(
    db: AsyncSession,
    lead: Lead,
    state: AiLeadWorkerState,
    actor_id: Optional[UUID] = None,
) -> bool:
    sid = (settings.ai_lead_worker_whatsapp_template_sid or "").strip()
    if state.channel != "whatsapp" or not sid:
        state.next_nudge_at = None
        state.stopped_reason = "exhausted" if state.channel != "whatsapp" else "window_closed"
        return False
    first = (lead.customer.first_name or "").strip() or "there"
    sent = await _send(
        db,
        lead,
        state,
        "whatsapp",
        "",
        template=True,
        content_sid=sid,
        content_variables={"1": first},
        actor_id=actor_id,
    )
    state.next_nudge_at = None
    state.stopped_reason = None if sent else "window_closed"
    if sent:
        state.nudge_count += 1
        state.last_outbound_at = utc_now()
        state.stopped_reason = "exhausted"
    return sent


def _missing_for(lead: Lead, customer: Customer, state: AiLeadWorkerState) -> list[str]:
    return missing_checklist(
        postal_code=customer.postal_code,
        interested_in=lead.interested_in,
        interested_brand=lead.interested_brand,
        down_payment=lead.down_payment,
        credit_score=customer.credit_score,
        credit_note=state.credit_note,
    )


def _opted_out(customer: Customer, channel: str) -> bool:
    if channel == "whatsapp":
        return bool(customer.whatsapp_opted_out)
    return bool(customer.sms_opted_out)


def _blocked(lead: Lead, customer: Customer, channel: str) -> bool:
    if _opted_out(customer, channel):
        return True
    return (lead.outcome or "") in {"lost", "converted"}


def _apply_updates(
    lead: Lead,
    customer: Customer,
    state: AiLeadWorkerState,
    updates: list[dict[str, Any]],
) -> list[str]:
    labels: list[str] = []
    for item in updates:
        field = item["field"]
        value = item["value"]
        replace = item["replace"]
        if field == "postal_code" and should_write(customer.postal_code, value, replace):
            customer.postal_code = value
            labels.append(f"ZIP {value}")
        elif field == "interested_in" and should_write(lead.interested_in, value, replace):
            lead.interested_in = value
            labels.append(f"vehicle {value}")
        elif field == "interested_brand" and should_write(lead.interested_brand, value, replace):
            lead.interested_brand = value
            labels.append(f"brand {value}")
        elif field == "down_payment" and should_write(lead.down_payment, value, replace):
            lead.down_payment = value
            labels.append(f"down payment {value}")
        elif field == "credit_score" and should_write(customer.credit_score, value, replace):
            customer.credit_score = value
            labels.append(f"credit {value}")
        elif field == "credit_note" and should_write(state.credit_note, value, replace):
            state.credit_note = value
            labels.append(f"credit note {value}")
        elif field == "budget_range" and should_write(lead.budget_range, value, replace):
            lead.budget_range = value
            labels.append(f"budget {value}")
        elif field == "has_license" and (customer.has_license is None or replace):
            customer.has_license = value
            labels.append("license " + ("yes" if value else "no"))
        elif field == "memory":
            meta = dict(lead.meta_data or {})
            if meta.get("ai_memory") != value:
                meta["ai_memory"] = value
                lead.meta_data = meta
                labels.append(f"memory: {value[:180]}")
    return labels


async def _lot_for_lead(db: AsyncSession, lead: Lead, customer: Customer, transcript: str) -> dict[str, Any]:
    from app.services.partner_inventory import empty_lot, lot_for_chat

    try:
        return await lot_for_chat(
            db,
            customer_zip=customer.postal_code,
            brand=lead.interested_brand,
            interested_in=lead.interested_in,
            transcript=transcript,
            budget_range=lead.budget_range,
        )
    except Exception:
        logger.exception("Inventory lookup failed for lead %s", lead.id)
        return empty_lot()


def _lot_for_model(lot: dict[str, Any]) -> dict[str, Any]:
    shown = {
        "ask_zip": bool(lot.get("ask_zip")),
        "matches": lot.get("matches") or [],
        "sold": lot.get("sold") or [],
        "checked": lot.get("checked"),
        "note": lot.get("note"),
        "ask_area": bool(lot.get("ask_area")),
        "place": lot.get("place"),
        "nothing_cheaper": bool(lot.get("nothing_cheaper")),
        "nearest_store": None,
        "other_stores": [],
    }
    if lot.get("show_stores"):
        shown["nearest_store"] = lot.get("nearest_store")
        shown["other_stores"] = lot.get("other_stores") or []
    return shown


async def _lead_file(
    db: AsyncSession,
    lead: Lead,
    customer: Customer,
    state: AiLeadWorkerState,
    tz_name: str,
) -> dict[str, Any]:
    """Everything a salesperson would read on the lead before answering."""
    from app.models.activity import Activity
    from app.models.appointment import Appointment
    from app.models.partner_store import PartnerStore

    history_rows = (
        await db.execute(
            select(Activity)
            .where(
                Activity.lead_id == lead.id,
                Activity.type.notin_([
                    ActivityType.SMS_SENT,
                    ActivityType.SMS_RECEIVED,
                    ActivityType.WHATSAPP_SENT,
                    ActivityType.WHATSAPP_RECEIVED,
                ]),
            )
            .order_by(Activity.created_at.desc())
            .limit(20)
        )
    ).scalars().all()
    visits = (
        await db.execute(
            select(Appointment)
            .where(Appointment.lead_id == lead.id)
            .order_by(Appointment.scheduled_at.desc())
            .limit(5)
        )
    ).scalars().all()
    partner = None
    if lead.partner_store_id:
        partner = await db.get(PartnerStore, lead.partner_store_id)
    now_local = utc_now().astimezone(_zone(tz_name))
    return {
        "name": customer.full_name,
        "city": customer.city,
        "state": customer.state,
        "postal_code": customer.postal_code,
        "company": customer.company,
        "job_title": customer.job_title,
        "preferred_contact": customer.preferred_contact_method,
        "preferred_time": customer.preferred_contact_time,
        "source": getattr(lead.source, "value", lead.source),
        "campaign": lead.source_campaign_raw,
        "stage": lead.stage.display_name if lead.stage else None,
        "outcome": lead.outcome,
        "interested_in": lead.interested_in,
        "interested_brand": lead.interested_brand,
        "budget_range": lead.budget_range,
        "down_payment": str(lead.down_payment) if lead.down_payment is not None else None,
        "credit_score": customer.credit_score,
        "credit_note": state.credit_note,
        "has_license": customer.has_license,
        "license_on_file": bool(lead.has_dl_stip),
        "ssn_on_file": bool(lead.has_ssn_stip),
        "is_business": lead.is_business,
        "notes": ((lead.notes or "").strip()[:1500] or None),
        "memory": (lead.meta_data or {}).get("ai_memory"),
        "partner_store": partner.name if partner else None,
        "created_at": lead.created_at.isoformat(timespec="minutes") if lead.created_at else None,
        "last_contacted_at": lead.last_contacted_at.isoformat(timespec="minutes") if lead.last_contacted_at else None,
        "appointments": [
            {
                "when": row.scheduled_at.isoformat(timespec="minutes"),
                "type": getattr(row.appointment_type, "value", row.appointment_type),
                "status": getattr(row.status, "value", row.status),
                "title": row.title,
                "location": row.location,
            }
            for row in visits
        ],
        "history": [
            {
                "at": row.created_at.isoformat(timespec="minutes"),
                "what": getattr(row.type, "value", row.type),
                "note": " ".join((row.description or "").split())[:240],
            }
            for row in reversed(history_rows)
        ],
        "language": reply_language(lead.language),
        "now_local": now_local.isoformat(timespec="minutes"),
        "timezone": tz_name,
    }


def agreed_visit(transcript: str, lot: dict[str, Any]) -> bool:
    """A visit is real only when they named a time and a store we actually have."""
    from app.services.partner_inventory import customer_turn, latest_customer_line

    if not lot.get("nearest_store_id"):
        return False
    turn = customer_turn(transcript)
    if turn["location"] or turn["pictures"] or turn["hello"] or turn["identity"] or turn["why_brand"]:
        return False
    latest = latest_customer_line(transcript)
    return bool(re.search(
        r"\b(\d{1,2}(?::\d{2})?\s*(?:am|pm)|today|tomorrow|tonight|"
        r"monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b",
        latest,
        re.IGNORECASE,
    ))


_LINK = re.compile(r"https?://\S+")


def keep_known_links(reply: Optional[str], lot: dict[str, Any]) -> Optional[str]:
    """Drop any link the lot does not already have. A made-up map is not a direction."""
    if not reply:
        return None
    allowed: set[str] = set()
    for car in (lot.get("matches") or []) + (lot.get("sold") or []):
        for key in ("photo", "listing_url", "video"):
            if car.get(key):
                allowed.add(str(car[key]))
    store = lot.get("nearest_store") or {}
    if store.get("map"):
        allowed.add(str(store["map"]))

    def swap(match: re.Match[str]) -> str:
        url = match.group(0).rstrip(".,)")
        return url if url in allowed else ""

    text = " ".join(_LINK.sub(swap, reply).split())
    return text or None


async def _analyze(
    lead: Lead,
    transcript: str,
    image_urls: list[str],
    lot: Optional[dict[str, Any]],
    lead_file: dict[str, Any],
) -> dict[str, Any]:
    from app.services.partner_inventory import conversation_brief

    language = lead_file.get("language") or reply_language(lead.language)
    brief = conversation_brief(transcript)
    prompt = (
        "You are a professional BDC texter for Carvamonos. You have been on this thread the whole time. "
        "Read context.how_to_answer first. Their latest message answers the previous question. "
        "The first line of your reply acknowledges that answer. Then one next step. "
        "Do not restart the conversation. Do not ask for anything already in context.already_said. "
        "If they change the car, follow the new one and drop the old one. "
        "A hello is only a hello. If they ask who you are, you are Carvamonos. "
        "Never say you work for a partner store. The store is only where a car sits. "
        "interested_in on the form is background until they talk about a vehicle. "
        "Cars, prices, and photos come only from lot. If they have not asked for a car, do not pitch one. "
        "If they say the price is high, offer a lower car from lot.matches. "
        "If lot.nothing_cheaper is true, that car is the lowest today. "
        "If they want pictures, say you are sending them. Do not paste links. "
        "Never invent a map, a price, a photo, or a car. "
        "Write memory as your updated read: what they want now, what they rejected, and the next step. "
        "Keep the reply under 480 characters, like a real text. "
        "Save facts they actually stated. "
        "Return JSON with reply, follow_up, handoff, done, visit_at, media_note, updates. "
        "updates is an array of {field, value, replace}. Allowed fields: postal_code, interested_in, "
        "interested_brand, down_payment, credit_score, credit_note, has_license, budget_range, memory. "
        "credit_score is an integer from 300 to 850 only when they gave a number. "
        "Words like bad, fair, or good go in credit_note. Never invent a score. "
        "postal_code is a 5-digit US ZIP. down_payment is a dollar amount. "
        "replace is true only when they correct a saved value. "
        "handoff is true when they ask for a person, sound upset, or want a credit approval. "
        "A vehicle price from lot is not a handoff. "
        "done is true when they are not interested or the visit is confirmed. "
        "visit_at is an ISO datetime only when they agreed to a day. "
        "Saturday morning means the coming Saturday at 10:00 in the given timezone. "
        "follow_up is one short text to send only if they go quiet. It continues this conversation. "
        "media_note is one sentence describing a new photo, voice note, or video, or null. "
        "A video note means you did not watch the whole video. "
        "lot is the only inventory and the only stores you may mention. Do not invent a car, price, or photo. "
        "Answer only the last question. If they ask where something is, give the address and the map and stop. "
        "If lot.ask_area is true, ask which area they are in and do not name a car or a store. "
        "Stay with context.cars_in_play unless they name a different car. "
        "If lot.ask_zip is true, ask for the ZIP and do not name a store. "
        "If lot.nearest_store is set and they asked where to go, Carvamonos can meet them at that store. "
        "If lot.sold is not empty, say that car just sold and offer lot.matches. "
        "When a car is the right next step, offer at most two, with the price and store from the row. "
        "If over_budget is true, say the price. Photos are sent as pictures, so do not paste the photo link. "
        "If they asked for a vehicle and lot.matches is empty, say it is not in today's inventory. "
        "memory is your updated read of the whole thread: what they just answered, what is already known, and the next step. "
        f"Write reply, follow_up, and memory in {'Spanish' if language == 'es' else 'English'}. "
        "Do not say you are an AI and do not promise financing."
    )
    user_text = json.dumps(
        {"context": brief, "lead": lead_file, "lot": _lot_for_model(lot or {}), "thread": transcript},
        default=str,
    )
    try:
        content = await _complete(prompt, user_text, image_urls)
    except Exception:
        if image_urls:
            try:
                content = await _complete(prompt, user_text, [])
            except Exception:
                logger.exception("Azure OpenAI lead analysis failed for lead %s", lead.id)
                return parse_model_payload("")
        else:
            logger.exception("Azure OpenAI lead analysis failed for lead %s", lead.id)
            return parse_model_payload("")
    return parse_model_payload(content)


def _chat_client():
    """Foundry's /openai/v1 URL uses the normal OpenAI client. Older resources use Azure's client."""
    from openai import AsyncAzureOpenAI, AsyncOpenAI

    endpoint = (settings.azure_openai_endpoint or "").strip().rstrip("/")
    if endpoint.endswith("/openai/v1") or ".services.ai.azure.com" in endpoint:
        if not endpoint.endswith("/openai/v1"):
            endpoint = f"{endpoint}/openai/v1"
        return AsyncOpenAI(
            api_key=settings.azure_openai_api_key,
            base_url=endpoint,
            timeout=12.0,
        )
    return AsyncAzureOpenAI(
        api_key=settings.azure_openai_api_key,
        azure_endpoint=endpoint,
        api_version=settings.azure_openai_api_version,
        timeout=12.0,
    )


async def _complete(prompt: str, user_text: str, image_urls: list[str]) -> str:
    client = _chat_client()
    content: Any = user_text
    if image_urls:
        content = [{"type": "text", "text": user_text}]
        for url in image_urls[:2]:
            content.append({"type": "image_url", "image_url": {"url": url}})
    completion = await client.chat.completions.create(
        model=settings.azure_openai_deployment,
        temperature=0.4,
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": prompt},
            {"role": "user", "content": content},
        ],
    )
    return completion.choices[0].message.content or ""


async def _send_car_photos(
    db: AsyncSession,
    lead: Lead,
    state: AiLeadWorkerState,
    channel: str,
    transcript: str,
    lot: dict[str, Any],
    actor_id: Optional[UUID],
) -> None:
    """Send the saved photo for each car they asked to see, on text and on WhatsApp."""
    if not lot.get("send_photos"):
        return
    limit = 4 if lot.get("wants_options") else 2
    for car in (lot.get("matches") or [])[:limit]:
        photo = car.get("photo")
        if not isinstance(photo, str) or not photo.startswith("https://"):
            continue
        name = " ".join(
            str(car.get(key)) for key in ("year", "make", "model", "trim") if car.get(key)
        )
        price = car.get("price")
        caption = name or "This one"
        if isinstance(price, (int, float)):
            caption = f"{caption} — ${price:,.0f}"
        if car.get("store"):
            caption = f"{caption} at {car['store']}"
        await _send(
            db, lead, state, channel, caption[:180],
            template=False, actor_id=actor_id, media_url=photo,
        )


async def _send(
    db: AsyncSession,
    lead: Lead,
    state: AiLeadWorkerState,
    channel: str,
    body: str,
    *,
    template: bool,
    content_sid: str = "",
    content_variables: Optional[dict[str, str]] = None,
    actor_id: Optional[UUID] = None,
    media_url: Optional[str] = None,
) -> bool:
    to_number = state.reply_to or (lead.customer.whatsapp if channel == "whatsapp" else None) or lead.customer.phone
    if not to_number:
        return False
    if channel == "whatsapp":
        from app.services.whatsapp_conversation_service import get_whatsapp_conversation_service

        service = get_whatsapp_conversation_service(db)
        if template:
            ok, log, error = await service.send_whatsapp_template(
                to_number,
                content_sid,
                content_variables or {},
                user_id=actor_id,
                lead_id=lead.id,
                dealership_id=lead.dealership_id,
                log_activity=True,
            )
        else:
            within, _ = await service.get_session_window_state(lead.id)
            if not within:
                return False
            ok, log, error = await service.send_whatsapp(
                to_number,
                body,
                user_id=actor_id,
                lead_id=lead.id,
                dealership_id=lead.dealership_id,
                log_activity=True,
                media_url=media_url,
            )
    else:
        from app.services.sms_consent_service import CATEGORY_CONVERSATION
        from app.services.sms_conversation_service import get_sms_conversation_service

        service = get_sms_conversation_service(db)
        ok, log, error = await service.send_sms(
            to_number=to_number,
            body=body,
            user_id=actor_id,
            lead_id=lead.id,
            dealership_id=lead.dealership_id,
            category=CATEGORY_CONVERSATION,
            media_urls=[media_url] if media_url else None,
        )
    if log is not None and ok:
        meta = dict(log.meta_data or {})
        meta["source"] = "ai_lead_worker"
        log.meta_data = meta
    if not ok:
        logger.info("AI lead worker did not send to lead %s: %s", lead.id, error)
    return bool(ok)


async def _load_lead(db: AsyncSession, lead_id: UUID) -> Optional[Lead]:
    result = await db.execute(select(Lead).where(Lead.id == lead_id))
    return result.scalar_one_or_none()


async def _lock_state(
    db: AsyncSession,
    lead_id: UUID,
    channel: str,
    reply_to: Optional[str],
) -> AiLeadWorkerState:
    result = await db.execute(
        select(AiLeadWorkerState).where(AiLeadWorkerState.lead_id == lead_id).with_for_update()
    )
    state = result.scalar_one_or_none()
    if state is None:
        state = AiLeadWorkerState(lead_id=lead_id, channel=channel, reply_to=reply_to)
        db.add(state)
        await db.flush()
    return state


async def _latest_inbound(db: AsyncSession, lead_id: UUID, channel: str) -> Optional[dict[str, Any]]:
    if channel == "whatsapp":
        result = await db.execute(
            select(WhatsAppLog)
            .where(
                WhatsAppLog.lead_id == lead_id,
                WhatsAppLog.direction == WhatsAppDirection.INBOUND,
            )
            .order_by(WhatsAppLog.created_at.desc())
            .limit(1)
        )
        row = result.scalar_one_or_none()
        if row is None:
            return None
        return {"sid": row.twilio_message_sid, "from_number": row.from_number, "at": row.created_at}
    result = await db.execute(
        select(SMSLog)
        .where(SMSLog.lead_id == lead_id, SMSLog.direction == MessageDirection.INBOUND)
        .order_by(SMSLog.created_at.desc())
        .limit(1)
    )
    row = result.scalar_one_or_none()
    if row is None:
        return None
    return {"sid": row.twilio_message_sid, "from_number": row.from_number, "at": row.created_at}


async def _prepare_thread(
    db: AsyncSession,
    lead_id: UUID,
    channel: str,
    message_sid: str,
) -> tuple[str, list[str]]:
    """Read the thread once. Open only the new photo, voice note, or video."""
    rows = await _recent_logs(db, lead_id, channel)
    image_urls: list[str] = []
    lines: list[str] = []
    for row in rows:
        who = "Customer" if _is_inbound(row, channel) else "Dealership"
        parts: list[str] = []
        body = (row.body or "").strip()
        if body:
            parts.append(body)
        saved = ((row.meta_data or {}).get("ai_media_note") or "").strip()
        fresh = row.twilio_message_sid == message_sid and _is_inbound(row, channel)
        if saved and not fresh:
            parts.append(saved)
        else:
            note = await _read_new_media(row, channel, fresh, image_urls)
            if note:
                parts.append(note)
                if fresh:
                    meta = dict(row.meta_data or {})
                    meta["ai_media_note"] = note[:500]
                    row.meta_data = meta
        if parts:
            lines.append(f"{who}: " + " ".join(parts))
    return "\n".join(lines)[-12000:], image_urls


async def _read_new_media(row: Any, channel: str, fresh: bool, image_urls: list[str]) -> str:
    urls, types = _row_media(row, channel)
    if not urls:
        return ""
    bits: list[str] = []
    for index, url in enumerate(urls[:3]):
        kind = media_kind(types[index] if index < len(types) else "", url)
        if not fresh:
            bits.append({"image": "[photo]", "audio": "[voice note]", "video": "[video]"}.get(kind, "[file]"))
            continue
        if kind == "image" and str(url).startswith("https://") and len(image_urls) < 2:
            image_urls.append(str(url))
            bits.append("[photo attached]")
        elif kind == "audio":
            heard = await _transcribe_audio(str(url))
            bits.append(heard or "[voice note]")
        elif kind == "video":
            bits.append("[video — not watched through]")
        else:
            bits.append("[file]")
    return " ".join(bits)


async def _transcribe_audio(url: str) -> Optional[str]:
    if not settings.deepgram_api_key or not url.startswith("https://"):
        return None
    import httpx

    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.post(
                "https://api.deepgram.com/v1/listen",
                params={"model": "nova-2", "smart_format": "true"},
                headers={"Authorization": f"Token {settings.deepgram_api_key}"},
                json={"url": url},
            )
            response.raise_for_status()
            data = response.json()
        transcript = (
            data.get("results", {})
            .get("channels", [{}])[0]
            .get("alternatives", [{}])[0]
            .get("transcript", "")
        )
        text = " ".join(str(transcript).split())
        return text[:400] or None
    except Exception:
        logger.info("Voice note transcription skipped")
        return None


def _row_media(row: Any, channel: str) -> tuple[list[str], list[str]]:
    urls = [str(url) for url in (row.media_urls or []) if url]
    if channel == "whatsapp":
        types = [str(item) for item in (row.media_content_types or [])]
    else:
        types = [str(item) for item in ((row.meta_data or {}).get("media_content_types") or [])]
    return urls, types


def _is_inbound(row: Any, channel: str) -> bool:
    if channel == "whatsapp":
        return row.direction == WhatsAppDirection.INBOUND
    return row.direction == MessageDirection.INBOUND


async def _save_media_note(db: AsyncSession, channel: str, message_sid: str, note: str) -> None:
    model = WhatsAppLog if channel == "whatsapp" else SMSLog
    result = await db.execute(select(model).where(model.twilio_message_sid == message_sid))
    row = result.scalar_one_or_none()
    if row is None:
        return
    meta = dict(row.meta_data or {})
    prior = (meta.get("ai_media_note") or "").strip()
    meta["ai_media_note"] = (f"{prior} {note}".strip() if prior else note)[:500]
    row.meta_data = meta


async def _apply_stage(
    db: AsyncSession,
    lead: Lead,
    target_name: Optional[str],
    actor_id: Optional[UUID] = None,
) -> None:
    if not target_name:
        return
    if lead.stage and (lead.stage.is_terminal or lead.stage.name == target_name):
        return
    from app.services.lead_milestones import mark_interested_if_reached
    from app.services.lead_stage_service import LeadStageService

    stage = await LeadStageService.get_stage_by_name(db, target_name, lead.dealership_id)
    if stage is None or stage.id == lead.stage_id:
        return
    old_name = lead.stage.display_name if lead.stage else "New"
    lead.stage_id = stage.id
    lead.stage = stage
    now = utc_now()
    if lead.first_contacted_at is None and target_name in {"contacted", "interested"}:
        lead.first_contacted_at = now
    lead.last_contacted_at = now
    if stage.is_terminal:
        lead.is_active = False
        lead.closed_at = now
        lead.outcome = stage.name
    mark_interested_if_reached(lead, stage.name)
    await ActivityService.log_activity(
        db,
        activity_type=ActivityType.STATUS_CHANGED,
        description=f"Status changed from {old_name} to {stage.display_name} by {AI_BDC_NAME}",
        user_id=actor_id,
        lead_id=lead.id,
        dealership_id=lead.dealership_id,
        meta_data={
            "source": "ai_lead_worker",
            "old_status": old_name,
            "new_status": stage.display_name,
        },
        update_lead_activity=False,
    )


async def _book_visit(
    db: AsyncSession,
    lead: Lead,
    when: datetime,
    actor_id: Optional[UUID],
    lot: Optional[dict[str, Any]] = None,
) -> Optional[str]:
    from app.models.appointment import Appointment, AppointmentStatus, AppointmentType

    store = (lot or {}).get("nearest_store") or {}
    store_id = (lot or {}).get("nearest_store_id")
    location = ", ".join(
        part for part in (store.get("address"), store.get("city"), store.get("state")) if part
    )
    name = (store.get("name") or "").strip() or None
    db.add(
        Appointment(
            lead_id=lead.id,
            dealership_id=lead.dealership_id,
            scheduled_by=actor_id,
            assigned_to=actor_id,
            partner_store_id=UUID(str(store_id)) if store_id else None,
            title="Showroom visit" if not name else f"Showroom visit at {name}",
            description="Booked from the customer chat.",
            appointment_type=AppointmentType.IN_PERSON,
            status=AppointmentStatus.SCHEDULED,
            scheduled_at=when,
            duration_minutes=30,
            location=location[:500] if location else None,
            reminder_sent=True,
        )
    )
    await ActivityService.log_activity(
        db,
        activity_type=ActivityType.APPOINTMENT_SCHEDULED,
        description=f"{AI_BDC_NAME} booked a showroom visit for {when.isoformat()}",
        user_id=actor_id,
        lead_id=lead.id,
        dealership_id=lead.dealership_id,
        meta_data={"source": "ai_lead_worker", "partner_store_id": str(store_id) if store_id else None},
        update_lead_activity=False,
    )
    return name


async def _recent_logs(db: AsyncSession, lead_id: UUID, channel: str) -> list[Any]:
    model = WhatsAppLog if channel == "whatsapp" else SMSLog
    result = await db.execute(
        select(model).where(model.lead_id == lead_id).order_by(model.created_at.desc()).limit(40)
    )
    rows = list(result.scalars().all())
    rows.reverse()
    return rows


async def _timezone_name(db: AsyncSession, dealership_id: Optional[UUID]) -> str:
    if dealership_id is None:
        return "America/New_York"
    result = await db.execute(select(Dealership.timezone).where(Dealership.id == dealership_id))
    return result.scalar_one_or_none() or "America/New_York"


async def _whatsapp_window_open(db: AsyncSession, lead_id: UUID) -> bool:
    from app.services.whatsapp_conversation_service import get_whatsapp_conversation_service

    within, _ = await get_whatsapp_conversation_service(db).get_session_window_state(lead_id)
    return bool(within)


async def _rep_is_in_thread(channel: str, lead_id: UUID) -> bool:
    from app.core.websocket_manager import ws_manager

    lead_key = str(lead_id)
    if channel == "whatsapp":
        return bool(ws_manager.anyone_viewing_whatsapp_lead(lead_key))
    return bool(ws_manager.anyone_viewing_sms_lead(lead_key))


async def _human_recently_texted(
    db: AsyncSession,
    lead_id: UUID,
    channel: str,
    actor_id: Optional[UUID],
) -> bool:
    """A salesperson already has this thread. The bot does not talk over them."""
    if actor_id is None:
        return False
    model = WhatsAppLog if channel == "whatsapp" else SMSLog
    direction = WhatsAppDirection.OUTBOUND if channel == "whatsapp" else MessageDirection.OUTBOUND
    cutoff = utc_now() - timedelta(hours=3)
    result = await db.execute(
        select(model.id).where(
            model.lead_id == lead_id,
            model.direction == direction,
            model.user_id.is_not(None),
            model.user_id != actor_id,
            model.created_at >= cutoff,
        ).limit(1)
    )
    return result.scalar_one_or_none() is not None
