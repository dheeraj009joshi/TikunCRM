"""Store the first time a lead was marked interested.

Revision ID: cq_lead_interested_at
Revises: cp_campaign_publications
Create Date: 2026-12-07
"""
from alembic import op
import sqlalchemy as sa


revision = "cq_lead_interested_at"
down_revision = "cp_campaign_publications"
branch_labels = None
depends_on = None

_INTERESTED_KEYS = (
    "interested",
    "in_showroom",
    "negotiation",
    "qualified",
    "converted",
    "sold",
)


def upgrade() -> None:
    op.add_column(
        "leads",
        sa.Column("interested_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_leads_interested_at", "leads", ["interested_at"])

    keys_sql = ", ".join(f"'{key}'" for key in _INTERESTED_KEYS)
    # Earliest stage-change activity that entered an interested-family stage.
    op.execute(
        f"""
        UPDATE leads AS l
        SET interested_at = src.first_at
        FROM (
            SELECT a.lead_id, MIN(a.created_at) AS first_at
            FROM activities AS a
            WHERE a.lead_id IS NOT NULL
              AND a.type::text IN ('status_changed', 'STATUS_CHANGED')
              AND (
                    lower(replace(replace(COALESCE(a.meta_data->>'new_status', ''), ' ', '_'), '''', ''))
                        IN ({keys_sql})
                 OR lower(replace(replace(COALESCE(a.meta_data->>'stage_name', ''), ' ', '_'), '''', ''))
                        IN ({keys_sql})
              )
            GROUP BY a.lead_id
        ) AS src
        WHERE l.id = src.lead_id
          AND l.interested_at IS NULL
        """
    )
    # Leads already sitting in an interested-family stage with no activity log.
    op.execute(
        f"""
        UPDATE leads AS l
        SET interested_at = COALESCE(l.converted_at, l.updated_at, l.created_at, NOW())
        FROM lead_stages AS s
        WHERE l.stage_id = s.id
          AND l.interested_at IS NULL
          AND (
                lower(s.name) IN ({keys_sql})
             OR lower(COALESCE(l.outcome, '')) = 'converted'
          )
        """
    )


def downgrade() -> None:
    op.drop_index("ix_leads_interested_at", table_name="leads")
    op.drop_column("leads", "interested_at")
