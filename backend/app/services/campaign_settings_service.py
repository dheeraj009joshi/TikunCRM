"""
Super Admin Campaign Settings service backed by `system_settings`.

Stores:
- `campaign_display_currency`: Reporting currency code (USD, INR, MXN, CAD, EUR, GBP)
- `meta_metrics_sync_enabled`: Whether periodic Meta metrics/videos/changes sync is active
- `meta_leads_sync_enabled`: Whether Meta Lead Ads webhook + fallback polling is active
- `meta_metrics_last_synced_at` / `meta_metrics_last_status`: Last metrics pull timestamp & result
- `meta_leads_last_synced_at` / `meta_leads_last_status`: Last leads pull/receive timestamp & result
"""
from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Any, Dict, Optional, Tuple
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.timezone import utc_now
from app.models.system_setting import SystemSetting

logger = logging.getLogger(__name__)

SUPPORTED_CURRENCIES: Dict[str, Dict[str, Any]] = {
    "USD": {"code": "USD", "symbol": "$", "label": "US Dollar (USD $)", "fallback_from_usd": 1.0},
    "INR": {"code": "INR", "symbol": "₹", "label": "Indian Rupee (INR ₹)", "fallback_from_usd": 84.75},
    "MXN": {"code": "MXN", "symbol": "MX$", "label": "Mexican Peso (MXN $)", "fallback_from_usd": 20.2},
    "CAD": {"code": "CAD", "symbol": "CA$", "label": "Canadian Dollar (CAD $)", "fallback_from_usd": 1.41},
    "EUR": {"code": "EUR", "symbol": "€", "label": "Euro (EUR €)", "fallback_from_usd": 0.95},
    "GBP": {"code": "GBP", "symbol": "£", "label": "British Pound (GBP £)", "fallback_from_usd": 0.79},
}

KEY_DISPLAY_CURRENCY = "campaign_display_currency"
KEY_METRICS_ENABLED = "meta_metrics_sync_enabled"
KEY_LEADS_ENABLED = "meta_leads_sync_enabled"
KEY_METRICS_LAST_AT = "meta_metrics_last_synced_at"
KEY_METRICS_LAST_STATUS = "meta_metrics_last_status"
KEY_LEADS_LAST_AT = "meta_leads_last_synced_at"
KEY_LEADS_LAST_STATUS = "meta_leads_last_status"

_ALL_KEYS = (
    KEY_DISPLAY_CURRENCY,
    KEY_METRICS_ENABLED,
    KEY_LEADS_ENABLED,
    KEY_METRICS_LAST_AT,
    KEY_METRICS_LAST_STATUS,
    KEY_LEADS_LAST_AT,
    KEY_LEADS_LAST_STATUS,
)

# In-process FX cache: target_currency -> (rate_from_usd, fetched_ts)
_usd_fx_cache: Dict[str, Tuple[float, float]] = {}
_USD_FX_TTL = 12 * 3600


async def get_usd_to_currency_rate(currency_code: str) -> float:
    """Return multiplier converting 1 USD into `currency_code`."""
    code = (currency_code or "USD").upper().strip()
    if code == "USD":
        return 1.0
    now_ts = time.time()
    cached = _usd_fx_cache.get(code)
    if cached and (now_ts - cached[1]) < _USD_FX_TTL:
        return cached[0]

    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            resp = await client.get("https://open.er-api.com/v6/latest/USD")
            if resp.status_code == 200:
                rate = (resp.json().get("rates") or {}).get(code)
                if rate and float(rate) > 0:
                    val = float(rate)
                    _usd_fx_cache[code] = (val, now_ts)
                    return val
    except Exception as exc:
        logger.debug("USD->%s FX lookup fallback: %s", code, exc)

    if code == "INR" and settings.meta_inr_to_usd_rate and settings.meta_inr_to_usd_rate > 0:
        return round(1.0 / float(settings.meta_inr_to_usd_rate), 4)
    meta = SUPPORTED_CURRENCIES.get(code)
    return float(meta["fallback_from_usd"]) if meta else 1.0


async def _upsert_setting(
    db: AsyncSession,
    key: str,
    *,
    bool_value: Optional[bool] = None,
    string_value: Optional[str] = None,
    updated_by: Optional[UUID] = None,
) -> SystemSetting:
    row = (await db.execute(select(SystemSetting).where(SystemSetting.key == key))).scalar_one_or_none()
    if row is None:
        row = SystemSetting(
            key=key,
            bool_value=bool_value,
            string_value=string_value,
            updated_at=utc_now(),
            updated_by=updated_by,
        )
        db.add(row)
    else:
        if bool_value is not None:
            row.bool_value = bool_value
        if string_value is not None:
            row.string_value = string_value
        row.updated_at = utc_now()
        if updated_by is not None:
            row.updated_by = updated_by
    return row


