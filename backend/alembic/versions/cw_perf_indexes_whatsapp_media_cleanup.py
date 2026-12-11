"""Perf indexes + purge legacy Baileys/auto WhatsApp data (keep Twilio).

Revision ID: cw_perf_indexes_whatsapp_media_cleanup
Revises: cv_meta_adset_audience
Create Date: 2026-12-10

- call_logs lacked started_at indexes (date-range seq scans)
- Baileys whatsapp_messages/bulk + auto_whatsapp_* bloated DB (~647MB TOAST);
  Twilio traffic lives in whatsapp_logs / whatsapp_templates and is kept.
"""
from typing import Sequence, Union

from alembic import op


revision: str = "cw_perf_indexes_whatsapp_media_cleanup"
down_revision: Union[str, None] = "cv_meta_adset_audience"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Legacy Baileys + auto-send only. Do NOT touch whatsapp_logs / whatsapp_templates.
    op.execute("TRUNCATE TABLE whatsapp_messages RESTART IDENTITY CASCADE")
    op.execute("TRUNCATE TABLE whatsapp_bulk_sends RESTART IDENTITY CASCADE")
    op.execute("TRUNCATE TABLE whatsapp_connections RESTART IDENTITY CASCADE")
    op.execute("TRUNCATE TABLE auto_whatsapp_job_logs RESTART IDENTITY CASCADE")
    op.execute("TRUNCATE TABLE auto_whatsapp_jobs RESTART IDENTITY CASCADE")
    op.execute("TRUNCATE TABLE auto_whatsapp_profiles RESTART IDENTITY CASCADE")

    op.create_index("ix_call_logs_started_at", "call_logs", ["started_at"], unique=False)
    op.create_index(
        "ix_call_logs_dealership_started_at",
        "call_logs",
        ["dealership_id", "started_at"],
        unique=False,
    )
    op.create_index(
        "ix_call_logs_user_started_at",
        "call_logs",
        ["user_id", "started_at"],
        unique=False,
    )
    op.create_index(
        "ix_call_logs_direction_status_started_at",
        "call_logs",
        ["direction", "status", "started_at"],
        unique=False,
    )
    op.create_index(
        "ix_activities_dealership_created_at",
        "activities",
        ["dealership_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_notifications_user_unread_created",
        "notifications",
        ["user_id", "is_read", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_follow_ups_status_scheduled_at",
        "follow_ups",
        ["status", "scheduled_at"],
        unique=False,
    )
    op.create_index(
        "ix_leads_dealership_active_last_activity",
        "leads",
        ["dealership_id", "is_active", "last_activity_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_leads_dealership_active_last_activity", table_name="leads")
    op.drop_index("ix_follow_ups_status_scheduled_at", table_name="follow_ups")
    op.drop_index("ix_notifications_user_unread_created", table_name="notifications")
    op.drop_index("ix_activities_dealership_created_at", table_name="activities")
    op.drop_index("ix_call_logs_direction_status_started_at", table_name="call_logs")
    op.drop_index("ix_call_logs_user_started_at", table_name="call_logs")
    op.drop_index("ix_call_logs_dealership_started_at", table_name="call_logs")
    op.drop_index("ix_call_logs_started_at", table_name="call_logs")
    # purged WhatsApp rows are intentionally not restored
