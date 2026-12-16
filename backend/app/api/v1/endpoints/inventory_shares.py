"""Create a public story from picked cars, and record a buyer's reaction."""
import secrets
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.core.timezone import utc_now
from app.db.database import get_db
from app.models.activity import Activity, ActivityType
from app.models.customer import Customer
from app.models.inventory_share import InventoryShare, InventoryShareItem
from app.models.lead import Lead
from app.models.partner_store import PartnerStore
from app.models.partner_vehicle import PartnerVehicle
from app.models.user import User
from app.services.inventory_share import REACTIONS, story_car

router = APIRouter()
public_router = APIRouter()


class ShareCreate(BaseModel):
    vehicle_ids: list[UUID] = Field(min_length=1, max_length=10)
    customer_id: Optional[UUID] = None
    language: str = "en"


class ShareCreated(BaseModel):
    token: str
    path: str


class ShareLanguageUpdate(BaseModel):
    language: str


class ReactionBody(BaseModel):
    vehicle_id: UUID
    reaction: str


def _share_language(value: Optional[str]) -> str:
    return "es" if (value or "").strip().lower() == "es" else "en"


def _ordered_ids(vehicle_ids: list[UUID]) -> list[UUID]:
    seen: list[UUID] = []
    for vehicle_id in vehicle_ids:
        if vehicle_id not in seen:
            seen.append(vehicle_id)
    return seen[:10]


async def _share_for_token(db: AsyncSession, token: str) -> InventoryShare:
    share = (
        await db.execute(select(InventoryShare).where(InventoryShare.token == token))
    ).scalar_one_or_none()
    if share is None or share.revoked:
        raise HTTPException(status_code=404, detail="This car story is not available.")
    return share


async def _story_payload(db: AsyncSession, share: InventoryShare) -> dict:
    items = (
        await db.execute(
            select(InventoryShareItem, PartnerVehicle, PartnerStore)
            .join(PartnerVehicle, PartnerVehicle.id == InventoryShareItem.vehicle_id)
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(InventoryShareItem.share_id == share.id)
            .order_by(InventoryShareItem.position)
        )
    ).all()
    customer_name = None
    if share.customer_id is not None:
        customer = await db.get(Customer, share.customer_id)
        if customer is not None:
            customer_name = customer.full_name
    return {
        "cars": [story_car(vehicle, store.name, item.reaction) for item, vehicle, store in items],
        "customer_name": customer_name,
        "language": _share_language(getattr(share, "language", None)),
    }


@router.post("/shares", response_model=ShareCreated)
async def create_inventory_share(
    body: ShareCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> ShareCreated:
    ids = _ordered_ids(body.vehicle_ids)
    rows = (
        await db.execute(select(PartnerVehicle.id).where(PartnerVehicle.id.in_(ids)))
    ).scalars().all()
    found = set(rows)
    if len(found) != len(ids):
        raise HTTPException(status_code=400, detail="One of the picked cars is no longer saved.")
    lead = None
    if body.customer_id is not None:
        lead = (
            await db.execute(
                select(Lead)
                .where(Lead.customer_id == body.customer_id, Lead.is_active.is_(True))
                .order_by(Lead.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
    share = InventoryShare(
        token=secrets.token_urlsafe(18),
        created_by=current_user.id,
        customer_id=body.customer_id,
        lead_id=lead.id if lead else None,
        dealership_id=(lead.dealership_id if lead else current_user.dealership_id),
        language=_share_language(body.language),
        revoked=False,
        created_at=utc_now(),
    )
    db.add(share)
    await db.flush()
    for position, vehicle_id in enumerate(ids):
        db.add(InventoryShareItem(share_id=share.id, vehicle_id=vehicle_id, position=position))
    await db.commit()
    return ShareCreated(token=share.token, path=f"/s/{share.token}")


@router.patch("/shares/{token}")
async def update_inventory_share_language(
    token: str,
    body: ShareLanguageUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> dict:
    """The link preview uses the same title and description as the WhatsApp message."""
    share = (
        await db.execute(select(InventoryShare).where(InventoryShare.token == token))
    ).scalar_one_or_none()
    if share is None or share.revoked:
        raise HTTPException(status_code=404, detail="This car story is not available.")
    if share.created_by is not None and share.created_by != current_user.id:
        raise HTTPException(status_code=404, detail="This car story is not available.")
    share.language = _share_language(body.language)
    await db.commit()
    return {"language": share.language}


@router.post("/shares/{token}/revoke")
async def revoke_inventory_share(
    token: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> dict:
    del current_user
    share = (
        await db.execute(select(InventoryShare).where(InventoryShare.token == token))
    ).scalar_one_or_none()
    if share is None:
        raise HTTPException(status_code=404, detail="This car story is not available.")
    share.revoked = True
    await db.commit()
    return {"revoked": True}


@public_router.get("/inventory-shares/{token}")
async def get_inventory_story(
    token: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    share = await _share_for_token(db, token)
    return await _story_payload(db, share)


@public_router.post("/inventory-shares/{token}/react")
async def react_to_inventory_story(
    token: str,
    body: ReactionBody,
    db: AsyncSession = Depends(get_db),
) -> dict:
    if body.reaction not in REACTIONS:
        raise HTTPException(status_code=400, detail="Choose one of the story replies.")
    share = await _share_for_token(db, token)
    item = (
        await db.execute(
            select(InventoryShareItem).where(
                InventoryShareItem.share_id == share.id,
                InventoryShareItem.vehicle_id == body.vehicle_id,
            )
        )
    ).scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=404, detail="That car is not in this story.")
    item.reaction = body.reaction
    item.reacted_at = utc_now()
    if share.lead_id is not None:
        vehicle = await db.get(PartnerVehicle, body.vehicle_id)
        title = "this car"
        if vehicle is not None:
            title = vehicle.title or " ".join(
                str(part) for part in (vehicle.year, vehicle.make, vehicle.model) if part
            ) or title
        db.add(Activity(
            type=ActivityType.NOTE_ADDED,
            description=f"Story reply on {title}: {REACTIONS[body.reaction]}",
            user_id=None,
            lead_id=share.lead_id,
            dealership_id=share.dealership_id,
            meta_data={
                "source": "inventory_story",
                "reaction": body.reaction,
                "vehicle_id": str(body.vehicle_id),
                "share_token": share.token,
            },
        ))
    await db.commit()
    return {"reaction": body.reaction}
