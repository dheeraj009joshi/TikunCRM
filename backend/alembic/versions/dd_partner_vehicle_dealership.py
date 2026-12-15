"""Map saved vehicles to the Carvamonos dealership.

Revision ID: dd_partner_vehicle_dealership
Revises: dc_partner_vehicle_details
Create Date: 2026-12-15
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "dd_partner_vehicle_dealership"
down_revision: Union[str, None] = "dc_partner_vehicle_details"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "partner_vehicles",
        sa.Column("dealership_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index("ix_partner_vehicles_dealership", "partner_vehicles", ["dealership_id"])
    op.create_foreign_key(
        "fk_partner_vehicles_dealership",
        "partner_vehicles",
        "dealerships",
        ["dealership_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.execute(
        """
        UPDATE partner_vehicles
        SET dealership_id = (
            SELECT id FROM dealerships
            WHERE slug IN ('carvamonos', 'carvaminos') AND is_active
            LIMIT 1
        )
        WHERE dealership_id IS NULL
        """
    )


def downgrade() -> None:
    op.drop_constraint("fk_partner_vehicles_dealership", "partner_vehicles", type_="foreignkey")
    op.drop_index("ix_partner_vehicles_dealership", table_name="partner_vehicles")
    op.drop_column("partner_vehicles", "dealership_id")
