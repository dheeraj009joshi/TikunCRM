"""Drop unofficial WhatsApp Web tables (Baileys + Selenium Auto WhatsApp).

Revision ID: cy_drop_unofficial_whatsapp
Revises: cx_leads_dealership_created_at
Create Date: 2026-12-15

Twilio traffic stays in whatsapp_logs, whatsapp_templates, and whatsapp_bulk_sends.
"""
from typing import Sequence, Union

from alembic import op


revision: str = "cy_drop_unofficial_whatsapp"
down_revision: Union[str, None] = "cx_leads_dealership_created_at"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("DROP TABLE IF EXISTS auto_whatsapp_job_logs CASCADE")
    op.execute("DROP TABLE IF EXISTS auto_whatsapp_jobs CASCADE")
    op.execute("DROP TABLE IF EXISTS auto_whatsapp_profiles CASCADE")
    op.execute("DROP TABLE IF EXISTS whatsapp_messages CASCADE")
    op.execute("DROP TABLE IF EXISTS whatsapp_connections CASCADE")
    op.execute("DROP TYPE IF EXISTS whatsappchannel")


def downgrade() -> None:
    # Unofficial tables are not restored. Data was already truncated and the
    # Baileys / WhatsApp Web code has been removed.
    pass
