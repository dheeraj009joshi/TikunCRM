"""Daily inventory upload from a per-store crawl."""
from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.core.permissions import Permission
from app.db.database import get_db
from app.models.dealership import Dealership
from app.models.partner_store import PartnerStore
from app.models.user import User
from app.services.partner_inventory import apply_inventory_push

router = APIRouter()


class InventoryPush(BaseModel):
    dealership_id: Optional[UUID] = None
    vehicles: list[dict[str, Any]] = Field(default_factory=list, max_length=3000)
    replace_missing: bool = True


class InventoryPushResult(BaseModel):
    saved: int
    marked_sold: int
    skipped: int


@router.post("/{store_id}/inventory", response_model=InventoryPushResult)
async def push_store_inventory(
    store_id: UUID,
    body: InventoryPush,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_permission(Permission.MANAGE_PARTNER_STORES)),
) -> InventoryPushResult:
    """Replace a partner store's saved cars with one crawl.

    Send every vehicle still on the lot. Cars omitted from a full push are marked sold.
    An empty list does not clear the lot.
    """
    if not body.vehicles:
        raise HTTPException(status_code=400, detail="Send the vehicles from the crawl. An empty list does not clear the lot.")
    store = await db.get(PartnerStore, store_id)
    if store is None or not store.is_active:
        raise HTTPException(status_code=404, detail="Partner store not found.")
    if body.dealership_id is not None:
        dealership = await db.get(Dealership, body.dealership_id)
        if dealership is None or not dealership.is_active:
            raise HTTPException(status_code=404, detail="Dealership not found.")
    result = await apply_inventory_push(
        db,
        store,
        body.vehicles,
        replace_missing=body.replace_missing,
        dealership_id=body.dealership_id,
    )
    if result["saved"] == 0:
        raise HTTPException(status_code=400, detail="None of the vehicles had a VIN, stock number, or year, make, and model.")
    await db.commit()
    return InventoryPushResult(**result)
