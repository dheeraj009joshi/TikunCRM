"""
Campaign Mappings Endpoints (Manager / BDC / Super Admin)

Allows managers, BDC agents, and super admins to view and edit display names
and targeting messages for campaign mappings assigned to their organization.
"""
import logging
from typing import Any, Dict, List, Set
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, or_, func, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api import deps
from app.core.permissions import UserRole
from app.core.access_scope import resolve_user_dealership_id
from app.db.database import get_db
from app.models.campaign_mapping import CampaignMapping
from app.models.lead import Lead
from app.models.lead_sync_source import LeadSyncSource
from app.models.dealership import Dealership
from app.models.user import User
from app.models.campaign_mapping_version import CampaignMappingVersion
from app.schemas.campaign_mapping import (
    ApplyCampaignVersionResponse,
    CampaignMappingDisplayNameUpdate,
    CampaignMappingForDealership,
    CampaignMappingVersionBrief,
    CampaignWhatsAppTemplateUpdate,
    DealershipCampaignMappingList,
    WhatsAppTemplateBrief,
)
from app.services.campaign_version_service import ensure_current_version
from app.models.whatsapp_template import WhatsAppTemplate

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


def get_campaign_mapping_editor():
    """
    Manager (dealership admin/owner), Super Admin, or BDC can view/edit
    display names and targeting messages.
    """
    async def _check_role(
        current_user: User = Depends(deps.get_current_active_user),
    ) -> User:
        allowed_roles = {
            UserRole.SUPER_ADMIN,
            UserRole.DEALERSHIP_OWNER,
            UserRole.DEALERSHIP_ADMIN,
            UserRole.BDC,
        }
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only managers, BDC agents, or super admins can access campaign mappings",
            )
        return current_user
    
    return _check_role


async def _assert_can_edit_mapping(
    db: AsyncSession,
    current_user: User,
    mapping: CampaignMapping,
) -> None:
    """Super Admin: any. Others: mapping must belong to their org dealership."""
    if current_user.role == UserRole.SUPER_ADMIN:
        return

    org_id = await resolve_user_dealership_id(db, current_user)
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User is not assigned to a dealership",
        )

    mapping_dealership_id = mapping.dealership_id
    if mapping_dealership_id is None and mapping.sync_source:
        mapping_dealership_id = mapping.sync_source.default_dealership_id

    if mapping_dealership_id != org_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only edit mappings assigned to your organization",
        )


def _build_mapping_response(
    m: CampaignMapping,
    lead_count: int,
) -> CampaignMappingForDealership:
    """Build a CampaignMappingForDealership response with WhatsApp template info."""
    wa_template_brief = None
    if m.whatsapp_template:
        wa_template_brief = WhatsAppTemplateBrief(
            id=m.whatsapp_template.id,
            content_sid=m.whatsapp_template.content_sid,
            name=m.whatsapp_template.name,
            variable_names=m.whatsapp_template.variable_names or [],
        )
    
    versions = sorted(
        list(getattr(m, "versions", None) or []),
        key=lambda version: version.created_at,
        reverse=True,
    )
    current_id = versions[0].id if versions else None
    return CampaignMappingForDealership(
        id=m.id,
        sync_source_id=m.sync_source_id,
        sync_source_name=(
            (m.sync_source.display_name or m.sync_source.name)
            if m.sync_source else "Unknown"
        ),
        match_pattern=m.match_pattern,
        match_type=m.match_type,
        display_name=m.display_name,
        targeting_message=m.targeting_message,
        language=(m.language if m.language in ("es", "en") else "es"),
        is_active=m.is_active,
        leads_matched=lead_count,
        updated_at=m.updated_at,
        whatsapp_template_id=m.whatsapp_template_id,
        whatsapp_template=wa_template_brief,
        whatsapp_auto_send=m.whatsapp_auto_send,
        versions=[
            CampaignMappingVersionBrief(
                id=version.id,
                display_name=version.display_name,
                targeting_message=version.targeting_message,
                created_at=version.created_at,
                is_current=version.id == current_id,
            )
            for version in versions
        ],
    )


