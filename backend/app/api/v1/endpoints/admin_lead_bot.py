"""Super admin switch for the salesperson that answers lead texts."""
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_super_admin
from app.core.config import settings
from app.core.timezone import utc_now
from app.db.database import get_db
from app.models.system_setting import SystemSetting
from app.models.user import User
from app.services.ai_lead_worker import LEAD_BOT_SETTING, lead_bot_switch
from app.services.sms_new_lead_service import (
    SMS_OPT_IN_SETTING,
    WHATSAPP_OPT_IN_SETTING,
    stored_switch_on,
)

router = APIRouter()


class LeadBotStatus(BaseModel):
    active: bool
    configured: bool


class LeadBotUpdate(BaseModel):
    active: bool


@router.get("/lead-bot", response_model=LeadBotStatus)
async def get_lead_bot(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin),
) -> LeadBotStatus:
    del current_user
    row = (
        await db.execute(select(SystemSetting).where(SystemSetting.key == LEAD_BOT_SETTING))
    ).scalar_one_or_none()
    stored: Optional[bool] = None if row is None else row.bool_value
    configured = settings.ai_lead_worker_ready
    return LeadBotStatus(active=lead_bot_switch(stored, configured), configured=configured)


@router.patch("/lead-bot", response_model=LeadBotStatus)
async def set_lead_bot(
    body: LeadBotUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin),
) -> LeadBotStatus:
    row = (
        await db.execute(select(SystemSetting).where(SystemSetting.key == LEAD_BOT_SETTING))
    ).scalar_one_or_none()
    if row is None:
        row = SystemSetting(
            key=LEAD_BOT_SETTING,
            bool_value=body.active,
            updated_at=utc_now(),
            updated_by=current_user.id,
        )
        db.add(row)
    else:
        row.bool_value = body.active
        row.updated_at = utc_now()
        row.updated_by = current_user.id
    await db.commit()
    configured = settings.ai_lead_worker_ready
    return LeadBotStatus(active=lead_bot_switch(body.active, configured), configured=configured)


class OptInStatus(BaseModel):
    sms: bool
    whatsapp: bool


class OptInUpdate(BaseModel):
    sms: Optional[bool] = None
    whatsapp: Optional[bool] = None


async def _switch_value(db: AsyncSession, key: str) -> bool:
    row = (
        await db.execute(select(SystemSetting).where(SystemSetting.key == key))
    ).scalar_one_or_none()
    return stored_switch_on(None if row is None else row.bool_value)


async def _save_switch(db: AsyncSession, key: str, active: bool, user_id) -> None:
    row = (
        await db.execute(select(SystemSetting).where(SystemSetting.key == key))
    ).scalar_one_or_none()
    if row is None:
        db.add(SystemSetting(key=key, bool_value=active, updated_at=utc_now(), updated_by=user_id))
        return
    row.bool_value = active
    row.updated_at = utc_now()
    row.updated_by = user_id


@router.get("/opt-in", response_model=OptInStatus)
async def get_opt_in(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin),
) -> OptInStatus:
    del current_user
    return OptInStatus(
        sms=await _switch_value(db, SMS_OPT_IN_SETTING),
        whatsapp=await _switch_value(db, WHATSAPP_OPT_IN_SETTING),
    )


@router.patch("/opt-in", response_model=OptInStatus)
async def set_opt_in(
    body: OptInUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin),
) -> OptInStatus:
    if body.sms is not None:
        await _save_switch(db, SMS_OPT_IN_SETTING, body.sms, current_user.id)
    if body.whatsapp is not None:
        await _save_switch(db, WHATSAPP_OPT_IN_SETTING, body.whatsapp, current_user.id)
    await db.commit()
    return OptInStatus(
        sms=await _switch_value(db, SMS_OPT_IN_SETTING),
        whatsapp=await _switch_value(db, WHATSAPP_OPT_IN_SETTING),
    )
