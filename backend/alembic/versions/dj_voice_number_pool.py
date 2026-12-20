"""Sticky DID pool for outbound caller ID and same-number SMS.

Revision ID: dj_voice_number_pool
Revises: di_appointment_confirmed_at
Create Date: 2026-12-20
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "dj_voice_number_pool"
down_revision: Union[str, None] = "di_appointment_confirmed_at"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TYPE notificationtype ADD VALUE IF NOT EXISTS 'VOICE_NUMBER_SPAM'")

    op.create_table(
        "dealership_voice_numbers",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("dealership_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("phone_number", sa.String(length=32), nullable=False),
        sa.Column("twilio_sid", sa.String(length=64), nullable=True),
        sa.Column("label", sa.String(length=100), nullable=True),
        sa.Column("is_primary", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="active"),
        sa.Column("spam_reason", sa.Text(), nullable=True),
        sa.Column("spam_marked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["dealership_id"], ["dealerships.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("phone_number", name="uq_dealership_voice_numbers_phone"),
    )
    op.create_index(
        "ix_dealership_voice_numbers_dealership_id",
        "dealership_voice_numbers",
        ["dealership_id"],
    )
    op.create_index(
        "ix_dealership_voice_numbers_phone_number",
        "dealership_voice_numbers",
        ["phone_number"],
    )

    op.add_column(
        "customers",
        sa.Column("assigned_twilio_number", sa.String(length=32), nullable=True),
    )
    op.add_column(
        "customers",
        sa.Column("number_intro_sms_sent_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_customers_assigned_twilio_number",
        "customers",
        ["assigned_twilio_number"],
    )

    # Seed each dealership pool with the currently configured voice / SMS DID.
    op.execute(
        """
        INSERT INTO dealership_voice_numbers (
            id, dealership_id, phone_number, is_primary, status, created_at, updated_at
        )
        SELECT
            gen_random_uuid(),
            cfg.dealership_id,
            cfg.voice_caller_id_number,
            true,
            'active',
            NOW(),
            NOW()
        FROM dealership_twilio_configs cfg
        WHERE cfg.voice_caller_id_number IS NOT NULL
          AND TRIM(cfg.voice_caller_id_number) <> ''
        ON CONFLICT (phone_number) DO NOTHING
        """
    )
    op.execute(
        """
        INSERT INTO dealership_voice_numbers (
            id, dealership_id, phone_number, is_primary, status, created_at, updated_at
        )
        SELECT
            gen_random_uuid(),
            cfg.dealership_id,
            cfg.sms_from_number,
            true,
            'active',
            NOW(),
            NOW()
        FROM dealership_twilio_configs cfg
        WHERE cfg.sms_from_number IS NOT NULL
          AND TRIM(cfg.sms_from_number) <> ''
          AND NOT EXISTS (
              SELECT 1 FROM dealership_voice_numbers n
              WHERE n.phone_number = cfg.sms_from_number
          )
        ON CONFLICT (phone_number) DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_index("ix_customers_assigned_twilio_number", table_name="customers")
    op.drop_column("customers", "number_intro_sms_sent_at")
    op.drop_column("customers", "assigned_twilio_number")
    op.drop_index("ix_dealership_voice_numbers_phone_number", table_name="dealership_voice_numbers")
    op.drop_index("ix_dealership_voice_numbers_dealership_id", table_name="dealership_voice_numbers")
    op.drop_table("dealership_voice_numbers")
