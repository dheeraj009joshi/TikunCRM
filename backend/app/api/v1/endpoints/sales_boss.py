"""Sales Boss coaching, playground, and playbook APIs."""
from typing import Any, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.core.permissions import UserRole
from app.db.database import get_db
from app.models.user import User
from app.schemas.sales_boss import (
    SalesBossCorrectionRequest,
    SalesBossOverview,
    SalesBossPlaybookResponse,
    SalesBossPlaybookUpdate,
    SalesBossPlaygroundCreate,
    SalesBossPlaygroundMessageIn,
    SalesBossPlaygroundSessionOut,
    SalesBossProposalOut,
    SalesBossReviewBrief,
    SalesBossReviewDetail,
)
from app.services.sales_boss_service import SalesBossService, is_manager

router = APIRouter()


def _require_manager(user: User) -> None:
    if not is_manager(user):
        raise HTTPException(status_code=403, detail="Manager role required")


@router.get("/overview", response_model=SalesBossOverview)
async def sales_boss_overview(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    return await SalesBossService.overview(db, current_user)


@router.get("/reviews", response_model=List[SalesBossReviewBrief])
async def list_reviews(
    mine: bool = Query(False),
    lead_id: Optional[UUID] = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    reviews = await SalesBossService.list_reviews(db, current_user, mine=mine, lead_id=lead_id)
    return [await SalesBossService.to_brief(db, review) for review in reviews]


@router.get("/reviews/{review_id}", response_model=SalesBossReviewDetail)
async def get_review(
    review_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    review = await SalesBossService.get_review(db, current_user, review_id)
    if not review:
        raise HTTPException(status_code=404, detail="Review not found")
    return await SalesBossService.to_detail(db, review)


@router.post("/reviews/{review_id}/ack", response_model=SalesBossReviewDetail)
async def acknowledge_review(
    review_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    review = await SalesBossService.acknowledge(db, current_user, review_id)
    if not review:
        raise HTTPException(status_code=404, detail="Review not found")
    return await SalesBossService.to_detail(db, review)


@router.post("/reviews/{review_id}/correct", response_model=SalesBossProposalOut)
async def correct_review(
    review_id: UUID,
    body: SalesBossCorrectionRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    proposal = await SalesBossService.correct(db, current_user, review_id, body.note)
    if not proposal:
        raise HTTPException(status_code=404, detail="Review not found")
    playbook = await SalesBossService.get_or_seed_playbook(db, proposal.dealership_id, current_user.id)
    return {
        "id": proposal.id,
        "status": proposal.status,
        "reason": proposal.reason,
        "proposed_instructions": proposal.proposed_instructions,
        "proposed_examples": proposal.proposed_examples or [],
        "review_id": proposal.review_id,
        "session_id": proposal.session_id,
        "created_at": proposal.created_at,
        "current_instructions": playbook.instructions,
        "current_version": playbook.version,
    }


@router.get("/leads/{lead_id}/reviews", response_model=List[SalesBossReviewDetail])
async def lead_reviews(
    lead_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    reviews = await SalesBossService.list_reviews(db, current_user, lead_id=lead_id, limit=20)
    if not is_manager(current_user):
        reviews = [r for r in reviews if r.agent_id == current_user.id or r.lead_id == lead_id]
    return [await SalesBossService.to_detail(db, review) for review in reviews]


@router.get("/playbook", response_model=SalesBossPlaybookResponse)
async def get_playbook(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.get_current_active_user),
) -> Any:
    dealership_id = await SalesBossService.dealership_id_for(db, current_user)
    return await SalesBossService.get_or_seed_playbook(db, dealership_id, current_user.id)


@router.put("/playbook", response_model=SalesBossPlaybookResponse)
async def update_playbook(
    body: SalesBossPlaybookUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    dealership_id = await SalesBossService.dealership_id_for(db, current_user)
    return await SalesBossService.apply_playbook(
        db, current_user, dealership_id, body.instructions, body.examples, source="manager_edit"
    )


@router.get("/proposals", response_model=List[SalesBossProposalOut])
async def list_proposals(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    dealership_id = await SalesBossService.dealership_id_for(db, current_user)
    playbook = await SalesBossService.get_or_seed_playbook(db, dealership_id, current_user.id)
    proposals = await SalesBossService.list_proposals(db, dealership_id)
    return [
        {
            "id": p.id,
            "status": p.status,
            "reason": p.reason,
            "proposed_instructions": p.proposed_instructions,
            "proposed_examples": p.proposed_examples or [],
            "review_id": p.review_id,
            "session_id": p.session_id,
            "created_at": p.created_at,
            "current_instructions": playbook.instructions,
            "current_version": playbook.version,
        }
        for p in proposals
    ]


@router.post("/proposals/{proposal_id}/approve", response_model=SalesBossProposalOut)
async def approve_proposal(
    proposal_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    proposal = await SalesBossService.decide_proposal(db, current_user, proposal_id, True)
    if not proposal:
        raise HTTPException(status_code=404, detail="Proposal not found")
    return {
        "id": proposal.id,
        "status": proposal.status,
        "reason": proposal.reason,
        "proposed_instructions": proposal.proposed_instructions,
        "proposed_examples": proposal.proposed_examples or [],
        "review_id": proposal.review_id,
        "session_id": proposal.session_id,
        "created_at": proposal.created_at,
    }


@router.post("/proposals/{proposal_id}/reject", response_model=SalesBossProposalOut)
async def reject_proposal(
    proposal_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    proposal = await SalesBossService.decide_proposal(db, current_user, proposal_id, False)
    if not proposal:
        raise HTTPException(status_code=404, detail="Proposal not found")
    return {
        "id": proposal.id,
        "status": proposal.status,
        "reason": proposal.reason,
        "proposed_instructions": proposal.proposed_instructions,
        "proposed_examples": proposal.proposed_examples or [],
        "review_id": proposal.review_id,
        "session_id": proposal.session_id,
        "created_at": proposal.created_at,
    }


@router.post("/playground/sessions", response_model=SalesBossPlaygroundSessionOut)
async def create_playground_session(
    body: SalesBossPlaygroundCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    session = await SalesBossService.create_playground_session(
        db, current_user, review_id=body.review_id, title=body.title
    )
    data = await SalesBossService.get_playground_session(db, current_user, session.id)
    return data


@router.get("/playground/sessions/{session_id}", response_model=SalesBossPlaygroundSessionOut)
async def get_playground_session(
    session_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    data = await SalesBossService.get_playground_session(db, current_user, session_id)
    if not data:
        raise HTTPException(status_code=404, detail="Session not found")
    return data


@router.post("/playground/sessions/{session_id}/messages", response_model=SalesBossPlaygroundSessionOut)
async def playground_message(
    session_id: UUID,
    body: SalesBossPlaygroundMessageIn,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    data = await SalesBossService.playground_reply(db, current_user, session_id, body.content)
    if not data:
        raise HTTPException(status_code=404, detail="Session not found")
    return data


@router.post("/scan")
async def scan_recent_calls(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(deps.require_admin),
) -> Any:
    scored = await SalesBossService.scan_recent_calls(db, current_user)
    return {"scored": scored}
