"""Saved partner-store vehicles. A missing car is marked sold, not deleted."""
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.timezone import utc_now
from app.db.database import Base

VEHICLE_AVAILABLE = "available"
VEHICLE_SOLD = "sold"


class PartnerVehicle(Base):
    __tablename__ = "partner_vehicles"
    __table_args__ = (
        UniqueConstraint("partner_store_id", "vehicle_key", name="uq_partner_vehicle_store_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    partner_store_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("partner_stores.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    inventory_url_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("partner_inventory_urls.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    dealership_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("dealerships.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    vehicle_key: Mapped[str] = mapped_column(String(320), nullable=False)
    vin: Mapped[Optional[str]] = mapped_column(String(17), nullable=True, index=True)
    stock_number: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    year: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    make: Mapped[Optional[str]] = mapped_column(String(80), nullable=True, index=True)
    model: Mapped[Optional[str]] = mapped_column(String(80), nullable=True, index=True)
    trim: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    series: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    model_code: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    title: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    body_style: Mapped[Optional[str]] = mapped_column(String(40), nullable=True, index=True)
    doors: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    cab: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    bed: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    bed_length: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    condition: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    certified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    lot_status: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    days_on_lot: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    price: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    internet_price: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    msrp: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    dealer_discount: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    total_savings: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    dealer_fee_total: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    dealer_subtotal: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    finance_payment: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    lease_payment: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    dealer_fees: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    mileage: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    mpg_city: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    mpg_highway: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    passengers: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    exterior_color: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)
    interior_color: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)
    generic_color: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    generic_interior_color: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    exterior_hex: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    interior_hex: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    drivetrain: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    engine: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    transmission: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    fuel: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    features: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    packages: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    options: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    incentives: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    listing_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    video_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    carfax_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    photo_urls: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    details: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    source_document: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=VEHICLE_AVAILABLE, index=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    sold_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=datetime.utcnow, nullable=False
    )


class PartnerInventorySync(Base):
    """Last pull result for one inventory URL. A failed pull does not change cars."""

    __tablename__ = "partner_inventory_syncs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    inventory_url_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("partner_inventory_urls.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    last_status: Mapped[str] = mapped_column(String(20), nullable=False, default="failed")
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    vehicle_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
