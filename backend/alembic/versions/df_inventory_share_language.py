"""Store the language used for a story link preview.

Revision ID: df_inventory_share_language
Revises: de_inventory_shares
Create Date: 2026-12-17
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "df_inventory_share_language"
down_revision: Union[str, None] = "de_inventory_shares"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "inventory_shares",
        sa.Column("language", sa.String(length=2), nullable=False, server_default="en"),
    )


def downgrade() -> None:
    op.drop_column("inventory_shares", "language")
