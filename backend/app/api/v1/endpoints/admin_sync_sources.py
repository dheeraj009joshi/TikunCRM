"""
Admin Lead Sync Sources Endpoints (Super Admin only)

Manages lead sync sources (Google Sheets) and campaign mappings.
"""
import logging
from typing import Any, Dict, List, Set
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, func, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api import deps
from app.core.permissions import Permission, UserRole
from app.db.database import get_db
from app.models.lead_sync_source import LeadSyncSource
from app.models.campaign_mapping import CampaignMapping
from app.models.dealership import Dealership
from app.models.user import User
from app.models.lead import Lead
from app.schemas.lead_sync_source import (
    LeadSyncSourceCreate,
    LeadSyncSourceUpdate,
    LeadSyncSourceResponse,
    LeadSyncSourceWithMappings,
    LeadSyncSourceList,
    SheetPreviewResponse,
    SheetPreviewRow,
    ManualSyncResponse,
    SheetPreviewByUrlRequest,
    SheetPreviewByUrlResponse,
    SyncSourceWithMappingsCreate,
    CampaignMappingBrief,
    DealershipBrief,
    UserBrief,
)
from app.schemas.campaign_mapping import (
    CampaignMappingCreate,
    CampaignMappingUpdate,
    CampaignMappingResponse,
    CampaignMappingList,
)

logger = logging.getLogger(__name__)
router = APIRouter()


async def get_lead_counts_by_mapping(
    db: AsyncSession, mapping_ids: Set[UUID]
) -> Dict[UUID, int]:
    """
    Get actual lead counts for campaign mappings by counting leads in the database.
    This replaces the stored counter which can drift from reality.
    """
    if not mapping_ids:
        return {}
    
    count_query = (
        select(Lead.campaign_mapping_id, func.count(Lead.id).label("lead_count"))
        .where(Lead.campaign_mapping_id.in_(mapping_ids))
        .group_by(Lead.campaign_mapping_id)
    )
    
    result = await db.execute(count_query)
    rows = result.fetchall()
    
    return {row[0]: row[1] for row in rows}


def build_source_with_mappings_response(
    source: LeadSyncSource,
    lead_counts: Dict[UUID, int]
) -> LeadSyncSourceWithMappings:
    """
    Build a LeadSyncSourceWithMappings response with dynamic lead counts.
    """
    campaign_mappings_brief = []
    for m in (source.campaign_mappings or []):
        campaign_mappings_brief.append(CampaignMappingBrief(
            id=m.id,
            match_pattern=m.match_pattern,
            match_type=m.match_type,
            display_name=m.display_name,
            targeting_message=m.targeting_message,
            language=(m.language if m.language in ("es", "en") else "es"),
            dealership_id=m.dealership_id,
            dealership=DealershipBrief(id=m.dealership.id, name=m.dealership.name) if m.dealership else None,
            priority=m.priority,
            is_active=m.is_active,
            leads_matched=lead_counts.get(m.id, 0),
        ))
    
    return LeadSyncSourceWithMappings(
        id=source.id,
        name=source.name,
        display_name=source.display_name,
        description=source.description,
        source_type=source.source_type,
        sheet_id=source.sheet_id,
        sheet_gid=source.sheet_gid,
        default_dealership_id=source.default_dealership_id,
        default_campaign_display=source.default_campaign_display,
        sync_interval_minutes=source.sync_interval_minutes,
        is_active=source.is_active,
        last_synced_at=source.last_synced_at,
        last_sync_lead_count=source.last_sync_lead_count,
        total_leads_synced=source.total_leads_synced,
        last_sync_error=source.last_sync_error,
        created_by=source.created_by,
        created_at=source.created_at,
        updated_at=source.updated_at,
        sheet_url=source.sheet_url,
        export_url=source.export_url,
        default_dealership=DealershipBrief(
            id=source.default_dealership.id,
            name=source.default_dealership.name
        ) if source.default_dealership else None,
        creator=UserBrief(
            id=source.creator.id,
            email=source.creator.email,
            first_name=source.creator.first_name,
            last_name=source.creator.last_name
        ) if source.creator else None,
        campaign_mappings=campaign_mappings_brief,
    )


