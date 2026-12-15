"""AI lead worker state for chat qualification.

Revision ID: da_ai_lead_worker
Revises: cz_whatsapp_production_fields
Create Date: 2026-12-15
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "da_ai_lead_worker"
down_revision: Union[str, None] = "cz_whatsapp_production_fields"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_lead_worker_states",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("lead_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False, server_default="sms"),
        sa.Column("reply_to", sa.String(length=32), nullable=True),
        sa.Column("worked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stopped_reason", sa.String(length=32), nullable=True),
        sa.Column("last_inbound_sid", sa.String(length=64), nullable=True),
        sa.Column("handling_sid", sa.String(length=64), nullable=True),
        sa.Column("last_question", sa.Text(), nullable=True),
        sa.Column("last_outbound_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("nudge_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("next_nudge_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("credit_note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["lead_id"], ["leads.id"], ondelete="CASCADE"),
        sa.UniqueConstraint("lead_id", name="uq_ai_lead_worker_lead"),
    )
    op.create_index(
        "ix_ai_lead_worker_states_lead_id",
        "ai_lead_worker_states",
        ["lead_id"],
    )
    op.create_index(
        "ix_ai_lead_worker_states_next_nudge_at",
        "ai_lead_worker_states",
        ["next_nudge_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_ai_lead_worker_states_next_nudge_at", table_name="ai_lead_worker_states")
    op.drop_index("ix_ai_lead_worker_states_lead_id", table_name="ai_lead_worker_states")
    op.drop_table("ai_lead_worker_states")
