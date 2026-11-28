"""
Helpers for leads that are missing required partner-store fields (Sent To / Sold To).
"""
import logging
from typing import List, Optional

from sqlalchemy import and_, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import UserRole
from app.core.timezone import utc_now
from app.models.appointment import Appointment
from app.models.customer import Customer
from app.models.lead import Lead
from app.models.lead_stage import LeadStage
from app.models.notification import NotificationType
from app.models.showroom_visit import ShowroomVisit
from app.models.user import User

logger = logging.getLogger(__name__)


def action_required_condition():
    """SQLAlchemy WHERE predicate for leads missing Sent To or Sold To partner store."""
    converted_stage_subq = select(LeadStage.id).where(LeadStage.name == "converted")
    is_converted = or_(
        Lead.outcome == "converted",
        Lead.stage_id.in_(converted_stage_subq),
    )
    has_checkin = exists().where(ShowroomVisit.lead_id == Lead.id)
    return or_(
        and_(
            is_converted,
            or_(
                Lead.sold_partner_store_id.is_(None),
                Lead.partner_store_id.is_(None),
            ),
        ),
        and_(
            has_checkin,
            Lead.partner_store_id.is_(None),
        ),
    )


def missing_store_labels(
    *,
    is_converted: bool,
    has_checkin: bool,
    partner_store_id,
    sold_partner_store_id,
) -> List[str]:
    """Human-readable list of missing partner-store actions for a single lead."""
    missing: List[str] = []
    if (is_converted or has_checkin) and not partner_store_id:
        missing.append("Sent To")
    if is_converted and not sold_partner_store_id:
        missing.append("Sold To")
    return missing


async def sync_lead_partner_store_from_appointments(
    db: AsyncSession,
    lead: Lead,
    *,
    preferred_appointment: Optional[Appointment] = None,
    is_converted: bool = False,
) -> bool:
    """
    If a lead is missing partner_store_id (or sold_partner_store_id when converted),
    fill it from the linked/latest appointment's partner_store_id before flagging or
    snapshotting sold partner store.
    Returns True if the lead was updated.
    """
    updated = False
    store_id = lead.partner_store_id or lead.sold_partner_store_id

    if not store_id and preferred_appointment and preferred_appointment.partner_store_id:
        store_id = preferred_appointment.partner_store_id

    if not store_id:
        store_id = (
            await db.execute(
                select(Appointment.partner_store_id)
                .where(
                    Appointment.lead_id == lead.id,
                    Appointment.partner_store_id.is_not(None),
                )
                .order_by(Appointment.scheduled_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()

    if store_id:
        if not lead.partner_store_id:
            lead.partner_store_id = store_id
            if not lead.partner_connected_at:
                lead.partner_connected_at = utc_now()
            updated = True
        if is_converted and not lead.sold_partner_store_id:
            lead.sold_partner_store_id = store_id
            updated = True

    return updated


async def notify_missing_partner_store(
    db: AsyncSession,
    lead: Lead,
    actor: Optional[User],
    *,
    reason: str,
    is_converted: bool = False,
    has_checkin: bool = False,
) -> None:
    """
    Notify the user who checked in / sold the lead and dealership admins when
    Sent To or Sold To partner store is missing.
    """
    missing = missing_store_labels(
        is_converted=is_converted,
        has_checkin=has_checkin,
        partner_store_id=lead.partner_store_id,
        sold_partner_store_id=lead.sold_partner_store_id,
    )
    if not missing:
        return

    cust_row = (
        await db.execute(
            select(Customer.first_name, Customer.last_name).where(Customer.id == lead.customer_id)
        )
    ).first()
    lead_name = (
        f"{cust_row.first_name or ''} {cust_row.last_name or ''}".strip()
        if cust_row
        else "Lead"
    ) or "Lead"

    missing_text = " and ".join(missing)
    recipient_ids = set()
    if actor and actor.id:
        recipient_ids.add(actor.id)

    if lead.dealership_id:
        admins = (
            await db.execute(
                select(User.id).where(
                    User.dealership_id == lead.dealership_id,
                    User.is_active.is_(True),
                    User.role.in_([UserRole.DEALERSHIP_ADMIN, UserRole.DEALERSHIP_OWNER]),
                )
            )
        ).scalars().all()
        recipient_ids.update(admins)

    if not recipient_ids:
        return

    from app.services.notification_service import NotificationService

    notif_service = NotificationService(db)
    title = f"Action required: Set {missing_text} store"
    message = (
        f"{lead_name} was {reason} without a {missing_text} partner store. "
        "Open the lead to update it so reports stay accurate."
    )
    link = f"/leads/{lead.id}"

    for uid in recipient_ids:
        try:
            await notif_service.create_notification(
                user_id=uid,
                notification_type=NotificationType.SYSTEM,
                title=title,
                message=message,
                link=link,
                related_id=lead.id,
                related_type="lead",
                send_push=True,
                send_email=False,
                send_sms=False,
            )
        except Exception as exc:
            logger.warning("Failed to send action-required notification to %s: %s", uid, exc)
