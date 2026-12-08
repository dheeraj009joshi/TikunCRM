"""Add read-only Meta Ads sync columns and meta_ad_creatives table.

Revision ID: cr_meta_ads_sync
Revises: cq_lead_interested_at
Create Date: 2026-12-07
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "cr_meta_ads_sync"
down_revision = "cq_lead_interested_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. CampaignMapping: Meta link metadata
    op.add_column("campaign_mappings", sa.Column("meta_campaign_id", sa.String(length=64), nullable=True))
    op.add_column("campaign_mappings", sa.Column("meta_ad_account_id", sa.String(length=64), nullable=True))
    op.add_column("campaign_mappings", sa.Column("meta_ad_account_name", sa.String(length=255), nullable=True))
    op.add_column("campaign_mappings", sa.Column("meta_status", sa.String(length=50), nullable=True))
    op.add_column("campaign_mappings", sa.Column("meta_last_synced_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_campaign_mappings_meta_campaign_id", "campaign_mappings", ["meta_campaign_id"])
    op.create_index("ix_campaign_mappings_meta_ad_account_id", "campaign_mappings", ["meta_ad_account_id"])

    # 2. CampaignSpendEntry: full Meta daily insights metrics + source
    op.add_column("campaign_spend_entries", sa.Column("reach", sa.Integer(), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("frequency", sa.Numeric(8, 3), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("ctr", sa.Numeric(8, 4), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("cpc", sa.Numeric(10, 4), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("cpm", sa.Numeric(10, 4), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("meta_leads", sa.Integer(), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("original_amount", sa.Numeric(12, 2), nullable=True))
    op.add_column("campaign_spend_entries", sa.Column("original_currency", sa.String(length=10), nullable=True))
    op.add_column(
        "campaign_spend_entries",
        sa.Column("source", sa.String(length=20), nullable=False, server_default="manual"),
    )
    op.create_index("ix_campaign_spend_entries_source", "campaign_spend_entries", ["source"])

    # 3. CampaignChangeLog: deduplication key for Meta /activities events
    op.add_column("campaign_change_logs", sa.Column("meta_event_key", sa.String(length=128), nullable=True))
    op.create_index("ix_campaign_change_logs_meta_event_key", "campaign_change_logs", ["meta_event_key"])

    # 4. MetaAdCreative: read-only synced ads, videos, copy & targeting snapshots
    op.create_table(
        "meta_ad_creatives",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "campaign_mapping_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("campaign_mappings.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("meta_ad_account_id", sa.String(length=64), nullable=False),
        sa.Column("meta_ad_account_name", sa.String(length=255), nullable=True),
        sa.Column("meta_campaign_id", sa.String(length=64), nullable=False),
        sa.Column("meta_campaign_name", sa.String(length=255), nullable=True),
        sa.Column("meta_adset_id", sa.String(length=64), nullable=True),
        sa.Column("meta_adset_name", sa.String(length=255), nullable=True),
        sa.Column("meta_ad_id", sa.String(length=64), nullable=False),
        sa.Column("ad_name", sa.String(length=255), nullable=False),
        sa.Column("status", sa.String(length=50), nullable=True),
        sa.Column("effective_status", sa.String(length=50), nullable=True),
        sa.Column("creative_id", sa.String(length=64), nullable=True),
        sa.Column("headline", sa.String(length=500), nullable=True),
        sa.Column("primary_text", sa.Text(), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("call_to_action", sa.String(length=80), nullable=True),
        sa.Column("thumbnail_url", sa.Text(), nullable=True),
        sa.Column("image_url", sa.Text(), nullable=True),
        sa.Column("video_id", sa.String(length=64), nullable=True),
        sa.Column("video_url", sa.Text(), nullable=True),
        sa.Column("is_video", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("targeting_summary", sa.Text(), nullable=True),
        sa.Column("adset_daily_budget_usd", sa.Numeric(12, 2), nullable=True),
        sa.Column("spend_usd", sa.Numeric(12, 2), nullable=False, server_default="0"),
        sa.Column("impressions", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("reach", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("clicks", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("ctr", sa.Numeric(8, 4), nullable=True),
        sa.Column("cpc", sa.Numeric(10, 4), nullable=True),
        sa.Column("cpm", sa.Numeric(10, 4), nullable=True),
        sa.Column("meta_leads", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("video_plays_3s", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("meta_updated_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_meta_ad_creatives_campaign_mapping_id", "meta_ad_creatives", ["campaign_mapping_id"])
    op.create_index("ix_meta_ad_creatives_meta_ad_account_id", "meta_ad_creatives", ["meta_ad_account_id"])
    op.create_index("ix_meta_ad_creatives_meta_campaign_id", "meta_ad_creatives", ["meta_campaign_id"])
    op.create_index("ix_meta_ad_creatives_meta_adset_id", "meta_ad_creatives", ["meta_adset_id"])
    op.create_index("ix_meta_ad_creatives_meta_ad_id", "meta_ad_creatives", ["meta_ad_id"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_meta_ad_creatives_meta_ad_id", table_name="meta_ad_creatives")
    op.drop_index("ix_meta_ad_creatives_meta_adset_id", table_name="meta_ad_creatives")
    op.drop_index("ix_meta_ad_creatives_meta_campaign_id", table_name="meta_ad_creatives")
    op.drop_index("ix_meta_ad_creatives_meta_ad_account_id", table_name="meta_ad_creatives")
    op.drop_index("ix_meta_ad_creatives_campaign_mapping_id", table_name="meta_ad_creatives")
    op.drop_table("meta_ad_creatives")

    op.drop_index("ix_campaign_change_logs_meta_event_key", table_name="campaign_change_logs")
    op.drop_column("campaign_change_logs", "meta_event_key")

    op.drop_index("ix_campaign_spend_entries_source", table_name="campaign_spend_entries")
    op.drop_column("campaign_spend_entries", "source")
    op.drop_column("campaign_spend_entries", "original_currency")
    op.drop_column("campaign_spend_entries", "original_amount")
    op.drop_column("campaign_spend_entries", "meta_leads")
    op.drop_column("campaign_spend_entries", "cpm")
    op.drop_column("campaign_spend_entries", "cpc")
    op.drop_column("campaign_spend_entries", "ctr")
    op.drop_column("campaign_spend_entries", "frequency")
    op.drop_column("campaign_spend_entries", "reach")

    op.drop_index("ix_campaign_mappings_meta_ad_account_id", table_name="campaign_mappings")
    op.drop_index("ix_campaign_mappings_meta_campaign_id", table_name="campaign_mappings")
    op.drop_column("campaign_mappings", "meta_last_synced_at")
    op.drop_column("campaign_mappings", "meta_status")
    op.drop_column("campaign_mappings", "meta_ad_account_name")
    op.drop_column("campaign_mappings", "meta_ad_account_id")
    op.drop_column("campaign_mappings", "meta_campaign_id")