def require_super_admin():
    """Dependency to require super admin role"""
    return deps.require_permission(Permission.CREATE_DEALERSHIP)


# ============================================================================
# LEAD SYNC SOURCE ENDPOINTS
# ============================================================================

@router.get("/", response_model=LeadSyncSourceList)
async def list_sync_sources(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
    skip: int = 0,
    limit: int = 100,
    include_inactive: bool = False,
) -> Any:
    """
    List all lead sync sources (Super Admin only).
    """
    query = select(LeadSyncSource).options(
        selectinload(LeadSyncSource.default_dealership),
        selectinload(LeadSyncSource.creator),
        selectinload(LeadSyncSource.campaign_mappings).selectinload(CampaignMapping.dealership),
    )
    
    if not include_inactive:
        query = query.where(LeadSyncSource.is_active == True)
    
    query = query.order_by(LeadSyncSource.created_at.desc())
    query = query.offset(skip).limit(limit)
    
    result = await db.execute(query)
    sources = result.scalars().all()
    
    # Collect all mapping IDs to get lead counts
    all_mapping_ids: Set[UUID] = set()
    for source in sources:
        for mapping in (source.campaign_mappings or []):
            all_mapping_ids.add(mapping.id)
    
    # Get actual lead counts dynamically
    lead_counts = await get_lead_counts_by_mapping(db, all_mapping_ids)
    
    # Build response with dynamic counts
    items = [build_source_with_mappings_response(source, lead_counts) for source in sources]
    
    # Get total count
    count_query = select(func.count(LeadSyncSource.id))
    if not include_inactive:
        count_query = count_query.where(LeadSyncSource.is_active == True)
    count_result = await db.execute(count_query)
    total = count_result.scalar() or 0
    
    return LeadSyncSourceList(items=items, total=total)


# ============================================================================
# WIZARD ENDPOINTS: Preview Sheet by URL & Batch Create
# ============================================================================

