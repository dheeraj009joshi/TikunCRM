"""
Customer Endpoints
"""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from typing import Any, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.core.permissions import UserRole
from app.core.timezone import utc_now
from app.db.database import get_db
from app.models.customer import Customer
from app.models.lead import Lead
from app.models.user import User
from app.schemas.customer import (
    Customer360Response,
    CustomerBrief,
    CustomerCreate,
    CustomerListResponse,
    CustomerMapItem,
    CustomerMapResponse,
    CustomerResponse,
    CustomerUpdate,
    CustomerZipCluster,
    PartnerStoreMapPin,
)
from app.services.customer_service import CustomerService
from app.services.zip_distance import locate, lookup_zips_batch, store_location_query, zip5

router = APIRouter()


def _parse_uuid_list(raw: Optional[str]) -> Optional[list[UUID]]:
    if not raw or not raw.strip():
        return None
    parsed: list[UUID] = []
    for part in raw.split(","):
        token = part.strip()
        if not token:
            continue
        try:
            parsed.append(UUID(token))
        except ValueError:
            continue
    return parsed or None


@router.get("/match", response_model=list[CustomerBrief])
async def match_customers(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
    phone: Optional[str] = Query(None),
    email: Optional[str] = Query(None),
    limit: int = Query(5, ge=1, le=10),
) -> Any:
    """Return customers matching phone (normalized) or email (exact). Name is not used. For linking lead to existing customer."""
    customers = await CustomerService.match_customers(
        db, phone=phone, email=email, limit=limit
    )
    return [CustomerBrief.model_validate(c) for c in customers]


@router.get("/", response_model=CustomerListResponse)
async def list_customers(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    search: Optional[str] = None,
    postal_code: Optional[str] = Query(None),
    stage_id: Optional[UUID] = Query(None),
    sold_only: Optional[bool] = Query(None),
    has_checkin: Optional[bool] = Query(None),
    source: Optional[str] = Query(None),
    campaign_mapping_id: Optional[UUID] = Query(None),
    partner_store_id: Optional[UUID] = Query(None),
    partner_store_ids: Optional[str] = Query(None),
    assigned_to: Optional[UUID] = Query(None),
    date_from: Optional[datetime] = Query(None),
    date_to: Optional[datetime] = Query(None),
    lost_reason: Optional[str] = Query(None),
) -> Any:
    """List / search customers with optional lead-based filters."""
    items, total = await CustomerService.list_customers(
        db,
        page,
        page_size,
        search,
        postal_code=postal_code,
        stage_id=stage_id,
        sold_only=sold_only,
        has_checkin=has_checkin,
        source=source,
        campaign_mapping_id=campaign_mapping_id,
        partner_store_id=partner_store_id,
        partner_store_ids=_parse_uuid_list(partner_store_ids),
        assigned_to=assigned_to,
        date_from=date_from,
        date_to=date_to,
        lost_reason=lost_reason,
    )
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "pages": (total + page_size - 1) // page_size,
    }


