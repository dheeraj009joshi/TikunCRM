"""
Activity Endpoints
"""
from typing import Any, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select, func, desc
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.core.permissions import Permission, UserRole
from app.core.access_scope import get_accessible_dealership_ids, user_can_access_lead
from app.db.database import get_db
from app.models.activity import Activity, ActivityType
from app.models.lead import Lead
from app.models.showroom_visit import ShowroomVisit
from app.models.user import User
from app.schemas.activity import ActivityListResponse, ActivityWithUser

router = APIRouter()


@router.get("/", response_model=ActivityListResponse)
async def list_activities(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
    lead_id: Optional[UUID] = None,
    user_id: Optional[UUID] = None,
    type: Optional[ActivityType] = None
) -> Any:
    """
    List activity logs with filtering and pagination.
    When lead_id is provided (lead timeline), user must have access to that lead;
    then they see ALL activities/notes on that lead, not just their own.
    """
    query = select(Activity)
    
    # When fetching a specific lead's timeline: verify access, then show all activities on that lead
    if lead_id:
        lead_result = await db.execute(select(Lead).where(Lead.id == lead_id))
        lead = lead_result.scalar_one_or_none()
        if not lead:
            raise HTTPException(status_code=404, detail="Lead not found")
        has_access = await user_can_access_lead(
            db, current_user, lead.dealership_id, lead.assigned_to
        )
        if not has_access:
            # Check if mentioned in any note (mention-only access)
            notes_result = await db.execute(
                select(Activity).where(
                    Activity.lead_id == lead_id,
                    Activity.type == ActivityType.NOTE_ADDED
                )
            )
            for act in notes_result.scalars().all():
                mentioned = (act.meta_data or {}).get("mentioned_user_ids") or []
                if str(current_user.id) in [str(x) for x in mentioned]:
                    has_access = True
                    break
        if not has_access:
            raise HTTPException(status_code=403, detail="Not authorized to view this lead's activity")
        # Has access: filter only by lead_id (show all activities/notes on this lead)
        query = query.where(Activity.lead_id == lead_id)
    else:
        # No lead_id: apply role-based filter (e.g. salesperson sees only their own activities)
        if current_user.role == UserRole.SALESPERSON:
            query = query.where(Activity.user_id == current_user.id)
        elif current_user.role == UserRole.BDC:
            accessible_ids = await get_accessible_dealership_ids(db, current_user)
            if accessible_ids is not None:
                if not accessible_ids:
                    query = query.where(Activity.id.is_(None))
                else:
                    query = query.where(Activity.dealership_id.in_(accessible_ids))
        # Managers and super admin: org-wide — no dealership filter
    
    # Additional filters
    if user_id:
        query = query.where(Activity.user_id == user_id)
    if type:
        query = query.where(Activity.type == type)
        
    # Pagination
    total_query = select(func.count()).select_from(query.subquery())
    total_result = await db.execute(total_query)
    total = total_result.scalar() or 0
    
    query = query.order_by(desc(Activity.created_at))
    query = query.offset((page - 1) * page_size).limit(page_size)
    
    result = await db.execute(query)
    activities = result.scalars().all()
    
    # Batch-fetch all users referenced by activities (avoids N+1 queries)
    user_ids = list({a.user_id for a in activities if a.user_id is not None})
    users_by_id: dict = {}
    if user_ids:
        users_result = await db.execute(select(User).where(User.id.in_(user_ids)))
        for user in users_result.scalars().all():
            users_by_id[user.id] = {
                "id": user.id,
                "email": user.email,
                "first_name": user.first_name,
                "last_name": user.last_name,
                "role": user.role,
                "is_active": user.is_active,
                "dealership_id": user.dealership_id
            }
    
    # Batch-fetch ShowroomVisit notes for historical showroom check-in/check-out activities
    # whose meta_data did not store `notes` at the time they were logged.
    showroom_visit_ids: List[UUID] = []
    for activity in activities:
        meta = activity.meta_data
        if (
            activity.type == ActivityType.STATUS_CHANGED
            and isinstance(meta, dict)
            and meta.get("action") in ("showroom_check_out", "showroom_check_in")
            and not (isinstance(meta.get("notes"), str) and meta["notes"].strip())
            and meta.get("visit_id")
        ):
            try:
                showroom_visit_ids.append(UUID(str(meta["visit_id"])))
            except (ValueError, TypeError):
                pass

    visits_by_id: dict[str, ShowroomVisit] = {}
    if showroom_visit_ids:
        visits_result = await db.execute(
            select(ShowroomVisit).where(ShowroomVisit.id.in_(list(set(showroom_visit_ids))))
        )
        for v in visits_result.scalars().all():
            visits_by_id[str(v.id)] = v

    # Build response with user lookup
    from app.services.azure_storage_service import azure_storage_service
    items: List[dict] = []
    for activity in activities:
        meta = activity.meta_data
        if (
            activity.type == ActivityType.STATUS_CHANGED
            and isinstance(meta, dict)
            and meta.get("action") in ("showroom_check_out", "showroom_check_in")
            and not (isinstance(meta.get("notes"), str) and meta["notes"].strip())
            and meta.get("visit_id")
        ):
            visit = visits_by_id.get(str(meta["visit_id"]))
            if visit and visit.notes:
                raw_notes = visit.notes
                if meta.get("action") == "showroom_check_out":
                    if "Checkout:" in raw_notes:
                        extracted = raw_notes.rsplit("Checkout:", 1)[1].strip()
                    else:
                        extracted = ""
                else:
                    extracted = raw_notes.split("Checkout:", 1)[0].strip()
                if extracted:
                    meta = {**meta, "notes": extracted}
        if isinstance(meta, dict) and isinstance(meta.get("attachments"), list) and meta["attachments"]:
            signed_attachments = []
            for att in meta["attachments"]:
                if isinstance(att, dict) and att.get("blob_path"):
                    signed = dict(att)
                    signed["url"] = azure_storage_service.get_timeline_image_url(str(att["blob_path"]), expiry_hours=24)
                    signed_attachments.append(signed)
                elif isinstance(att, dict):
                    signed_attachments.append(att)
            meta = {**meta, "attachments": signed_attachments}
        activity_data = {
            "id": activity.id,
            "type": activity.type,
            "description": activity.description,
            "user_id": activity.user_id,
            "lead_id": activity.lead_id,
            "dealership_id": activity.dealership_id,
            "parent_id": activity.parent_id,
            "meta_data": meta,
            "created_at": activity.created_at,
            "user": users_by_id.get(activity.user_id) if activity.user_id else None
        }
        items.append(activity_data)
    
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size
    }


@router.get("/lead/{lead_id}", response_model=ActivityListResponse)
async def get_lead_timeline(
    lead_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100)
) -> Any:
    """
    Convenience endpoint for a lead's complete activity timeline.
    """
    return await list_activities(
        db=db,
        current_user=current_user,
        page=page,
        page_size=page_size,
        lead_id=lead_id
    )