@router.post("/preview-sheet", response_model=SheetPreviewByUrlResponse)
async def preview_sheet_by_url(
    request: SheetPreviewByUrlRequest,
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Preview a Google Sheet by URL BEFORE creating a sync source (Super Admin only).
    Returns total rows, unique campaigns, and sample data.
    """
    try:
        from app.services.google_sheets_sync import fetch_sheet_data_raw
        
        sheet_id = request.sheet_url  # Already extracted by validator
        sheet_gid = request.sheet_gid
        
        # Fetch raw sheet data
        rows = await fetch_sheet_data_raw(sheet_id, sheet_gid)
        
        if not rows:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No data found in sheet. Make sure the sheet is publicly accessible."
            )
        
        # Extract unique campaigns
        unique_campaigns = set()
        sample_rows = []
        
        for idx, row in enumerate(rows[:100]):  # Check first 100 rows for campaigns
            campaign = row.get("campaign_name") or row.get("campaign") or row.get("ad_name") or ""
            if campaign and campaign.strip():
                unique_campaigns.add(campaign.strip())
            
            # Collect sample rows (first 10)
            if idx < 10:
                from app.schemas.lead_sync_source import SheetPreviewRow
                sample_rows.append(SheetPreviewRow(
                    row_number=idx + 2,  # +2 for header row and 0-index
                    full_name=row.get("full_name") or row.get("name") or "",
                    phone=row.get("phone") or row.get("phone_number") or "",
                    email=row.get("email") or "",
                    campaign_name=campaign,
                ))
        
        return SheetPreviewByUrlResponse(
            sheet_id=sheet_id,
            sheet_gid=sheet_gid,
            total_rows=len(rows),
            unique_campaigns=sorted(list(unique_campaigns)),
            sample_rows=sample_rows,
        )
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to preview sheet: {e}")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to fetch sheet: {str(e)}. Make sure the sheet is publicly accessible."
        )


@router.post("/with-mappings", response_model=LeadSyncSourceWithMappings, status_code=status.HTTP_201_CREATED)
async def create_sync_source_with_mappings(
    request: SyncSourceWithMappingsCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Create a sync source AND all campaign mappings in one atomic transaction (Super Admin only).
    This is the wizard endpoint that creates everything at once.
    """
    source_data = request.source
    mappings_data = request.campaign_mappings
    
    # Validate dealership if provided
    if source_data.default_dealership_id:
        dealership_result = await db.execute(
            select(Dealership).where(Dealership.id == source_data.default_dealership_id)
        )
        if not dealership_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Default dealership not found"
            )
    
    # Validate all mapping dealerships
    for mapping in mappings_data:
        if mapping.dealership_id:
            dealership_result = await db.execute(
                select(Dealership).where(Dealership.id == mapping.dealership_id)
            )
            if not dealership_result.scalar_one_or_none():
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Dealership not found for mapping '{mapping.match_pattern}'"
                )
    
    try:
        from app.core.access_scope import get_carvaminos_dealership_id

        source_payload = source_data.model_dump()
        if not source_payload.get("default_dealership_id"):
            source_payload["default_dealership_id"] = await get_carvaminos_dealership_id(db)

        # Create sync source
        source = LeadSyncSource(
            **source_payload,
            created_by=current_user.id,
        )
        db.add(source)
        await db.flush()  # Get source ID before creating mappings
        
        # Create all explicitly provided campaign mappings
        created_mappings: List[CampaignMapping] = []
        for mapping_data in mappings_data:
            mapping = CampaignMapping(
                sync_source_id=source.id,
                match_pattern=mapping_data.match_pattern,
                match_type=mapping_data.match_type or "exact",
                display_name=(mapping_data.display_name or mapping_data.match_pattern).strip(),
                targeting_message=mapping_data.targeting_message,
                language=mapping_data.language or "es",
                dealership_id=mapping_data.dealership_id or source.default_dealership_id,
                priority=mapping_data.priority,
                is_active=mapping_data.is_active,
                is_auto_mapped=True,
                created_by=current_user.id,
            )
            db.add(mapping)
            await db.flush()
            from app.services.campaign_version_service import ensure_current_version
            await ensure_current_version(db, mapping, current_user.id)
            created_mappings.append(mapping)

        # Auto-discover any additional distinct valid campaigns present in the Google Sheet
        try:
            from app.services.google_sheets_sync import (
                fetch_sheet_data,
                auto_discover_campaign_mappings,
            )
            _headers, sheet_rows = await fetch_sheet_data(source.export_url)
            if sheet_rows:
                await auto_discover_campaign_mappings(db, source, sheet_rows, created_mappings)
        except Exception as discover_err:
            logger.warning(
                "Initial campaign auto-discovery skipped for source '%s': %s",
                source.name,
                discover_err,
            )

        await db.commit()
        
        # Reload with relationships
        query = select(LeadSyncSource).where(LeadSyncSource.id == source.id).options(
            selectinload(LeadSyncSource.default_dealership),
            selectinload(LeadSyncSource.creator),
            selectinload(LeadSyncSource.campaign_mappings).selectinload(CampaignMapping.dealership),
        )
        result = await db.execute(query)
        source = result.scalar_one()
        
        logger.info(f"Sync source created with {len(mappings_data)} mappings: {source.name} by {current_user.email}")
        
        # New mappings have 0 leads, but use dynamic counts for consistency
        mapping_ids = {m.id for m in (source.campaign_mappings or [])}
        lead_counts = await get_lead_counts_by_mapping(db, mapping_ids)
        
        return build_source_with_mappings_response(source, lead_counts)
        
    except Exception as e:
        await db.rollback()
        logger.error(f"Failed to create sync source with mappings: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to create sync source: {str(e)}"
        )