@router.get("/", response_model=DealershipCampaignMappingList)
async def list_my_campaign_mappings(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_mapping_editor()),
) -> Any:
    """
    List campaign mappings for the current user's organization.
    
    - Super Admin: sees all mappings across all dealerships
    - Manager / BDC: sees mappings for their org (Carvaminos)
    """
    if current_user.role == UserRole.SUPER_ADMIN:
        # Super admin sees all mappings
        query = (
            select(CampaignMapping)
            .join(LeadSyncSource, CampaignMapping.sync_source_id == LeadSyncSource.id)
            .where(
                CampaignMapping.is_active == True,
                LeadSyncSource.is_active == True,
            )
            .options(
                selectinload(CampaignMapping.sync_source),
                selectinload(CampaignMapping.dealership),
                selectinload(CampaignMapping.whatsapp_template),
                selectinload(CampaignMapping.versions),
            )
            .order_by(CampaignMapping.sync_source_id, CampaignMapping.priority)
        )
        
        result = await db.execute(query)
        mappings = result.scalars().all()
        
        # Get actual lead counts dynamically
        mapping_ids = {m.id for m in mappings}
        lead_counts = await get_lead_counts_by_mapping(db, mapping_ids)
        
        items = [_build_mapping_response(m, lead_counts.get(m.id, 0)) for m in mappings]
        
        return DealershipCampaignMappingList(
            dealership_id=UUID("00000000-0000-0000-0000-000000000000"),
            dealership_name="All Dealerships",
            items=items,
            total=len(items),
        )
    
    org_id = await resolve_user_dealership_id(db, current_user)
    if not org_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User is not assigned to a dealership",
        )
    
    # Get dealership info
    dealership_result = await db.execute(
        select(Dealership).where(Dealership.id == org_id)
    )
    dealership = dealership_result.scalar_one_or_none()
    if not dealership:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Dealership not found"
        )
    
    # Get mappings where:
    # 1. campaign_mapping.dealership_id matches user's dealership, OR
    # 2. sync_source.default_dealership_id matches and mapping has no dealership override
    query = select(CampaignMapping).join(
        LeadSyncSource, CampaignMapping.sync_source_id == LeadSyncSource.id
    ).where(
        CampaignMapping.is_active == True,
        LeadSyncSource.is_active == True,
        or_(
            CampaignMapping.dealership_id == org_id,
            # Mapping inherits from sync source
            (CampaignMapping.dealership_id.is_(None)) & 
            (LeadSyncSource.default_dealership_id == org_id)
        )
    ).options(
        selectinload(CampaignMapping.sync_source),
        selectinload(CampaignMapping.whatsapp_template),
        selectinload(CampaignMapping.versions),
    ).order_by(CampaignMapping.sync_source_id, CampaignMapping.priority)
    
    result = await db.execute(query)
    mappings = result.scalars().all()
    
    # Get actual lead counts dynamically
    mapping_ids = {m.id for m in mappings}
    lead_counts = await get_lead_counts_by_mapping(db, mapping_ids)
    
    items = [_build_mapping_response(m, lead_counts.get(m.id, 0)) for m in mappings]
    
    return DealershipCampaignMappingList(
        dealership_id=dealership.id,
        dealership_name=dealership.name,
        items=items,
        total=len(items),
    )


