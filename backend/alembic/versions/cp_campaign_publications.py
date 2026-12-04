"""Add campaign_publications table and link campaign_change_logs to publications.

Revision ID: cp_campaign_publications
Revises: co_campaign_change_scope
Create Date: 2026-12-05
"""
import uuid
from collections import defaultdict

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "cp_campaign_publications"
down_revision = "co_campaign_change_scope"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "campaign_publications",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "campaign_mapping_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("campaign_mappings.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("publication_number", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("title", sa.String(length=255), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "ix_campaign_publications_campaign_mapping_id",
        "campaign_publications",
        ["campaign_mapping_id"],
    )
    op.create_index(
        "ix_campaign_publications_published_at",
        "campaign_publications",
        ["published_at"],
    )

    op.add_column(
        "campaign_change_logs",
        sa.Column(
            "publication_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("campaign_publications.id", ondelete="CASCADE"),
            nullable=True,
        ),
    )
    op.create_index(
        "ix_campaign_change_logs_publication_id",
        "campaign_change_logs",
        ["publication_id"],
    )

    # Backfill existing external change logs into date-grouped publications per campaign
    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            """
            SELECT id, campaign_mapping_id, effective_at, created_by, created_at
            FROM campaign_change_logs
            WHERE COALESCE(scope, 'external') = 'external'
              AND publication_id IS NULL
            ORDER BY campaign_mapping_id, effective_at ASC, created_at ASC
            """
        )
    ).fetchall()

    # Group by (campaign_mapping_id, effective_date)
    by_campaign = defaultdict(lambda: defaultdict(list))
    for r in rows:
        eff_date = r.effective_at.date() if r.effective_at else r.created_at.date()
        by_campaign[r.campaign_mapping_id][eff_date].append(r)

    for mapping_id, date_groups in by_campaign.items():
        pub_num = 0
        for eff_date in sorted(date_groups.keys()):
            pub_num += 1
            group_rows = date_groups[eff_date]
            pub_id = uuid.uuid4()
            first_row = group_rows[0]
            conn.execute(
                sa.text(
                    """
                    INSERT INTO campaign_publications (
                        id, campaign_mapping_id, publication_number, title, notes,
                        published_at, ended_at, created_by, created_at
                    ) VALUES (
                        :id, :mapping_id, :pub_num, NULL, NULL,
                        :published_at, NULL, :created_by, :created_at
                    )
                    """
                ),
                {
                    "id": pub_id,
                    "mapping_id": mapping_id,
                    "pub_num": pub_num,
                    "published_at": first_row.effective_at or first_row.created_at,
                    "created_by": first_row.created_by,
                    "created_at": first_row.created_at,
                },
            )
            log_ids = [gr.id for gr in group_rows]
            for lid in log_ids:
                conn.execute(
                    sa.text(
                        "UPDATE campaign_change_logs SET publication_id = :pub_id WHERE id = :lid"
                    ),
                    {"pub_id": pub_id, "lid": lid},
                )


def downgrade() -> None:
    op.drop_index("ix_campaign_change_logs_publication_id", table_name="campaign_change_logs")
    op.drop_column("campaign_change_logs", "publication_id")
    op.drop_index("ix_campaign_publications_published_at", table_name="campaign_publications")
    op.drop_index("ix_campaign_publications_campaign_mapping_id", table_name="campaign_publications")
    op.drop_table("campaign_publications")
