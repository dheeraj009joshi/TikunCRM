"""Store ad-set targeting and the estimated people that targeting can reach.

Revision ID: cv_meta_adset_audience
Revises: cu_meta_placement_rankings
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "cv_meta_adset_audience"
down_revision = "cu_meta_placement_rankings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "meta_ad_creatives",
        sa.Column(
            "targeting_detail",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )
    op.add_column(
        "meta_ad_creatives",
        sa.Column("audience_size_lower", sa.Integer(), nullable=True),
    )
    op.add_column(
        "meta_ad_creatives",
        sa.Column("audience_size_upper", sa.Integer(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("meta_ad_creatives", "audience_size_upper")
    op.drop_column("meta_ad_creatives", "audience_size_lower")
    op.drop_column("meta_ad_creatives", "targeting_detail")