@router.get("/{source_id}", response_model=LeadSyncSourceWithMappings)
async def get_sync_source(
    source_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Get a specific sync source with its campaign mappings (Super Admin only).
    """
    query = select(LeadSyncSource).where(LeadSyncSource.id == source_id).options(
        selectinload(LeadSyncSource.default_dealership),
        selectinload(LeadSyncSource.creator),
        selectinload(LeadSyncSource.campaign_mappings).selectinload(CampaignMapping.dealership),
    )
    
    result = await db.execute(query)
    source = result.scalar_one_or_none()
    
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found"
        )
    
    # Get actual lead counts dynamically
    mapping_ids = {m.id for m in (source.campaign_mappings or [])}
    lead_counts = await get_lead_counts_by_mapping(db, mapping_ids)
    
    return build_source_with_mappings_response(source, lead_counts)


@router.post("/", response_model=LeadSyncSourceResponse, status_code=status.HTTP_201_CREATED)
async def create_sync_source(
    *,
    db: AsyncSession = Depends(get_db),
    source_in: LeadSyncSourceCreate,
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Create a new lead sync source (Super Admin only).
    """
    # Validate dealership if provided
    if source_in.default_dealership_id:
        dealership_result = await db.execute(
            select(Dealership).where(Dealership.id == source_in.default_dealership_id)
        )
        if not dealership_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Dealership not found"
            )
    
    from app.core.access_scope import get_carvaminos_dealership_id

    source_payload = source_in.model_dump()
    if not source_payload.get("default_dealership_id"):
        source_payload["default_dealership_id"] = await get_carvaminos_dealership_id(db)

    # Create sync source
    source = LeadSyncSource(
        **source_payload,
        created_by=current_user.id,
    )

    db.add(source)
    await db.flush()

    # Auto-discover all distinct valid campaigns present in the Google Sheet
    try:
        from app.services.google_sheets_sync import (
            fetch_sheet_data,
            auto_discover_campaign_mappings,
        )
        _headers, sheet_rows = await fetch_sheet_data(source.export_url)
        if sheet_rows:
            await auto_discover_campaign_mappings(db, source, sheet_rows, [])
    except Exception as discover_err:
        logger.warning(
            "Initial campaign auto-discovery skipped for source '%s': %s",
            source.name,
            discover_err,
        )

    await db.commit()
    await db.refresh(source)
    
    logger.info(f"Sync source created: {source.name} by {current_user.email}")
    
    return source


