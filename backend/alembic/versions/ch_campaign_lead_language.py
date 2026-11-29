"""Add language column to campaign_mappings and leads.

Revision ID: ch_campaign_lead_language
Revises: cg_sms_broadcast_advanced
Create Date: 2026-11-30
"""
from alembic import op
import sqlalchemy as sa

revision = "ch_campaign_lead_language"
down_revision = "cg_sms_broadcast_advanced"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "campaign_mappings",
        sa.Column(
            "language",
            sa.String(length=10),
            nullable=False,
            server_default="es",
            comment="Language for leads matching this campaign ('es' or 'en')",
        ),
    )
    op.add_column(
        "leads",
        sa.Column(
            "language",
            sa.String(length=10),
            nullable=True,
            comment="Lead preferred language ('es' or 'en'), inherited from campaign mapping",
        ),
    )
    op.create_index("ix_leads_language", "leads", ["language"], unique=False)
    # Backfill existing campaign-matched leads to Spanish ('es') to match current active campaigns
    op.execute("UPDATE leads SET language = 'es' WHERE campaign_mapping_id IS NOT NULL AND language IS NULL")


def downgrade() -> None:
    op.drop_index("ix_leads_language", table_name="leads")
    op.drop_column("leads", "language")
    op.drop_column("campaign_mappings", "language")
