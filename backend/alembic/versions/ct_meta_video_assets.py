"""Store every video Meta delivered inside an ad.

Revision ID: ct_meta_video_assets
Revises: cs_meta_ad_daily_metrics
Create Date: 2026-12-09
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "ct_meta_video_assets"
down_revision = "cs_meta_ad_daily_metrics"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "meta_ad_creatives",
        sa.Column(
            "video_assets",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("meta_ad_creatives", "video_assets")