@router.get("/map", response_model=CustomerMapResponse)
async def get_customers_map(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
    search: Optional[str] = Query(None),
    stage_id: Optional[UUID] = Query(None),
    sold_only: Optional[bool] = Query(None),
    has_checkin: Optional[bool] = Query(None),
    source: Optional[str] = Query(None),
    campaign_mapping_id: Optional[UUID] = Query(None),
    partner_store_id: Optional[UUID] = Query(None),
    partner_store_ids: Optional[str] = Query(None),
    assigned_to: Optional[UUID] = Query(None),
    date_from: Optional[datetime] = Query(None),
    date_to: Optional[datetime] = Query(None),
    lost_reason: Optional[str] = Query(None),
    include_sold_in_period: Optional[bool] = Query(None),
) -> Any:
    """Return customers clustered by 5-digit US ZIP code with lat/lng coordinates."""
    customers = await CustomerService.list_customers_for_map(
        db,
        search=search,
        stage_id=stage_id,
        sold_only=sold_only,
        has_checkin=has_checkin,
        source=source,
        campaign_mapping_id=campaign_mapping_id,
        partner_store_id=partner_store_id,
        partner_store_ids=_parse_uuid_list(partner_store_ids),
        assigned_to=assigned_to,
        date_from=date_from,
        date_to=date_to,
        lost_reason=lost_reason,
        include_sold_in_period=include_sold_in_period,
    )
    total_customers = len(customers)

    # Bulk-load latest lead status, partner store & fallback ZIP from lead meta_data for all matching customers
    all_customer_ids = [c.id for c in customers]
    lead_info_by_customer: dict[UUID, dict[str, Any]] = {}
    fallback_zip_by_customer: dict[UUID, str] = {}
    if all_customer_ids:
        from sqlalchemy.orm import selectinload
        from app.models.activity import Activity, ActivityType

        lead_rows = (
            await db.execute(
                select(Lead)
                .where(Lead.customer_id.in_(all_customer_ids))
                .options(
                    selectinload(Lead.stage),
                    selectinload(Lead.partner_store),
                    selectinload(Lead.sold_partner_store),
                    selectinload(Lead.campaign_mapping),
                )
                .order_by(Lead.created_at.desc())
            )
        ).scalars().all()

        # Batch-load latest "Lost Reason:" activity notes for lost leads without meta_data.lost_reason
        lost_lead_ids_needing_reason = [
            ld.id for ld in lead_rows
            if ((ld.outcome == "lost") or (ld.stage and ld.stage.name == "lost"))
            and not ((ld.meta_data or {}).get("lost_reason"))
        ]
        lost_reason_by_lead: dict[UUID, str] = {}
        if lost_lead_ids_needing_reason:
            act_rows = (
                await db.execute(
                    select(Activity.lead_id, Activity.description, Activity.meta_data)
                    .where(
                        Activity.lead_id.in_(lost_lead_ids_needing_reason),
                        Activity.type == ActivityType.STATUS_CHANGED,
                    )
                    .order_by(Activity.created_at.desc())
                )
            ).all()
            for a_lid, a_desc, a_meta in act_rows:
                if a_lid in lost_reason_by_lead:
                    continue
                raw_note = (a_meta or {}).get("notes") if isinstance(a_meta, dict) else None
                cand = (raw_note or a_desc or "").strip()
                if "lost reason:" in cand.lower():
                    idx = cand.lower().find("lost reason:")
                    cand = cand[idx + len("lost reason:"):].strip()
                if cand:
                    lost_reason_by_lead[a_lid] = cand[:180]

        for ld in lead_rows:
            cid = ld.customer_id
            # Extract fallback 5-digit ZIP from lead meta_data if available
            if cid not in fallback_zip_by_customer and isinstance(ld.meta_data, dict):
                for zkey in ("postal_code", "zip_code", "zip", "zipcode", "postal", "codigo_postal", "código_postal"):
                    zval = ld.meta_data.get(zkey)
                    if zval is not None:
                        zcode = zip5(str(zval))
                        if zcode:
                            fallback_zip_by_customer[cid] = zcode
                            break
            stage_name = ld.stage.name if ld.stage else None
            is_conv = (ld.outcome == "converted") or (stage_name == "converted")
            existing = lead_info_by_customer.get(cid)
            # Prefer a converted lead over non-converted; otherwise keep most recent
            if existing is not None:
                if existing["is_converted"] or not is_conv:
                    continue
            store_obj = (ld.sold_partner_store or ld.partner_store) if is_conv else ld.partner_store
            camp_name = None
            if ld.campaign_mapping and ld.campaign_mapping.display_name:
                camp_name = ld.campaign_mapping.display_name
            elif ld.source_campaign_raw:
                camp_name = ld.source_campaign_raw
            l_reason = (ld.meta_data or {}).get("lost_reason") if isinstance(ld.meta_data, dict) else None
            if not l_reason:
                l_reason = lost_reason_by_lead.get(ld.id)
            src_val = ld.source.value if hasattr(ld.source, "value") else (str(ld.source) if ld.source else None)
            lead_info_by_customer[cid] = {
                "latest_lead_id": ld.id,
                "status_label": (ld.stage.display_name or ld.stage.name) if ld.stage else ("Converted" if is_conv else None),
                "status_name": stage_name or ("converted" if is_conv else None),
                "status_color": ld.stage.color if ld.stage else None,
                "is_converted": is_conv,
                "dealership_store_id": store_obj.id if store_obj else None,
                "dealership_store_name": store_obj.name if store_obj else None,
                "source": src_val,
                "campaign_name": camp_name,
                "lost_reason": l_reason,
            }

    by_zip: dict[str, list[Customer]] = defaultdict(list)
    unmapped_customers = 0
    unmapped_sold_customers = 0
    for customer in customers:
        code = zip5(customer.postal_code) or fallback_zip_by_customer.get(customer.id)
        if code is None:
            unmapped_customers += 1
            if (lead_info_by_customer.get(customer.id) or {}).get("is_converted"):
                unmapped_sold_customers += 1
            continue
        by_zip[code].append(customer)

    coords_by_zip = await lookup_zips_batch(by_zip.keys())

    clusters: list[CustomerZipCluster] = []
    mapped_customers = 0
    mapped_sold_customers = 0

    for code, group in by_zip.items():
        geo = coords_by_zip.get(code)
        if geo is None:
            unmapped_customers += len(group)
            for c in group:
                if (lead_info_by_customer.get(c.id) or {}).get("is_converted"):
                    unmapped_sold_customers += 1
            continue

        lat, lng, place = geo
        if not place:
            first_with_loc = next((c for c in group if c.city or c.state), None)
            if first_with_loc:
                place = ", ".join(p for p in (first_with_loc.city, first_with_loc.state) if p)

        total_ltv = sum((Decimal(c.lifetime_value or 0) for c in group), Decimal("0"))
        items = []
        for c in group:
            item = CustomerMapItem.model_validate(c)
            info = lead_info_by_customer.get(c.id)
            if info:
                item.latest_lead_id = info["latest_lead_id"]
                item.status_label = info["status_label"]
                item.status_name = info["status_name"]
                item.status_color = info["status_color"]
                item.is_converted = info["is_converted"]
                item.dealership_store_id = info["dealership_store_id"]
                item.dealership_store_name = info["dealership_store_name"]
                item.source = info["source"]
                item.campaign_name = info["campaign_name"]
                item.lost_reason = info["lost_reason"]
                if info["is_converted"]:
                    mapped_sold_customers += 1
            items.append(item)
        mapped_customers += len(items)
        clusters.append(
            CustomerZipCluster(
                zip_code=code,
                place=place,
                latitude=lat,
                longitude=lng,
                customer_count=len(items),
                total_lifetime_value=total_ltv,
                customers=items,
            )
        )

    clusters.sort(key=lambda cl: (-cl.customer_count, cl.zip_code))

    # Geocode partner stores (active first, then inactive) so they can be shown as dealership pins on the map
    import asyncio
    import httpx
    from app.models.partner_store import PartnerStore

    all_stores = list(
        (
            await db.execute(
                select(PartnerStore)
                .order_by(PartnerStore.is_active.desc(), PartnerStore.name)
            )
        )
        .scalars()
        .all()
    )

    store_pins: list[PartnerStoreMapPin] = []
    if all_stores:
        async with httpx.AsyncClient(timeout=8) as client:
            async def _locate_store(st: PartnerStore) -> Optional[PartnerStoreMapPin]:
                q = store_location_query(st.address, st.city, st.state, st.postal_code)
                if not q:
                    return None
                loc = await locate(client, q, postal_fallback=st.postal_code)
                if loc is None:
                    return None
                return PartnerStoreMapPin(
                    id=st.id,
                    name=st.name,
                    brand=st.brand,
                    address=st.address,
                    city=st.city,
                    state=st.state,
                    postal_code=st.postal_code,
                    google_place_url=st.google_place_url,
                    is_active=st.is_active,
                    latitude=loc[0],
                    longitude=loc[1],
                )

            located = await asyncio.gather(*(_locate_store(st) for st in all_stores))
            store_pins = [p for p in located if p is not None]

    return CustomerMapResponse(
        clusters=clusters,
        stores=store_pins,
        total_customers=total_customers,
        mapped_customers=mapped_customers,
        unmapped_customers=unmapped_customers,
        total_zip_codes=len(clusters),
        mapped_sold_customers=mapped_sold_customers,
        unmapped_sold_customers=unmapped_sold_customers,
    )


