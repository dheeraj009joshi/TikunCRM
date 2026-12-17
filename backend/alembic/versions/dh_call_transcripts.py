"""Store a named transcript next to each call recording.

Revision ID: dh_call_transcripts
Revises: dg_share_language_es
Create Date: 2026-12-17
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "dh_call_transcripts"
down_revision: Union[str, None] = "dg_share_language_es"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("call_logs", sa.Column("transcript", sa.Text(), nullable=True))
    op.add_column("call_logs", sa.Column("transcript_status", sa.String(length=20), nullable=True))


def downgrade() -> None:
    op.drop_column("call_logs", "transcript_status")
    op.drop_column("call_logs", "transcript")
