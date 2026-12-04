"""Widen campaign_change_logs.video_url to TEXT for long video URLs.

Revision ID: cn_campaign_change_video_url_text
Revises: cm_campaign_change_removed_fields
Create Date: 2026-12-04
"""
from alembic import op
import sqlalchemy as sa


revision = "cn_campaign_change_video_url_text"
down_revision = "cm_campaign_change_removed_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column(
        "campaign_change_logs",
        "video_url",
        existing_type=sa.String(length=1000),
        type_=sa.Text(),
        existing_nullable=True,
    )


def downgrade() -> None:
    op.alter_column(
        "campaign_change_logs",
        "video_url",
        existing_type=sa.Text(),
        type_=sa.String(length=1000),
        existing_nullable=True,
    )
