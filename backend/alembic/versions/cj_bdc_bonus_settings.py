"""Add per-agent BDC bonus settings (per check-in and per sold) on users.

Revision ID: cj_bdc_bonus_settings
Revises: ci_campaign_advanced_analytics
Create Date: 2026-12-03
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "cj_bdc_bonus_settings"
down_revision: Union[str, None] = "ci_campaign_advanced_analytics"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "bonus_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "users",
        sa.Column("bonus_per_checkin", sa.Numeric(10, 2), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("bonus_per_sold", sa.Numeric(10, 2), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("users", "bonus_per_sold")
    op.drop_column("users", "bonus_per_checkin")
    op.drop_column("users", "bonus_enabled")
