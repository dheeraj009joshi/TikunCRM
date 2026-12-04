"""Add scope (external vs internal) to campaign_change_logs.

Revision ID: co_campaign_change_scope
Revises: cn_campaign_change_video_url_text
Create Date: 2026-12-05
"""
from alembic import op
import sqlalchemy as sa


revision = "co_campaign_change_scope"
down_revision = "cn_campaign_change_video_url_text"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "campaign_change_logs",
        sa.Column(
            "scope",
            sa.String(length=20),
            nullable=False,
            server_default="external",
        ),
    )
    # Classify existing CRM housekeeping logs as internal
    op.execute(
        """
        UPDATE campaign_change_logs
        SET scope = 'internal'
        WHERE category IN ('display_name', 'schedule', 'status', 'language')
          AND (video_url IS NULL OR video_url = '')
        """
    )


def downgrade() -> None:
    op.drop_column("campaign_change_logs", "scope")
