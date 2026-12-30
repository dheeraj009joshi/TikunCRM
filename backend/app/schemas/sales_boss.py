from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field


class SalesBossPlaybookResponse(BaseModel):
    id: UUID
    dealership_id: UUID
    version: int
    instructions: str
    scorecard: List[Dict[str, Any]]
    examples: List[Dict[str, Any]]
    is_active: bool
    source: str
    created_at: datetime


class SalesBossPlaybookUpdate(BaseModel):
    instructions: str = Field(min_length=20)
    examples: Optional[List[Dict[str, Any]]] = None


class SalesBossReviewBrief(BaseModel):
    id: UUID
    lead_id: Optional[UUID] = None
    lead_name: Optional[str] = None
    agent_id: Optional[UUID] = None
    agent_name: Optional[str] = None
    event_type: str
    language: str
    score: float
    status: str
    summary: Optional[str] = None
    miss_count: int = 0
    created_at: datetime


class SalesBossReviewDetail(SalesBossReviewBrief):
    event_id: UUID
    next_line_en: Optional[str] = None
    next_line_es: Optional[str] = None
    misses: List[Dict[str, Any]] = []
    scorecard_results: List[Dict[str, Any]] = []
    hidden_objections: List[str] = []
    facts: Dict[str, Any] = {}
    acknowledged_at: Optional[datetime] = None


class SalesBossOverview(BaseModel):
    open_reviews: int
    my_open_reviews: int
    pending_proposals: int
    avg_score: Optional[float] = None
    playbook_version: Optional[int] = None
    team: List[Dict[str, Any]] = []
    recent: List[SalesBossReviewBrief] = []


class SalesBossCorrectionRequest(BaseModel):
    note: str = Field(min_length=4, max_length=4000)


class SalesBossPlaygroundCreate(BaseModel):
    review_id: Optional[UUID] = None
    title: Optional[str] = None


class SalesBossPlaygroundMessageIn(BaseModel):
    content: str = Field(min_length=1, max_length=8000)


class SalesBossPlaygroundMessageOut(BaseModel):
    id: UUID
    role: str
    content: str
    created_at: datetime


class SalesBossPlaygroundSessionOut(BaseModel):
    id: UUID
    title: str
    review_id: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime
    messages: List[SalesBossPlaygroundMessageOut] = []
    pending_proposal_id: Optional[UUID] = None


class SalesBossProposalOut(BaseModel):
    id: UUID
    status: str
    reason: str
    proposed_instructions: str
    proposed_examples: List[Dict[str, Any]] = []
    review_id: Optional[UUID] = None
    session_id: Optional[UUID] = None
    created_at: datetime
    current_instructions: Optional[str] = None
    current_version: Optional[int] = None