@router.put("/{mapping_id}/display-name", response_model=CampaignMappingForDealership)
async def update_campaign_display_name(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    update_in: CampaignMappingDisplayNameUpdate,
    current_user: User = Depends(get_campaign_mapping_editor()),
) -> Any:
    """
    Update display name and targeting message for a campaign mapping.
    
    - Super Admin: can update any mapping
    - Manager / BDC: can update mappings for their organization
    """
    # Get the mapping with its sync source and whatsapp template
    query = select(CampaignMapping).where(
        CampaignMapping.id == mapping_id
    ).options(
        selectinload(CampaignMapping.sync_source),
        selectinload(CampaignMapping.whatsapp_template),
        selectinload(CampaignMapping.versions),
    )
    
    result = await db.execute(query)
    mapping = result.scalar_one_or_none()
    
    if not mapping:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Campaign mapping not found"
        )
    
    await _assert_can_edit_mapping(db, current_user, mapping)
    
    old_display_name = mapping.display_name
    old_targeting = mapping.targeting_message
    mapping.display_name = update_in.display_name
    # Apply targeting_message when sent (including empty string to clear)
    if "targeting_message" in update_in.model_fields_set:
        mapping.targeting_message = (update_in.targeting_message or "").strip() or None
    if "language" in update_in.model_fields_set and update_in.language:
        mapping.language = update_in.language
    mapping.updated_by = current_user.id
    # New version is for leads that arrive after this save. Past leads keep theirs.
    await ensure_current_version(db, mapping, current_user.id)
    
    await db.commit()
    await db.refresh(mapping)
    await db.refresh(mapping, attribute_names=["versions"])
    
    logger.info(
        f"Campaign mapping updated: display '{old_display_name}' -> '{mapping.display_name}', "
        f"targeting '{old_targeting}' -> '{mapping.targeting_message}' "
        f"by {current_user.email} (role: {current_user.role})"
    )
    
    # Get actual lead count dynamically
    lead_counts = await get_lead_counts_by_mapping(db, {mapping.id})
    
    return _build_mapping_response(mapping, lead_counts.get(mapping.id, 0))


@router.post(
    "/{mapping_id}/versions/{version_id}/apply",
    response_model=ApplyCampaignVersionResponse,
)
async def apply_campaign_version_to_past_leads(
    mapping_id: UUID,
    version_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_mapping_editor()),
) -> Any:
    """
    Point every lead already matched to this campaign at a saved name and message.
    Leads that arrive later still use the current name.
    """
    mapping = (
        await db.execute(
            select(CampaignMapping)
            .where(CampaignMapping.id == mapping_id)
            .options(selectinload(CampaignMapping.sync_source))
        )
    ).scalar_one_or_none()
    if not mapping:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign mapping not found")

    await _assert_can_edit_mapping(db, current_user, mapping)

    version = (
        await db.execute(
            select(CampaignMappingVersion).where(
                CampaignMappingVersion.id == version_id,
                CampaignMappingVersion.campaign_mapping_id == mapping_id,
            )
        )
    ).scalar_one_or_none()
    if not version:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved name not found")

    lead_result = await db.execute(
        text(
            """
            UPDATE leads
            SET campaign_version_id = :version_id,
                meta_data = jsonb_set(
                    COALESCE(meta_data, '{}'::jsonb),
                    '{source_display}',
                    to_jsonb(CAST(:display_name AS text)),
                    true
                )
            WHERE campaign_mapping_id = :mapping_id
            """
        ),
        {
            "version_id": version.id,
            "display_name": version.display_name,
            "mapping_id": mapping.id,
        },
    )
    await db.execute(
        text(
            """
            UPDATE lead_campaigns
            SET campaign_version_id = :version_id
            WHERE campaign_mapping_id = :mapping_id
            """
        ),
        {"version_id": version.id, "mapping_id": mapping.id},
    )
    await db.commit()

    logger.info(
        "Applied campaign version %s (%s) to %s past leads by %s",
        version.id,
        version.display_name,
        lead_result.rowcount,
        current_user.email,
    )
    return ApplyCampaignVersionResponse(
        updated_leads=lead_result.rowcount or 0,
        display_name=version.display_name,
        targeting_message=version.targeting_message,
    )


