"""
First text to a new form lead, plus the one-time promotional opt-in confirmation
required by the A2P campaign.
"""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import Optional
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.timezone import utc_now
from app.models.campaign_mapping import CampaignMapping
from app.models.customer import Customer
from app.models.lead import Lead
from app.models.sms_log import MessageDirection, SMSLog
from app.models.system_setting import SystemSetting
from app.services import sms_consent_service as sms_consent
from app.services.dealership_twilio_config_service import get_effective_twilio_config
from app.services.sms_conversation_service import SMSConversationService

logger = logging.getLogger(__name__)

MAX_LEAD_AGE = timedelta(hours=24)
REPEAT_GUARD = timedelta(days=7)
SENT_FLAG = "sms_auto_first_sent_at"
WHATSAPP_OPT_IN_FLAG = "whatsapp_opt_in_sent_at"
SMS_OPT_IN_SETTING = "auto_opt_in_sms"
WHATSAPP_OPT_IN_SETTING = "auto_opt_in_whatsapp"


def stored_switch_on(stored: Optional[bool]) -> bool:
    """A missing super-admin switch stays on."""
    return True if stored is None else bool(stored)


async def opt_in_channel_enabled(db: AsyncSession, key: str) -> bool:
    row = (
        await db.execute(select(SystemSetting).where(SystemSetting.key == key))
    ).scalar_one_or_none()
    return stored_switch_on(None if row is None else row.bool_value)


def opt_in_template(language: Optional[str]) -> tuple[str, str]:
    """Approved WhatsApp opt-in for the lead language. English or Spanish, no variables."""
    from app.core.config import settings

    if sms_consent.normalize_language(language) == "en":
        return settings.whatsapp_opt_in_english_sid, "whatsapp_opt_in_english"
    return settings.whatsapp_opt_in_spanish_sid, "whatsapp_opt_in_spanish"


async def _recent_auto_first(db: AsyncSession, customer_id: UUID) -> bool:
    since = utc_now() - REPEAT_GUARD
    found = await db.execute(
        select(SMSLog.id)
        .where(
            SMSLog.customer_id == customer_id,
            SMSLog.direction == MessageDirection.OUTBOUND,
            SMSLog.category == sms_consent.CATEGORY_AUTO_FIRST,
            SMSLog.created_at >= since,
        )
        .limit(1)
    )
    return found.scalar_one_or_none() is not None


async def send_new_lead_texts(db: AsyncSession, lead_id: UUID) -> None:
    try:
        await _send_new_lead_texts(db, lead_id)
    except Exception:
        await db.rollback()
        raise


async def _lead_language(db: AsyncSession, lead: Lead) -> str:
    lead_language = lead.language
    if not lead_language and lead.campaign_mapping_id:
        mapping = await db.get(CampaignMapping, lead.campaign_mapping_id)
        if mapping and mapping.language:
            lead_language = mapping.language
    return sms_consent.normalize_language(lead_language)


async def _send_new_lead_texts(db: AsyncSession, lead_id: UUID) -> None:
    """First text and WhatsApp opt-in. The super-admin lead-bot switch does not apply."""
    lead = await db.get(Lead, lead_id)
    if lead is None or not lead.customer_id:
        return
    if lead.created_at and utc_now() - lead.created_at > MAX_LEAD_AGE:
        return
    customer = await db.get(Customer, lead.customer_id)
    if customer is None:
        return
    language = await _lead_language(db, lead)
    await _send_auto_sms(db, lead, customer, language)
    await db.refresh(lead)
    await _send_whatsapp_opt_in(db, lead, customer, language)


async def _send_auto_sms(db: AsyncSession, lead: Lead, customer: Customer, lead_language: str) -> None:
    if not await opt_in_channel_enabled(db, SMS_OPT_IN_SETTING):
        logger.info("New-lead text paused by a super admin for lead %s", lead.id)
        return
    effective = await get_effective_twilio_config(db, lead.dealership_id)
    if not effective.is_sms_ready() or not effective.sms_auto_first_message_enabled:
        logger.info(
            "New-lead text skipped for lead %s: sms ready=%s auto-text=%s",
            lead.id,
            effective.is_sms_ready(),
            effective.sms_auto_first_message_enabled,
        )
        return
    meta = dict(lead.meta_data or {})
    if meta.get(SENT_FLAG):
        return
    if not customer.phone:
        return

    inquiry, promo, source = sms_consent.consent_from_columns(meta.get("sms_consent_columns"))
    sms_consent.record_form_consent(customer, inquiry, promo, source)
    meta[SENT_FLAG] = utc_now().isoformat()
    lead.meta_data = meta
    flag_modified(lead, "meta_data")
    await db.commit()

    if customer.sms_opted_out or await _recent_auto_first(db, customer.id):
        return

    service = SMSConversationService(db)
    vehicle = lead.interested_in or (lead.meta_data or {}).get("vehicle")
    ok, _, error = await service.send_sms(
        to_number=customer.phone,
        body=sms_consent.auto_first_message(customer.first_name, vehicle, language=lead_language),
        user_id=None,
        lead_id=lead.id,
        dealership_id=lead.dealership_id,
        category=sms_consent.CATEGORY_AUTO_FIRST,
    )
    if not ok:
        logger.info("New-lead text not sent for lead %s: %s", lead.id, error)
        await db.commit()
        return

    if customer.sms_promo_consent and not customer.sms_promo_confirmed_at:
        ok, _, error = await service.send_sms(
            to_number=customer.phone,
            body=sms_consent.promo_confirmation_message(language=lead_language),
            user_id=None,
            lead_id=lead.id,
            dealership_id=lead.dealership_id,
            category=sms_consent.CATEGORY_COMPLIANCE,
        )
        if ok:
            customer.sms_promo_confirmed_at = utc_now()
        else:
            logger.info("Promo confirmation not sent for lead %s: %s", lead.id, error)
    await db.commit()


async def _send_whatsapp_opt_in(
    db: AsyncSession,
    lead: Lead,
    customer: Customer,
    language: str,
) -> None:
    """The first WhatsApp is the approved opt-in for that lead's language."""
    if not await opt_in_channel_enabled(db, WHATSAPP_OPT_IN_SETTING):
        logger.info("WhatsApp opt-in paused by a super admin for lead %s", lead.id)
        return
    meta = dict(lead.meta_data or {})
    if meta.get(WHATSAPP_OPT_IN_FLAG) or customer.whatsapp_opted_out:
        return
    phone = (customer.whatsapp or customer.phone or "").strip()
    sid, name = opt_in_template(language)
    if not phone or not sid:
        return
    from app.services.whatsapp_conversation_service import get_whatsapp_conversation_service

    ok, _, error = await get_whatsapp_conversation_service(db).send_whatsapp_template(
        phone,
        sid,
        {},
        user_id=None,
        lead_id=lead.id,
        dealership_id=lead.dealership_id,
        template_name=name,
    )
    if not ok:
        logger.info("WhatsApp opt-in not sent for lead %s: %s", lead.id, error)
        await db.commit()
        return
    meta = dict(lead.meta_data or {})
    meta[WHATSAPP_OPT_IN_FLAG] = utc_now().isoformat()
    lead.meta_data = meta
    flag_modified(lead, "meta_data")
    await db.commit()
