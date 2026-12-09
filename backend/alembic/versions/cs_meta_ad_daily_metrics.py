"""Store per-day Meta ad creative metrics for selected-range analytics.

Revision ID: cs_meta_ad_daily_metrics
Revises: cr_meta_ads_sync
Create Date: 2026-12-09
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "cs_meta_ad_daily_metrics"
down_revision = "cr_meta_ads_sync"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "meta_ad_creatives",
        sa.Column(
            "daily_metrics",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("meta_ad_creatives", "daily_metrics")
