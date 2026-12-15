"""WhatsApp template sync, message cost, and STOP opt-out.

Revision ID: cz_whatsapp_production_fields
Revises: cy_drop_unofficial_whatsapp
Create Date: 2026-12-15
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "cz_whatsapp_production_fields"
down_revision: Union[str, None] = "cy_drop_unofficial_whatsapp"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("whatsapp_templates", sa.Column("body", sa.Text(), nullable=True))
    op.add_column("whatsapp_templates", sa.Column("language", sa.String(length=16), nullable=True))
    op.add_column("whatsapp_templates", sa.Column("category", sa.String(length=32), nullable=True))
    op.add_column(
        "whatsapp_templates",
        sa.Column("approval_status", sa.String(length=32), nullable=True),
    )
    op.add_column("whatsapp_templates", sa.Column("rejection_reason", sa.Text(), nullable=True))
    op.add_column("whatsapp_templates", sa.Column("content_type", sa.String(length=64), nullable=True))
    op.add_column(
        "whatsapp_templates",
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.add_column("whatsapp_logs", sa.Column("pricing_category", sa.String(length=32), nullable=True))
    op.add_column("whatsapp_logs", sa.Column("estimated_cost_usd", sa.Numeric(10, 4), nullable=True))
    op.add_column("whatsapp_logs", sa.Column("delivered_cost_usd", sa.Numeric(10, 4), nullable=True))

    op.add_column(
        "customers",
        sa.Column("whatsapp_opted_out", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "customers",
        sa.Column("whatsapp_opted_out_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("customers", "whatsapp_opted_out_at")
    op.drop_column("customers", "whatsapp_opted_out")
    op.drop_column("whatsapp_logs", "delivered_cost_usd")
    op.drop_column("whatsapp_logs", "estimated_cost_usd")
    op.drop_column("whatsapp_logs", "pricing_category")
    op.drop_column("whatsapp_templates", "last_synced_at")
    op.drop_column("whatsapp_templates", "content_type")
    op.drop_column("whatsapp_templates", "rejection_reason")
    op.drop_column("whatsapp_templates", "approval_status")
    op.drop_column("whatsapp_templates", "category")
    op.drop_column("whatsapp_templates", "language")
    op.drop_column("whatsapp_templates", "body")
