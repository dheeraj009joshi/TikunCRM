"""Record when an appointment is confirmed.

Revision ID: di_appointment_confirmed_at
Revises: dh_call_transcripts
Create Date: 2026-12-18
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "di_appointment_confirmed_at"
down_revision: Union[str, None] = "dh_call_transcripts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "appointments",
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("appointments", "confirmed_at")
