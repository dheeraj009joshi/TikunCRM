"""Add removed_at and removal_reason to campaign_change_logs.

Revision ID: cm_campaign_change_removed_fields
Revises: cl_campaign_change_log_video_url
Create Date: 2026-12-04
"""
from alembic import op
import sqlalchemy as sa

revision = "cm_campaign_change_removed_fields"
down_revision = "cl_campaign_change_log_video_url"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "campaign_change_logs",
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "campaign_change_logs",
        sa.Column("removal_reason", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("campaign_change_logs", "removal_reason")
    op.drop_column("campaign_change_logs", "removed_at")
