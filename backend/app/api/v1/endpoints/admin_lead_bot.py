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