@router.get("/{customer_id}", response_model=Customer360Response)
async def get_customer_360(
    customer_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Customer 360 view — profile + all leads."""
    customer = await CustomerService.get_customer(db, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")

    # Fetch all leads for this customer
    leads_result = await db.execute(
        select(Lead)
        .where(Lead.customer_id == customer_id)
        .order_by(Lead.created_at.desc())
    )
    leads = leads_result.scalars().all()

    # Enrich leads (import inline to avoid circular)
    from app.api.v1.endpoints.leads import enrich_leads_with_relations
    enriched_leads = await enrich_leads_with_relations(db, leads)

    active_count = sum(1 for l in leads if l.is_active)

    resp = {
        "id": customer.id,
        "first_name": customer.first_name,
        "last_name": customer.last_name,
        "full_name": customer.full_name,
        "phone": customer.phone,
        "email": customer.email,
        "alternate_phone": customer.alternate_phone,
        "whatsapp": customer.whatsapp,
        "address": customer.address,
        "city": customer.city,
        "state": customer.state,
        "postal_code": customer.postal_code,
        "country": customer.country,
        "date_of_birth": customer.date_of_birth,
        "company": customer.company,
        "job_title": customer.job_title,
        "preferred_contact_method": customer.preferred_contact_method,
        "preferred_contact_time": customer.preferred_contact_time,
        "source_first_touch": customer.source_first_touch,
        "lifetime_value": customer.lifetime_value,
        "meta_data": customer.meta_data or {},
        "created_at": customer.created_at,
        "updated_at": customer.updated_at,
        "leads": enriched_leads,
        "total_leads": len(leads),
        "active_leads": active_count,
    }
    return resp


@router.post("/", response_model=CustomerResponse)
async def create_customer(
    customer_in: CustomerCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Create a customer (with dedup by phone/email)."""
    extra = customer_in.model_dump(exclude={"first_name", "last_name", "phone", "email"}, exclude_unset=True)
    customer, created = await CustomerService.find_or_create(
        db,
        phone=customer_in.phone,
        email=customer_in.email,
        first_name=customer_in.first_name,
        last_name=customer_in.last_name,
        **{k: v for k, v in extra.items() if v is not None},
    )
    await db.commit()
    return customer


@router.patch("/{customer_id}", response_model=CustomerResponse)
async def update_customer(
    customer_id: UUID,
    customer_in: CustomerUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Update customer contact info."""
    customer = await CustomerService.get_customer(db, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")

    update_data = customer_in.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        if hasattr(customer, field):
            setattr(customer, field, value)
    customer.updated_at = utc_now()
    await db.commit()
    return customer


@router.get("/{customer_id}/leads")
async def get_customer_leads(
    customer_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    """Get all leads for a customer."""
    customer = await CustomerService.get_customer(db, customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")

    leads_result = await db.execute(
        select(Lead).where(Lead.customer_id == customer_id).order_by(Lead.created_at.desc())
    )
    leads = leads_result.scalars().all()

    from app.api.v1.endpoints.leads import enrich_leads_with_relations
    enriched = await enrich_leads_with_relations(db, leads)
    return {"items": enriched, "total": len(enriched)}