@router.put("/{source_id}", response_model=LeadSyncSourceResponse)
async def update_sync_source(
    source_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    source_in: LeadSyncSourceUpdate,
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Update a sync source (Super Admin only).
    """
    query = select(LeadSyncSource).where(LeadSyncSource.id == source_id)
    result = await db.execute(query)
    source = result.scalar_one_or_none()
    
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found"
        )
    
    # Validate dealership if provided
    if source_in.default_dealership_id:
        dealership_result = await db.execute(
            select(Dealership).where(Dealership.id == source_in.default_dealership_id)
        )
        if not dealership_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Dealership not found"
            )
    
    # Update fields
    update_data = source_in.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(source, field, value)
    
    await db.commit()
    await db.refresh(source)
    
    logger.info(f"Sync source updated: {source.name} by {current_user.email}")
    
    return source


@router.delete("/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_sync_source(
    source_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
) -> None:
    """
    Delete a sync source (Super Admin only).
    This will also delete all campaign mappings for this source.
    Leads synced from this source will retain their data but lose the reference.
    """
    query = select(LeadSyncSource).where(LeadSyncSource.id == source_id)
    result = await db.execute(query)
    source = result.scalar_one_or_none()
    
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found"
        )
    
    logger.info(f"Deleting sync source: {source.name} by {current_user.email}")

    # Preserve mapped display names on leads and lead_campaigns before deleting
    # the source and its campaign mappings / versions.
    await db.execute(
        text("""
            UPDATE leads l
            SET meta_data = jsonb_set(
                COALESCE(l.meta_data, '{}'::jsonb),
                '{source_display}',
                to_jsonb(sub.mapped_name)
            )
            FROM (
                SELECT l2.id, COALESCE(cmv.display_name, cm.display_name) AS mapped_name
                FROM leads l2
                LEFT JOIN campaign_mapping_versions cmv ON l2.campaign_version_id = cmv.id
                LEFT JOIN campaign_mappings cm ON l2.campaign_mapping_id = cm.id
                WHERE (
                    l2.sync_source_id = :source_id
                    OR cm.sync_source_id = :source_id
                )
                  AND (l2.meta_data->>'source_display' IS NULL OR l2.meta_data->>'source_display' = '')
                  AND COALESCE(cmv.display_name, cm.display_name) IS NOT NULL
            ) sub
            WHERE l.id = sub.id
        """),
        {"source_id": source.id},
    )

    await db.execute(
        text("""
            UPDATE lead_campaigns lc
            SET campaign_name = LEFT(sub.mapped_name, 255)
            FROM (
                SELECT lc2.id, COALESCE(cmv.display_name, cm.display_name) AS mapped_name
                FROM lead_campaigns lc2
                LEFT JOIN campaign_mapping_versions cmv ON lc2.campaign_version_id = cmv.id
                LEFT JOIN campaign_mappings cm ON lc2.campaign_mapping_id = cm.id
                WHERE (
                    lc2.sync_source_id = :source_id
                    OR cm.sync_source_id = :source_id
                )
                  AND COALESCE(cmv.display_name, cm.display_name) IS NOT NULL
                  AND lc2.campaign_name IS DISTINCT FROM LEFT(COALESCE(cmv.display_name, cm.display_name), 255)
            ) sub
            WHERE lc.id = sub.id
        """),
        {"source_id": source.id},
    )

    # Detach FKs cleanly before cascade-deleting campaign_mappings & versions
    await db.execute(
        text("""
            UPDATE leads
            SET campaign_version_id = NULL,
                campaign_mapping_id = NULL,
                sync_source_id = NULL
            WHERE sync_source_id = :source_id
               OR campaign_mapping_id IN (
                   SELECT id FROM campaign_mappings WHERE sync_source_id = :source_id
               )
               OR campaign_version_id IN (
                   SELECT cmv.id
                   FROM campaign_mapping_versions cmv
                   JOIN campaign_mappings cm ON cmv.campaign_mapping_id = cm.id
                   WHERE cm.sync_source_id = :source_id
               )
        """),
        {"source_id": source.id},
    )
    await db.execute(
        text("""
            UPDATE lead_campaigns
            SET campaign_version_id = NULL,
                campaign_mapping_id = NULL,
                sync_source_id = NULL
            WHERE sync_source_id = :source_id
               OR campaign_mapping_id IN (
                   SELECT id FROM campaign_mappings WHERE sync_source_id = :source_id
               )
               OR campaign_version_id IN (
                   SELECT cmv.id
                   FROM campaign_mapping_versions cmv
                   JOIN campaign_mappings cm ON cmv.campaign_mapping_id = cm.id
                   WHERE cm.sync_source_id = :source_id
               )
        """),
        {"source_id": source.id},
    )

    await db.delete(source)
    await db.commit()


@router.post("/{source_id}/sync", response_model=ManualSyncResponse)
async def trigger_manual_sync(
    source_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Trigger a manual sync for a specific source (Super Admin only).
    """
    import time
    
    query = select(LeadSyncSource).where(LeadSyncSource.id == source_id)
    result = await db.execute(query)
    source = result.scalar_one_or_none()
    
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found"
        )
    
    if not source.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot sync inactive source"
        )
    
    start_time = time.time()
    source_id = source.id
    source_name = source.name

    try:
        from app.services.google_sheets_sync import sync_leads_from_source
        sync_result = await sync_leads_from_source(source_id)

        duration = time.time() - start_time

        logger.info(f"Manual sync completed for {source_name}: {sync_result}")

        return ManualSyncResponse(
            source_id=source_id,
            source_name=source_name,
            leads_synced=sync_result.get("new_leads", 0),
            leads_updated=sync_result.get("updated_leads", 0),
            leads_skipped=sync_result.get("skipped_leads", 0),
            errors=sync_result.get("errors", []),
            sync_duration_seconds=round(duration, 2),
        )
    except Exception as e:
        logger.error(f"Manual sync failed for {source_name}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Sync failed: {str(e)}"
        )


