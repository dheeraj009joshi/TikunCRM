"""Add leads (dealership_id, created_at) index for analytics date filters.

Revision ID: cx_leads_dealership_created_at
Revises: cw_perf_indexes_whatsapp_media_cleanup
Create Date: 2026-12-10
"""
from typing import Sequence, Union

from alembic import op


revision: str = "cx_leads_dealership_created_at"
down_revision: Union[str, None] = "cw_perf_indexes_whatsapp_media_cleanup"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "ix_leads_dealership_created_at",
        "leads",
        ["dealership_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_campaign_spend_entries_spend_date",
        "campaign_spend_entries",
        ["spend_date"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_campaign_spend_entries_spend_date", table_name="campaign_spend_entries")
    op.drop_index("ix_leads_dealership_created_at", table_name="leads")