@router.get("/{mapping_id}", response_model=CampaignMappingForDealership)
async def get_campaign_mapping(
    mapping_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_campaign_mapping_editor()),
) -> Any:
    """
    Get a specific campaign mapping.
    """
    query = select(CampaignMapping).where(
        CampaignMapping.id == mapping_id
    ).options(
        selectinload(CampaignMapping.sync_source),
        selectinload(CampaignMapping.whatsapp_template),
        selectinload(CampaignMapping.versions),
    )
    
    result = await db.execute(query)
    mapping = result.scalar_one_or_none()
    
    if not mapping:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Campaign mapping not found"
        )
    
    await _assert_can_edit_mapping(db, current_user, mapping)
    
    # Get actual lead count dynamically
    lead_counts = await get_lead_counts_by_mapping(db, {mapping.id})
    
    return _build_mapping_response(mapping, lead_counts.get(mapping.id, 0))


@router.patch("/{mapping_id}/whatsapp-template", response_model=CampaignMappingForDealership)
async def update_campaign_whatsapp_template(
    mapping_id: UUID,
    *,
    db: AsyncSession = Depends(get_db),
    update_in: CampaignWhatsAppTemplateUpdate,
    current_user: User = Depends(get_campaign_mapping_editor()),
) -> Any:
    """
    Update WhatsApp template assignment for a campaign mapping.
    
    - Super Admin: can update any mapping
    - Dealership Owner/Admin: can only update mappings assigned to their dealership
    
    Set whatsapp_template_id to null to remove template assignment.
    Set whatsapp_auto_send to true to auto-send template when new leads match this campaign.
    """
    # Get the mapping with its sync source
    query = select(CampaignMapping).where(
        CampaignMapping.id == mapping_id
    ).options(
        selectinload(CampaignMapping.sync_source),
        selectinload(CampaignMapping.whatsapp_template),
        selectinload(CampaignMapping.versions),
    )
    
    result = await db.execute(query)
    mapping = result.scalar_one_or_none()
    
    if not mapping:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Campaign mapping not found"
        )
    
    await _assert_can_edit_mapping(db, current_user, mapping)
    
    # Validate template exists and is accessible if provided
    if update_in.whatsapp_template_id is not None:
        template_result = await db.execute(
            select(WhatsAppTemplate).where(WhatsAppTemplate.id == update_in.whatsapp_template_id)
        )
        template = template_result.scalar_one_or_none()
        
        if not template:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="WhatsApp template not found"
            )
        
        # Check template is accessible (global or same dealership)
        if template.dealership_id is not None:
            effective_dealership = mapping.dealership_id
            if effective_dealership is None and mapping.sync_source:
                effective_dealership = mapping.sync_source.default_dealership_id
            
            if template.dealership_id != effective_dealership:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Cannot use a template from another dealership"
                )
    
    # Update fields
    old_template_id = mapping.whatsapp_template_id
    old_auto_send = mapping.whatsapp_auto_send
    
    mapping.whatsapp_template_id = update_in.whatsapp_template_id
    mapping.whatsapp_auto_send = update_in.whatsapp_auto_send
    mapping.updated_by = current_user.id
    
    await db.commit()
    
    # Reload with template relationship
    await db.refresh(mapping)
    query = select(CampaignMapping).where(
        CampaignMapping.id == mapping_id
    ).options(
        selectinload(CampaignMapping.sync_source),
        selectinload(CampaignMapping.whatsapp_template),
        selectinload(CampaignMapping.versions),
    )
    result = await db.execute(query)
    mapping = result.scalar_one()
    
    logger.info(
        f"Campaign WhatsApp template updated: mapping={mapping_id} "
        f"template={old_template_id}->{mapping.whatsapp_template_id} "
        f"auto_send={old_auto_send}->{mapping.whatsapp_auto_send} "
        f"by {current_user.email}"
    )
    
    # Get actual lead count dynamically
    lead_counts = await get_lead_counts_by_mapping(db, {mapping.id})
    
    return _build_mapping_response(mapping, lead_counts.get(mapping.id, 0))