@router.get("/{source_id}/preview", response_model=SheetPreviewResponse)
async def preview_sheet_data(
    source_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
    limit: int = 10,
) -> Any:
    """
    Preview data from a sync source sheet (Super Admin only).
    Shows sample rows and lists unique/unmapped campaigns.
    """
    query = select(LeadSyncSource).where(LeadSyncSource.id == source_id).options(
        selectinload(LeadSyncSource.campaign_mappings)
    )
    result = await db.execute(query)
    source = result.scalar_one_or_none()
    
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found"
        )
    
    try:
        from app.services.google_sheets_sync import fetch_sheet_preview
        preview_data = await fetch_sheet_preview(source, limit=limit)
        
        return SheetPreviewResponse(
            source_id=source.id,
            source_name=source.name,
            total_rows=preview_data.get("total_rows", 0),
            sample_rows=preview_data.get("sample_rows", []),
            unique_campaigns=preview_data.get("unique_campaigns", []),
            unmapped_campaigns=preview_data.get("unmapped_campaigns", []),
        )
    except Exception as e:
        logger.error(f"Preview failed for {source.name}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Preview failed: {str(e)}"
        )


# ============================================================================
# CAMPAIGN MAPPING ENDPOINTS (nested under sync source)
# ============================================================================

@router.get("/{source_id}/campaigns", response_model=CampaignMappingList)
async def list_campaign_mappings(
    source_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
    include_inactive: bool = False,
) -> Any:
    """
    List all campaign mappings for a sync source (Super Admin only).
    """
    # Verify source exists
    source_result = await db.execute(
        select(LeadSyncSource).where(LeadSyncSource.id == source_id)
    )
    if not source_result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found"
        )
    
    query = select(CampaignMapping).where(
        CampaignMapping.sync_source_id == source_id
    ).options(
        selectinload(CampaignMapping.dealership),
        selectinload(CampaignMapping.creator),
        selectinload(CampaignMapping.updater),
        selectinload(CampaignMapping.sync_source),
    )
    
    if not include_inactive:
        query = query.where(CampaignMapping.is_active == True)
    
    query = query.order_by(CampaignMapping.priority.asc())
    
    result = await db.execute(query)
    mappings = result.scalars().all()
    
    # Get actual lead counts dynamically
    mapping_ids = {m.id for m in mappings}
    lead_counts = await get_lead_counts_by_mapping(db, mapping_ids)
    
    # Build response with dynamic counts
    from app.schemas.campaign_mapping import CampaignMappingResponse, DealershipBrief as CMDealershipBrief, UserBrief as CMUserBrief, SyncSourceBrief
    
    items = []
    for m in mappings:
        items.append(CampaignMappingResponse(
            id=m.id,
            sync_source_id=m.sync_source_id,
            match_pattern=m.match_pattern,
            match_type=m.match_type,
            display_name=m.display_name,
            targeting_message=m.targeting_message,
            language=(m.language if m.language in ("es", "en") else "es"),
            dealership_id=m.dealership_id,
            priority=m.priority,
            is_active=m.is_active,
            leads_matched=lead_counts.get(m.id, 0),
            created_by=m.created_by,
            updated_by=m.updated_by,
            created_at=m.created_at,
            updated_at=m.updated_at,
            dealership=CMDealershipBrief(id=m.dealership.id, name=m.dealership.name) if m.dealership else None,
            creator=CMUserBrief(id=m.creator.id, email=m.creator.email, first_name=m.creator.first_name, last_name=m.creator.last_name) if m.creator else None,
            updater=CMUserBrief(id=m.updater.id, email=m.updater.email, first_name=m.updater.first_name, last_name=m.updater.last_name) if m.updater else None,
            sync_source=SyncSourceBrief(id=m.sync_source.id, name=m.sync_source.name, display_name=m.sync_source.display_name) if m.sync_source else None,
        ))
    
    return CampaignMappingList(items=items, total=len(items))


