"""Store placement delivery and Meta relevance rankings on each ad.

Revision ID: cu_meta_placement_rankings
Revises: ct_meta_video_assets
Create Date: 2026-12-09
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "cu_meta_placement_rankings"
down_revision = "ct_meta_video_assets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "meta_ad_creatives",
        sa.Column(
            "placement_metrics",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )
    op.add_column(
        "meta_ad_creatives",
        sa.Column("quality_ranking", sa.String(length=40), nullable=True),
    )
    op.add_column(
        "meta_ad_creatives",
        sa.Column("engagement_rate_ranking", sa.String(length=40), nullable=True),
    )
    op.add_column(
        "meta_ad_creatives",
        sa.Column("conversion_rate_ranking", sa.String(length=40), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("meta_ad_creatives", "conversion_rate_ranking")
    op.drop_column("meta_ad_creatives", "engagement_rate_ranking")
    op.drop_column("meta_ad_creatives", "quality_ranking")
    op.drop_column("meta_ad_creatives", "placement_metrics")
