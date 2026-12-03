"""Add video_url to campaign_change_logs.

Revision ID: cl_campaign_change_log_video_url
Revises: ck_system_settings_notifications_pause
Create Date: 2026-12-04
"""
from alembic import op
import sqlalchemy as sa

revision = "cl_campaign_change_log_video_url"
down_revision = "ck_system_settings_notifications_pause"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "campaign_change_logs",
        sa.Column("video_url", sa.String(length=1000), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("campaign_change_logs", "video_url")
