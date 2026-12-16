"""Public story links for picked inventory.

Revision ID: de_inventory_shares
Revises: dd_partner_vehicle_dealership
Create Date: 2026-12-16
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "de_inventory_shares"
down_revision: Union[str, None] = "dd_partner_vehicle_dealership"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "inventory_shares",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("token", sa.String(64), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("customer_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("lead_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("dealership_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("revoked", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["customer_id"], ["customers.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["lead_id"], ["leads.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["dealership_id"], ["dealerships.id"], ondelete="SET NULL"),
        sa.UniqueConstraint("token", name="uq_inventory_shares_token"),
    )
    op.create_index("ix_inventory_shares_token", "inventory_shares", ["token"])
    op.create_table(
        "inventory_share_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("share_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("vehicle_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("reaction", sa.String(20), nullable=True),
        sa.Column("reacted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["share_id"], ["inventory_shares.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["vehicle_id"], ["partner_vehicles.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("share_id", "position", name="uq_inventory_share_position"),
        sa.UniqueConstraint("share_id", "vehicle_id", name="uq_inventory_share_vehicle"),
    )
    op.create_index("ix_inventory_share_items_share_id", "inventory_share_items", ["share_id"])


def downgrade() -> None:
    op.drop_index("ix_inventory_share_items_share_id", table_name="inventory_share_items")
    op.drop_table("inventory_share_items")
    op.drop_index("ix_inventory_shares_token", table_name="inventory_shares")
    op.drop_table("inventory_shares")
