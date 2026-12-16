"""Default new story links to Spanish.

Revision ID: dg_share_language_es
Revises: df_inventory_share_language
Create Date: 2026-12-17
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "dg_share_language_es"
down_revision: Union[str, None] = "df_inventory_share_language"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column("inventory_shares", "language", existing_type=sa.String(length=2), server_default="es")


def downgrade() -> None:
    op.alter_column("inventory_shares", "language", existing_type=sa.String(length=2), server_default="en")
