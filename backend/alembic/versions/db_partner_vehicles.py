"""Saved partner vehicle inventory.

Revision ID: db_partner_vehicles
Revises: da_ai_lead_worker
Create Date: 2026-12-15
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "db_partner_vehicles"
down_revision: Union[str, None] = "da_ai_lead_worker"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "partner_vehicles",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("partner_store_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("inventory_url_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("vehicle_key", sa.String(length=320), nullable=False),
        sa.Column("vin", sa.String(length=17), nullable=True),
        sa.Column("stock_number", sa.String(length=40), nullable=True),
        sa.Column("year", sa.Integer(), nullable=True),
        sa.Column("make", sa.String(length=80), nullable=True),
        sa.Column("model", sa.String(length=80), nullable=True),
        sa.Column("trim", sa.String(length=120), nullable=True),
        sa.Column("body_style", sa.String(length=40), nullable=True),
        sa.Column("condition", sa.String(length=20), nullable=True),
        sa.Column("price", sa.Numeric(12, 2), nullable=True),
        sa.Column("mileage", sa.Integer(), nullable=True),
        sa.Column("exterior_color", sa.String(length=60), nullable=True),
        sa.Column("interior_color", sa.String(length=60), nullable=True),
        sa.Column("drivetrain", sa.String(length=40), nullable=True),
        sa.Column("engine", sa.String(length=80), nullable=True),
        sa.Column("transmission", sa.String(length=40), nullable=True),
        sa.Column("fuel", sa.String(length=40), nullable=True),
        sa.Column("listing_url", sa.Text(), nullable=True),
        sa.Column("photo_urls", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("details", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="available"),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("sold_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["partner_store_id"], ["partner_stores.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["inventory_url_id"], ["partner_inventory_urls.id"], ondelete="SET NULL"),
        sa.UniqueConstraint("partner_store_id", "vehicle_key", name="uq_partner_vehicle_store_key"),
    )
    op.create_index("ix_partner_vehicles_store", "partner_vehicles", ["partner_store_id"])
    op.create_index("ix_partner_vehicles_url", "partner_vehicles", ["inventory_url_id"])
    op.create_index("ix_partner_vehicles_vin", "partner_vehicles", ["vin"])
    op.create_index("ix_partner_vehicles_make", "partner_vehicles", ["make"])
    op.create_index("ix_partner_vehicles_model", "partner_vehicles", ["model"])
    op.create_index("ix_partner_vehicles_body", "partner_vehicles", ["body_style"])
    op.create_index("ix_partner_vehicles_status", "partner_vehicles", ["status"])

    op.create_table(
        "partner_inventory_syncs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("inventory_url_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("last_status", sa.String(length=20), nullable=False, server_default="failed"),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("vehicle_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["inventory_url_id"], ["partner_inventory_urls.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("inventory_url_id", name="uq_partner_inventory_sync_url"),
    )


def downgrade() -> None:
    op.drop_table("partner_inventory_syncs")
    op.drop_index("ix_partner_vehicles_status", table_name="partner_vehicles")
    op.drop_index("ix_partner_vehicles_body", table_name="partner_vehicles")
    op.drop_index("ix_partner_vehicles_model", table_name="partner_vehicles")
    op.drop_index("ix_partner_vehicles_make", table_name="partner_vehicles")
    op.drop_index("ix_partner_vehicles_vin", table_name="partner_vehicles")
    op.drop_index("ix_partner_vehicles_url", table_name="partner_vehicles")
    op.drop_index("ix_partner_vehicles_store", table_name="partner_vehicles")
    op.drop_table("partner_vehicles")
