"""Schemas for the dealership DID pool."""
from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, Field


class DealershipVoiceNumberResponse(BaseModel):
    id: UUID
    dealership_id: UUID
    phone_number: str
    twilio_sid: Optional[str] = None
    label: Optional[str] = None
    is_primary: bool = False
    status: str
    spam_reason: Optional[str] = None
    spam_marked_at: Optional[datetime] = None
    assigned_customer_count: int = 0
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class DealershipVoiceNumberCreate(BaseModel):
    phone_number: str = Field(..., min_length=10, max_length=32)
    label: Optional[str] = Field(None, max_length=100)
    twilio_sid: Optional[str] = Field(None, max_length=64)


class DealershipVoiceNumberUpdate(BaseModel):
    label: Optional[str] = Field(None, max_length=100)
    status: Optional[str] = Field(None, description="active, paused, or spam")
    spam_reason: Optional[str] = None
    is_primary: Optional[bool] = None
