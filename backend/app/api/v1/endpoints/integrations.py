"""
Integration API Endpoints
"""
from typing import Any, Dict, List
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Header, status
from fastapi.responses import PlainTextResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.models.user import User, UserRole
from app.db.database import get_db
from app.services.integration import IntegrationService
from app.services.meta_ads import MetaAdsService
from app.services.meta_lead_ingestion_service import process_meta_leadgen_webhook_event
from app.core.config import settings

router = APIRouter()


@router.get("/meta/webhook")
async def meta_webhook_verify(request: Request) -> Any:
    """Meta Lead Ads webhook verification handshake (hub.challenge)."""
    params = request.query_params
    mode = params.get("hub.mode")
    token = params.get("hub.verify_token")
    challenge = params.get("hub.challenge")
    if mode == "subscribe" and token == settings.meta_verify_token and challenge is not None:
        return PlainTextResponse(content=challenge, status_code=200)
    raise HTTPException(status_code=403, detail="Meta webhook verification failed")


@router.post("/meta/webhook")
async def meta_webhook(
    request: Request,
    db: AsyncSession = Depends(get_db),
    x_hub_signature_256: str = Header(None),
) -> Any:
    """
    Real-time webhook endpoint for Meta (Facebook) Lead Ads (`leadgen`).
    Ingests new & repeat leads within 1–3 seconds using our exact duplicate logic.
    """
    raw_body = await request.body()
    if settings.meta_app_secret and x_hub_signature_256:
        if not MetaAdsService.verify_webhook_signature(raw_body.decode("utf-8", errors="ignore"), x_hub_signature_256):
            raise HTTPException(status_code=403, detail="Invalid Meta webhook signature")

    payload = await request.json()
    from app.services.campaign_settings_service import get_campaign_settings
    cfg = await get_campaign_settings(db)
    if not cfg.get("leads_sync_enabled", True):
        return {"status": "paused", "processed": 0}
    results = []
    for entry in payload.get("entry") or []:
        page_id = str(entry.get("id") or "")
        for change in entry.get("changes") or []:
            if change.get("field") != "leadgen":
                continue
            val = change.get("value") or {}
            leadgen_id = str(val.get("leadgen_id") or "").strip()
            ev_page_id = str(val.get("page_id") or page_id or "").strip() or None
            if not leadgen_id:
                continue
            res = await process_meta_leadgen_webhook_event(
                db,
                leadgen_id=leadgen_id,
                page_id=ev_page_id,
            )
            results.append(res)

    return {"status": "received", "processed": len(results), "results": results}


@router.post("/sheets/sync/{dealership_id}", status_code=status.HTTP_200_OK)
async def sync_google_sheet(
    dealership_id: UUID,
    data: List[Dict[str, Any]],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user)
) -> Any:
    """
    Trigger a manual sync of leads from a Google Sheet.
    In a real implementation, this would likely be called by a background task.
    """
    # Permission check
    if current_user.role != UserRole.SUPER_ADMIN and current_user.dealership_id != dealership_id:
         raise HTTPException(status_code=403, detail="Not authorized")
         
    results = await IntegrationService.sync_google_sheet(db, dealership_id, data)
    return results


@router.post("/sheets/sync-remote/{dealership_id}", status_code=status.HTTP_200_OK)
async def sync_remote_google_sheet(
    dealership_id: UUID,
    spreadsheet_id: str,
    range_name: str = "A2:E100",
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user)
) -> Any:
    """
    Fetch leads directly from a Google Sheet using stored tokens.
    """
    from app.services.google_sheets import GoogleSheetsService
    
    # Permission check
    if current_user.role != UserRole.SUPER_ADMIN and current_user.dealership_id != dealership_id:
         raise HTTPException(status_code=403, detail="Not authorized")
         
    try:
        results = await GoogleSheetsService.fetch_and_sync_leads(
            db, 
            current_user.id, 
            dealership_id, 
            spreadsheet_id, 
            range_name
        )
        return results
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


from app.models.user import User, UserRole
