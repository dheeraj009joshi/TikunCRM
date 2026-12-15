"""Pull Twilio Content templates and their WhatsApp approval state into the CRM."""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.whatsapp_template import WhatsAppTemplate

logger = logging.getLogger(__name__)

_CONTENT_URL = "https://content.twilio.com/v1/ContentAndApprovals?PageSize=50"


def _body_from_types(types: Dict[str, Any]) -> str:
    preferred = (
        "twilio/text",
        "twilio/media",
        "twilio/call-to-action",
        "twilio/quick-reply",
        "twilio/card",
        "twilio/list-picker",
        "twilio/catalog",
    )
    for key in preferred:
        block = types.get(key)
        if isinstance(block, dict) and block.get("body"):
            return str(block["body"])
    for block in types.values():
        if isinstance(block, dict) and block.get("body"):
            return str(block["body"])
    return ""


def _variable_names(variables: Any, body: str) -> List[str]:
    if isinstance(variables, dict) and variables:
        return [str(key) for key in variables.keys()]
    import re

    return re.findall(r"\{\{\s*([^{}]+?)\s*\}\}", body or "")


async def _fetch_all(account_sid: str, auth_token: str) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    url: Optional[str] = _CONTENT_URL
    async with httpx.AsyncClient(timeout=30.0) as client:
        while url:
            response = await client.get(url, auth=(account_sid, auth_token))
            response.raise_for_status()
            payload = response.json()
            items.extend(payload.get("contents") or [])
            meta = payload.get("meta") or {}
            url = meta.get("next_page_url")
    return items


async def sync_whatsapp_templates(
    db: AsyncSession,
    account_sid: str,
    auth_token: str,
) -> Dict[str, int]:
    """
    Upsert every Twilio content template. Existing dealership assignment is kept.
    New rows are global so every dealership on this Twilio account can see them.
    """
    remote = await _fetch_all(account_sid, auth_token)
    synced_at = utc_now()
    created = 0
    updated = 0
    for item in remote:
        content_sid = (item.get("sid") or "").strip()
        if not content_sid:
            continue
        approval = item.get("approval_requests") or {}
        if not isinstance(approval, dict):
            approval = {}
        types = item.get("types") or {}
        if not isinstance(types, dict):
            types = {}
        body = _body_from_types(types)
        status = (approval.get("status") or "unsubmitted").strip().lower()
        category = (approval.get("category") or "").strip().upper() or None
        existing = (
            await db.execute(
                select(WhatsAppTemplate).where(WhatsAppTemplate.content_sid == content_sid)
            )
        ).scalar_one_or_none()
        names = _variable_names(item.get("variables"), body)
        content_type = approval.get("content_type") or (next(iter(types), None))
        if existing is None:
            db.add(
                WhatsAppTemplate(
                    content_sid=content_sid,
                    name=(item.get("friendly_name") or approval.get("name") or content_sid)[:255],
                    variable_names=names,
                    body=body or None,
                    language=(item.get("language") or None),
                    category=category,
                    approval_status=status,
                    rejection_reason=(approval.get("rejection_reason") or None),
                    content_type=str(content_type) if content_type else None,
                    last_synced_at=synced_at,
                )
            )
            created += 1
        else:
            existing.name = (item.get("friendly_name") or existing.name)[:255]
            existing.variable_names = names
            existing.body = body or None
            existing.language = item.get("language") or existing.language
            existing.category = category
            existing.approval_status = status
            existing.rejection_reason = approval.get("rejection_reason") or None
            existing.content_type = str(content_type) if content_type else existing.content_type
            existing.last_synced_at = synced_at
            updated += 1
    await db.flush()
    logger.info("WhatsApp template sync: created=%s updated=%s", created, updated)
    return {"created": created, "updated": updated, "total": created + updated}
