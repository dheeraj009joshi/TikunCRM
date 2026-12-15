"""Sales fields on a saved partner vehicle.

Revision ID: dc_partner_vehicle_details
Revises: db_partner_vehicles
Create Date: 2026-12-15
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "dc_partner_vehicle_details"
down_revision: Union[str, None] = "db_partner_vehicles"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("partner_vehicles", sa.Column("series", sa.String(length=120), nullable=True))
    op.add_column("partner_vehicles", sa.Column("model_code", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("title", sa.String(length=255), nullable=True))
    op.add_column("partner_vehicles", sa.Column("doors", sa.String(length=10), nullable=True))
    op.add_column("partner_vehicles", sa.Column("cab", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("bed", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("bed_length", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("certified", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("partner_vehicles", sa.Column("lot_status", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("days_on_lot", sa.Integer(), nullable=True))
    op.add_column("partner_vehicles", sa.Column("internet_price", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("msrp", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("dealer_discount", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("total_savings", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("dealer_fee_total", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("dealer_subtotal", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("finance_payment", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("lease_payment", sa.Numeric(12, 2), nullable=True))
    op.add_column("partner_vehicles", sa.Column("dealer_fees", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("partner_vehicles", sa.Column("mpg_city", sa.Integer(), nullable=True))
    op.add_column("partner_vehicles", sa.Column("mpg_highway", sa.Integer(), nullable=True))
    op.add_column("partner_vehicles", sa.Column("passengers", sa.Integer(), nullable=True))
    op.add_column("partner_vehicles", sa.Column("generic_color", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("generic_interior_color", sa.String(length=40), nullable=True))
    op.add_column("partner_vehicles", sa.Column("exterior_hex", sa.String(length=16), nullable=True))
    op.add_column("partner_vehicles", sa.Column("interior_hex", sa.String(length=16), nullable=True))
    op.add_column("partner_vehicles", sa.Column("features", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("partner_vehicles", sa.Column("packages", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("partner_vehicles", sa.Column("options", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("partner_vehicles", sa.Column("incentives", postgresql.JSONB(), nullable=False, server_default="[]"))
    op.add_column("partner_vehicles", sa.Column("video_url", sa.Text(), nullable=True))
    op.add_column("partner_vehicles", sa.Column("carfax_url", sa.Text(), nullable=True))
    op.add_column("partner_vehicles", sa.Column("source_document", postgresql.JSONB(), nullable=False, server_default="{}"))


def downgrade() -> None:
    for name in (
        "source_document",
        "carfax_url",
        "video_url",
        "incentives",
        "options",
        "packages",
        "features",
        "interior_hex",
        "exterior_hex",
        "generic_interior_color",
        "generic_color",
        "passengers",
        "mpg_highway",
        "mpg_city",
        "dealer_fees",
        "lease_payment",
        "finance_payment",
        "dealer_subtotal",
        "dealer_fee_total",
        "total_savings",
        "dealer_discount",
        "msrp",
        "internet_price",
        "days_on_lot",
        "lot_status",
        "certified",
        "bed_length",
        "bed",
        "cab",
        "doors",
        "title",
        "model_code",
        "series",
    ):
        op.drop_column("partner_vehicles", name)