@router.post("/{source_id}/campaigns", response_model=CampaignMappingResponse, status_code=status.HTTP_201_CREATED)
async def create_campaign_mapping(
    source_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    mapping_in: CampaignMappingCreate,
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Manually add a campaign mapping under a sync source (Super Admin only).
    The campaign is immediately visible in Campaigns & Analytics, and when leads
    matching its pattern arrive in the Google Sheet, sync links them here
    without creating a duplicate campaign.
    """
    from app.core.access_scope import get_carvaminos_dealership_id
    from app.core.timezone import utc_now
    from app.services.campaign_version_service import ensure_current_version

    source = (
        await db.execute(select(LeadSyncSource).where(LeadSyncSource.id == source_id))
    ).scalar_one_or_none()
    if not source:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Sync source not found",
        )

    pattern = (mapping_in.match_pattern or "").strip()
    display_name = (mapping_in.display_name or "").strip()
    if not pattern or not display_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Match pattern and display name are required",
        )

    # Prevent duplicate patterns (case-insensitive) for this sync source
    existing = (
        await db.execute(
            select(CampaignMapping).where(
                CampaignMapping.sync_source_id == source_id,
                func.lower(func.trim(CampaignMapping.match_pattern)) == pattern.lower(),
            )
        )
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"A campaign matching '{pattern}' already exists for this source ('{existing.display_name}')",
        )

    # Resolve dealership: explicit -> source default -> Carvamonos
    resolved_dealership_id = mapping_in.dealership_id
    if resolved_dealership_id is not None:
        dl = (
            await db.execute(select(Dealership).where(Dealership.id == resolved_dealership_id))
        ).scalar_one_or_none()
        if not dl:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Dealership not found",
            )
    else:
        resolved_dealership_id = source.default_dealership_id or await get_carvaminos_dealership_id(db)

    mapping = CampaignMapping(
        sync_source_id=source_id,
        match_pattern=pattern,
        match_type=mapping_in.match_type or "exact",
        display_name=display_name,
        targeting_message=(mapping_in.targeting_message or "").strip() or None,
        language=(mapping_in.language if mapping_in.language in ("es", "en") else "es"),
        dealership_id=resolved_dealership_id,
        priority=mapping_in.priority if mapping_in.priority is not None else 100,
        is_active=mapping_in.is_active if mapping_in.is_active is not None else True,
        is_auto_mapped=False,
        started_at=utc_now(),
        created_by=current_user.id,
        updated_by=current_user.id,
    )
    db.add(mapping)
    await db.flush()
    await ensure_current_version(db, mapping, current_user.id)
    await db.commit()
    await db.refresh(mapping, ["dealership", "creator", "updater", "sync_source"])

    logger.info(
        "Manual campaign mapping created: '%s' -> '%s' on source '%s' by %s",
        mapping.match_pattern,
        mapping.display_name,
        source.name,
        current_user.email,
    )

    from app.schemas.campaign_mapping import (
        CampaignMappingResponse,
        DealershipBrief as CMDealershipBrief,
        UserBrief as CMUserBrief,
        SyncSourceBrief,
    )

    return CampaignMappingResponse(
        id=mapping.id,
        sync_source_id=mapping.sync_source_id,
        match_pattern=mapping.match_pattern,
        match_type=mapping.match_type,
        display_name=mapping.display_name,
        targeting_message=mapping.targeting_message,
        language=(mapping.language if mapping.language in ("es", "en") else "es"),
        dealership_id=mapping.dealership_id,
        priority=mapping.priority,
        is_active=mapping.is_active,
        leads_matched=0,
        created_by=mapping.created_by,
        updated_by=mapping.updated_by,
        created_at=mapping.created_at,
        updated_at=mapping.updated_at,
        dealership=CMDealershipBrief(id=mapping.dealership.id, name=mapping.dealership.name) if mapping.dealership else None,
        creator=CMUserBrief(id=mapping.creator.id, email=mapping.creator.email, first_name=mapping.creator.first_name, last_name=mapping.creator.last_name) if mapping.creator else None,
        updater=CMUserBrief(id=mapping.updater.id, email=mapping.updater.email, first_name=mapping.updater.first_name, last_name=mapping.updater.last_name) if mapping.updater else None,
        sync_source=SyncSourceBrief(id=mapping.sync_source.id, name=mapping.sync_source.name, display_name=mapping.sync_source.display_name) if mapping.sync_source else None,
    )


@router.put("/{source_id}/campaigns/{mapping_id}", response_model=CampaignMappingResponse)
async def update_campaign_mapping(
    source_id: UUID,
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    mapping_in: CampaignMappingUpdate,
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Update a campaign mapping (Super Admin only - full update).
    """
    query = select(CampaignMapping).where(
        CampaignMapping.id == mapping_id,
        CampaignMapping.sync_source_id == source_id,
    ).options(
        selectinload(CampaignMapping.dealership),
    )
    
    result = await db.execute(query)
    mapping = result.scalar_one_or_none()
    
    if not mapping:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Campaign mapping not found"
        )
    
    # Check for duplicate pattern if pattern is being changed
    if mapping_in.match_pattern and mapping_in.match_pattern != mapping.match_pattern:
        existing_result = await db.execute(
            select(CampaignMapping).where(
                CampaignMapping.sync_source_id == source_id,
                CampaignMapping.match_pattern == mapping_in.match_pattern,
                CampaignMapping.id != mapping_id,
            )
        )
        if existing_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A mapping with this pattern already exists for this source"
            )
    
    # Validate dealership if provided
    if mapping_in.dealership_id:
        dealership_result = await db.execute(
            select(Dealership).where(Dealership.id == mapping_in.dealership_id)
        )
        if not dealership_result.scalar_one_or_none():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Dealership not found"
            )
    
    # Update fields
    update_data = mapping_in.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(mapping, field, value)
    
    mapping.updated_by = current_user.id
    if "display_name" in update_data or "targeting_message" in update_data:
        from app.services.campaign_version_service import ensure_current_version
        await ensure_current_version(db, mapping, current_user.id)
    
    await db.commit()
    await db.refresh(mapping)
    
    # Load relationships for response
    await db.refresh(mapping, ['dealership', 'creator', 'updater', 'sync_source'])
    
    logger.info(f"Campaign mapping updated: '{mapping.match_pattern}' by {current_user.email}")
    
    # Get actual lead count dynamically
    lead_counts = await get_lead_counts_by_mapping(db, {mapping.id})
    
    from app.schemas.campaign_mapping import CampaignMappingResponse, DealershipBrief as CMDealershipBrief, UserBrief as CMUserBrief, SyncSourceBrief
    
    return CampaignMappingResponse(
        id=mapping.id,
        sync_source_id=mapping.sync_source_id,
        match_pattern=mapping.match_pattern,
        match_type=mapping.match_type,
        display_name=mapping.display_name,
        targeting_message=mapping.targeting_message,
        language=(mapping.language if mapping.language in ("es", "en") else "es"),
        dealership_id=mapping.dealership_id,
        priority=mapping.priority,
        is_active=mapping.is_active,
        leads_matched=lead_counts.get(mapping.id, 0),
        created_by=mapping.created_by,
        updated_by=mapping.updated_by,
        created_at=mapping.created_at,
        updated_at=mapping.updated_at,
        dealership=CMDealershipBrief(id=mapping.dealership.id, name=mapping.dealership.name) if mapping.dealership else None,
        creator=CMUserBrief(id=mapping.creator.id, email=mapping.creator.email, first_name=mapping.creator.first_name, last_name=mapping.creator.last_name) if mapping.creator else None,
        updater=CMUserBrief(id=mapping.updater.id, email=mapping.updater.email, first_name=mapping.updater.first_name, last_name=mapping.updater.last_name) if mapping.updater else None,
        sync_source=SyncSourceBrief(id=mapping.sync_source.id, name=mapping.sync_source.name, display_name=mapping.sync_source.display_name) if mapping.sync_source else None,
    )


@router.delete("/{source_id}/campaigns/{mapping_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_campaign_mapping(
    source_id: UUID,
    mapping_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
) -> None:
    """
    Manual campaign deletion is disabled: toggle the campaign Inactive instead
    so historical attribution and analytics remain intact.
    """
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Campaigns cannot be deleted. Toggle the campaign to Inactive instead.",
    )


# ============================================================================
# DEALERSHIPS HELPER ENDPOINT
# ============================================================================

@router.get("/dealerships/list", response_model=List[dict])
async def list_dealerships_for_dropdown(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_super_admin()),
) -> Any:
    """
    Get list of active dealerships for dropdown selection (Super Admin only).
    """
    result = await db.execute(
        select(Dealership).where(Dealership.is_active == True).order_by(Dealership.name)
    )
    dealerships = result.scalars().all()
    
    return [{"id": str(d.id), "name": d.name} for d in dealerships]
