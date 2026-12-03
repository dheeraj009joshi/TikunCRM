"""
System Settings Service
Manages global system-wide toggles (e.g. pausing all notifications across the entire CRM).
"""
import logging
import time
from typing import Any, Dict, Optional
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.system_setting import SystemSetting
from app.models.user import User

logger = logging.getLogger(__name__)

NOTIFICATIONS_PAUSED_KEY = "notifications_paused"

# Lightweight in-memory TTL cache (5s) to avoid hammering DB on every notification check
_CACHE_TTL_SECONDS = 5.0
_paused_cache_value: Optional[bool] = None
_paused_cache_expires_at: float = 0.0


def invalidate_notifications_paused_cache() -> None:
    global _paused_cache_value, _paused_cache_expires_at
    _paused_cache_value = None
    _paused_cache_expires_at = 0.0


async def is_notifications_paused(db: Optional[AsyncSession] = None) -> bool:
    """Return True if global system notifications are currently paused."""
    global _paused_cache_value, _paused_cache_expires_at

    now = time.monotonic()
    if _paused_cache_value is not None and now < _paused_cache_expires_at:
        return _paused_cache_value

    try:
        if db is not None:
            result = await db.execute(
                select(SystemSetting.bool_value).where(
                    SystemSetting.key == NOTIFICATIONS_PAUSED_KEY
                )
            )
            val = bool(result.scalar_one_or_none() or False)
        else:
            from app.db.database import async_session_maker

            async with async_session_maker() as session:
                result = await session.execute(
                    select(SystemSetting.bool_value).where(
                        SystemSetting.key == NOTIFICATIONS_PAUSED_KEY
                    )
                )
                val = bool(result.scalar_one_or_none() or False)

        _paused_cache_value = val
        _paused_cache_expires_at = now + _CACHE_TTL_SECONDS
        return val
    except Exception as exc:
        # Never break callers if table isn't migrated yet in tests
        logger.warning("Failed to read notifications_paused setting: %s", exc)
        return False


async def get_notifications_system_status(db: AsyncSession) -> Dict[str, Any]:
    """Return the full status of the global notifications kill-switch."""
    result = await db.execute(
        select(SystemSetting).where(SystemSetting.key == NOTIFICATIONS_PAUSED_KEY)
    )
    setting = result.scalar_one_or_none()

    updated_by_name: Optional[str] = None
    if setting and setting.updated_by:
        user_res = await db.execute(
            select(User.first_name, User.last_name, User.email).where(
                User.id == setting.updated_by
            )
        )
        row = user_res.one_or_none()
        if row:
            full = f"{row[0] or ''} {row[1] or ''}".strip()
            updated_by_name = full or row[2]

    paused = bool(setting.bool_value) if setting and setting.bool_value is not None else False
    return {
        "notifications_paused": paused,
        "updated_at": setting.updated_at if setting else None,
        "updated_by": str(setting.updated_by) if setting and setting.updated_by else None,
        "updated_by_name": updated_by_name,
    }


async def set_notifications_paused(
    db: AsyncSession,
    paused: bool,
    updated_by: Optional[UUID] = None,
) -> Dict[str, Any]:
    """Enable or disable the global notifications kill-switch."""
    global _paused_cache_value, _paused_cache_expires_at

    result = await db.execute(
        select(SystemSetting).where(SystemSetting.key == NOTIFICATIONS_PAUSED_KEY)
    )
    setting = result.scalar_one_or_none()
    now_dt = utc_now()
    if setting is None:
        setting = SystemSetting(
            key=NOTIFICATIONS_PAUSED_KEY,
            bool_value=paused,
            updated_at=now_dt,
            updated_by=updated_by,
        )
        db.add(setting)
    else:
        setting.bool_value = paused
        setting.updated_at = now_dt
        setting.updated_by = updated_by

    await db.commit()
    _paused_cache_value = paused
    _paused_cache_expires_at = time.monotonic() + _CACHE_TTL_SECONDS

    logger.info(
        "Global notifications %s by user %s",
        "PAUSED" if paused else "REACTIVATED",
        updated_by,
    )
    return await get_notifications_system_status(db)