async def get_campaign_settings(db: AsyncSession) -> Dict[str, Any]:
    """Read all campaign/Meta sync settings with sensible defaults."""
    rows = (
        await db.execute(select(SystemSetting).where(SystemSetting.key.in_(_ALL_KEYS)))
    ).scalars().all()
    by_key = {r.key: r for r in rows}

    raw_curr = (by_key[KEY_DISPLAY_CURRENCY].string_value if KEY_DISPLAY_CURRENCY in by_key else None) or "USD"
    currency_code = raw_curr.upper().strip()
    if currency_code not in SUPPORTED_CURRENCIES:
        currency_code = "USD"
    curr_meta = SUPPORTED_CURRENCIES[currency_code]
    fx_from_usd = await get_usd_to_currency_rate(currency_code)

    metrics_enabled = (
        bool(by_key[KEY_METRICS_ENABLED].bool_value)
        if (KEY_METRICS_ENABLED in by_key and by_key[KEY_METRICS_ENABLED].bool_value is not None)
        else True
    )
    leads_enabled = (
        bool(by_key[KEY_LEADS_ENABLED].bool_value)
        if (KEY_LEADS_ENABLED in by_key and by_key[KEY_LEADS_ENABLED].bool_value is not None)
        else True
    )

    metrics_last_at = by_key[KEY_METRICS_LAST_AT].string_value if KEY_METRICS_LAST_AT in by_key else None
    metrics_last_status = by_key[KEY_METRICS_LAST_STATUS].string_value if KEY_METRICS_LAST_STATUS in by_key else None
    leads_last_at = by_key[KEY_LEADS_LAST_AT].string_value if KEY_LEADS_LAST_AT in by_key else None
    leads_last_status = by_key[KEY_LEADS_LAST_STATUS].string_value if KEY_LEADS_LAST_STATUS in by_key else None

    return {
        "display_currency": currency_code,
        "currency_symbol": curr_meta["symbol"],
        "fx_rate_from_usd": round(fx_from_usd, 6),
        "metrics_sync_enabled": metrics_enabled,
        "leads_sync_enabled": leads_enabled,
        "metrics_last_synced_at": metrics_last_at,
        "metrics_last_status": metrics_last_status,
        "leads_last_synced_at": leads_last_at,
        "leads_last_status": leads_last_status,
    }


async def update_campaign_settings(
    db: AsyncSession,
    *,
    display_currency: Optional[str] = None,
    metrics_sync_enabled: Optional[bool] = None,
    leads_sync_enabled: Optional[bool] = None,
    updated_by: Optional[UUID] = None,
) -> Dict[str, Any]:
    if display_currency is not None:
        code = display_currency.upper().strip()
        if code not in SUPPORTED_CURRENCIES:
            raise ValueError(f"Unsupported currency '{display_currency}'. Supported: {', '.join(SUPPORTED_CURRENCIES)}")
        await _upsert_setting(db, KEY_DISPLAY_CURRENCY, string_value=code, updated_by=updated_by)
    if metrics_sync_enabled is not None:
        await _upsert_setting(db, KEY_METRICS_ENABLED, bool_value=bool(metrics_sync_enabled), updated_by=updated_by)
    if leads_sync_enabled is not None:
        await _upsert_setting(db, KEY_LEADS_ENABLED, bool_value=bool(leads_sync_enabled), updated_by=updated_by)
    await db.commit()
    return await get_campaign_settings(db)


async def record_meta_metrics_sync_status(
    db: AsyncSession,
    status_text: str,
    synced_at: Optional[datetime] = None,
) -> None:
    ts = (synced_at or utc_now()).isoformat()
    await _upsert_setting(db, KEY_METRICS_LAST_AT, string_value=ts)
    await _upsert_setting(db, KEY_METRICS_LAST_STATUS, string_value=status_text[:500])
    await db.commit()


async def record_meta_leads_sync_status(
    db: AsyncSession,
    status_text: str,
    synced_at: Optional[datetime] = None,
) -> None:
    ts = (synced_at or utc_now()).isoformat()
    await _upsert_setting(db, KEY_LEADS_LAST_AT, string_value=ts)
    await _upsert_setting(db, KEY_LEADS_LAST_STATUS, string_value=status_text[:500])
    await db.commit()
