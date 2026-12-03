"""Add campaign advanced settings, spend entries, change logs, and notes.

Revision ID: ci_campaign_advanced_analytics
Revises: ch_campaign_lead_language
Create Date: 2026-12-03
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "ci_campaign_advanced_analytics"
down_revision = "ch_campaign_lead_language"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Optional advanced campaign settings on campaign_mappings
    op.add_column(
        "campaign_mappings",
        sa.Column("is_auto_mapped", sa.Boolean(), nullable=False, server_default="false"),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("objective", sa.String(length=150), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("owner_name", sa.String(length=150), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("currency", sa.String(length=10), nullable=False, server_default="USD"),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("budget_type", sa.String(length=20), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("budget_amount", sa.Numeric(12, 2), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("planned_total_budget", sa.Numeric(12, 2), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("target_locations", sa.Text(), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("offer_details", sa.Text(), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("landing_page_url", sa.String(length=500), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("ad_primary_text", sa.Text(), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("ad_headline", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "campaign_mappings",
        sa.Column("form_details", sa.Text(), nullable=True),
    )

    # Dated spend entries for CPL / Cost-per-Sale tracking
    op.create_table(
        "campaign_spend_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "campaign_mapping_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("spend_date", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("currency", sa.String(length=10), nullable=False, server_default="USD"),
        sa.Column("impressions", sa.Integer(), nullable=True),
        sa.Column("clicks", sa.Integer(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "ix_campaign_spend_entries_campaign_date",
        "campaign_spend_entries",
        ["campaign_mapping_id", "spend_date"],
    )

    # Structured change history (auto-logged CRM edits + manual ad-manager changes)
    op.create_table(
        "campaign_change_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "campaign_mapping_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("category", sa.String(length=50), nullable=False, server_default="other"),
        sa.Column("summary", sa.String(length=255), nullable=False),
        sa.Column("previous_value", sa.Text(), nullable=True),
        sa.Column("new_value", sa.Text(), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("effective_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("review_date", sa.Date(), nullable=True),
        sa.Column("actual_outcome", sa.Text(), nullable=True),
        sa.Column("is_manual", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index(
        "ix_campaign_change_logs_campaign_effective",
        "campaign_change_logs",
        ["campaign_mapping_id", "effective_at"],
    )

    # Free-form timestamped & pinned campaign notes
    op.create_table(
        "campaign_notes",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "campaign_mapping_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("is_pinned", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_campaign_notes_campaign_created",
        "campaign_notes",
        ["campaign_mapping_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_campaign_notes_campaign_created", table_name="campaign_notes")
    op.drop_table("campaign_notes")
    op.drop_index("ix_campaign_change_logs_campaign_effective", table_name="campaign_change_logs")
    op.drop_table("campaign_change_logs")
    op.drop_index("ix_campaign_spend_entries_campaign_date", table_name="campaign_spend_entries")
    op.drop_table("campaign_spend_entries")

    for col in (
        "form_details",
        "ad_headline",
        "ad_primary_text",
        "landing_page_url",
        "offer_details",
        "target_locations",
        "planned_total_budget",
        "budget_amount",
        "budget_type",
        "currency",
        "owner_name",
        "objective",
        "ended_at",
        "started_at",
        "is_auto_mapped",
    ):
        op.drop_column("campaign_mappings", col)
