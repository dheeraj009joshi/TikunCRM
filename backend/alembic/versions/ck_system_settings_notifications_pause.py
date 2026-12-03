"""Create system_settings table and pause notifications by default.

Revision ID: ck_system_settings_notifications_pause
Revises: cj_bdc_bonus_settings
Create Date: 2026-12-03
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "ck_system_settings_notifications_pause"
down_revision = "cj_bdc_bonus_settings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "system_settings",
        sa.Column("key", sa.String(length=100), primary_key=True),
        sa.Column("bool_value", sa.Boolean(), nullable=True),
        sa.Column("string_value", sa.String(length=500), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("NOW()"),
        ),
        sa.Column(
            "updated_by",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    # Pause all system notifications immediately as requested
    op.execute(
        """
        INSERT INTO system_settings (key, bool_value, updated_at)
        VALUES ('notifications_paused', TRUE, NOW())
        ON CONFLICT (key) DO UPDATE SET bool_value = TRUE, updated_at = NOW()
        """
    )


def downgrade() -> None:
    op.drop_table("system_settings")
