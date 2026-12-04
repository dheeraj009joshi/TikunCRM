"""
Customer Service — find-or-create, deduplication, 360 view.
"""
import logging
import re
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

from sqlalchemy import String, and_, cast, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.customer import Customer
from app.models.lead import Lead
from app.models.lead_campaign import LeadCampaign
from app.models.lead_stage import LeadStage
from app.models.showroom_visit import ShowroomVisit

logger = logging.getLogger(__name__)


def normalize_phone(phone: Optional[str]) -> Optional[str]:
    """Strip non-digit chars (keep leading +)."""
    if not phone:
        return None
    cleaned = re.sub(r"[^\d+]", "", phone.strip())
    return cleaned or None


class CustomerService:
    """Service for customer deduplication and management."""

    @staticmethod
    async def find_or_create(
        db: AsyncSession,
        phone: Optional[str],
        email: Optional[str],
        first_name: str,
        last_name: Optional[str] = None,
        source: Optional[str] = None,
        **extra_fields: Any,
    ) -> Tuple[Customer, bool]:
        """
        Find existing customer by phone (priority) or email.
        If not found, create a new one.
        Returns (customer, was_created).
        """
        normalized_phone = normalize_phone(phone)
        existing: Optional[Customer] = None

        # Priority 1: match by phone
        if normalized_phone:
            result = await db.execute(
                select(Customer).where(Customer.phone == normalized_phone)
            )
            existing = result.scalar_one_or_none()

        # Priority 2: match by email
        if not existing and email:
            result = await db.execute(
                select(Customer).where(func.lower(Customer.email) == email.strip().lower())
            )
            existing = result.scalar_one_or_none()

        if existing:
            # Update any missing fields on the existing customer
            if not existing.phone and normalized_phone:
                existing.phone = normalized_phone
            if not existing.email and email:
                existing.email = email.strip().lower()
            if not existing.last_name and last_name:
                existing.last_name = last_name
            for field, value in extra_fields.items():
                if value is not None and hasattr(existing, field) and not getattr(existing, field):
                    setattr(existing, field, value)
            return existing, False

        # Create new customer
        customer = Customer(
            first_name=first_name,
            last_name=last_name,
            phone=normalized_phone,
            email=email.strip().lower() if email else None,
            source_first_touch=source,
            **{k: v for k, v in extra_fields.items() if v is not None and hasattr(Customer, k)},
        )
        db.add(customer)
        await db.flush()
        logger.info("Created new customer id=%s phone=%s email=%s", customer.id, normalized_phone, email)
        return customer, True

    @staticmethod
    async def get_customer(db: AsyncSession, customer_id: UUID) -> Optional[Customer]:
        result = await db.execute(select(Customer).where(Customer.id == customer_id))
        return result.scalar_one_or_none()

    @staticmethod
    def _build_search_filter(query: str):
        search = f"%{query}%"
        full_name = func.concat(Customer.first_name, " ", func.coalesce(Customer.last_name, ""))
        return or_(
            Customer.first_name.ilike(search),
            Customer.last_name.ilike(search),
            full_name.ilike(search),
            Customer.phone.ilike(search),
            Customer.email.ilike(search),
            Customer.city.ilike(search),
            Customer.state.ilike(search),
            Customer.postal_code.ilike(search),
        )

    @staticmethod
    async def search_customers(
        db: AsyncSession,
        query: str,
        page: int = 1,
        page_size: int = 20,
    ) -> Tuple[List[Customer], int]:
        """Search customers by name, phone, email, city, state, or ZIP."""
        filters = CustomerService._build_search_filter(query)
        count_q = select(func.count()).select_from(Customer).where(filters)
        total = (await db.execute(count_q)).scalar() or 0

        items_q = (
            select(Customer)
            .where(filters)
            .order_by(Customer.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        items = (await db.execute(items_q)).scalars().all()
        return items, total

    @staticmethod
    def _build_lead_filter(
        *,
        stage_id: Optional[UUID] = None,
        sold_only: Optional[bool] = None,
        has_checkin: Optional[bool] = None,
        source: Optional[str] = None,
        campaign_mapping_id: Optional[UUID] = None,
        partner_store_id: Optional[UUID] = None,
        partner_store_ids: Optional[List[UUID]] = None,
        assigned_to: Optional[UUID] = None,
        date_from: Optional[datetime] = None,
        date_to: Optional[datetime] = None,
        lost_reason: Optional[str] = None,
        include_sold_in_period: Optional[bool] = None,
    ):
        from app.models.appointment import Appointment
        from app.models.activity import Activity, ActivityType

        store_ids: List[UUID] = []
        if partner_store_ids:
            store_ids.extend(partner_store_ids)
        if partner_store_id is not None and partner_store_id not in store_ids:
            store_ids.append(partner_store_id)

        lead_conds = [Lead.customer_id == Customer.id]
        has_any = False

        if stage_id is not None:
            lead_conds.append(Lead.stage_id == stage_id)
            has_any = True
        if sold_only:
            conv_stages = select(LeadStage.id).where(LeadStage.name == "converted")
            lead_conds.append(
                or_(Lead.outcome == "converted", Lead.stage_id.in_(conv_stages))
            )
            has_any = True
        if has_checkin:
            # Match showroom visits in the selected date range (and partner store if filtered)
            visit_conds = [ShowroomVisit.lead_id == Lead.id]
            if date_from is not None:
                visit_conds.append(ShowroomVisit.checked_in_at >= date_from)
            if date_to is not None:
                visit_conds.append(ShowroomVisit.checked_in_at <= date_to)
            if store_ids:
                visit_conds.append(
                    or_(
                        Lead.partner_store_id.in_(store_ids),
                        Lead.sold_partner_store_id.in_(store_ids),
                        exists(
                            select(1).where(
                                Appointment.id == ShowroomVisit.appointment_id,
                                Appointment.partner_store_id.in_(store_ids),
                            )
                        ),
                    )
                )
            lead_conds.append(exists(select(1).where(*visit_conds)))
            has_any = True
        if source and source.strip():
            lead_conds.append(func.lower(cast(Lead.source, String)) == source.strip().lower())
            has_any = True
        if campaign_mapping_id is not None:
            lead_conds.append(
                or_(
                    Lead.campaign_mapping_id == campaign_mapping_id,
                    exists(
                        select(1).where(
                            LeadCampaign.lead_id == Lead.id,
                            LeadCampaign.campaign_mapping_id == campaign_mapping_id,
                        )
                    ),
                )
            )
            has_any = True
        if store_ids:
            lead_conds.append(
                or_(
                    Lead.partner_store_id.in_(store_ids),
                    Lead.sold_partner_store_id.in_(store_ids),
                    exists(
                        select(1).where(
                            Appointment.lead_id == Lead.id,
                            Appointment.partner_store_id.in_(store_ids),
                        )
                    ),
                )
            )
            has_any = True
        if assigned_to is not None:
            lead_conds.append(
                or_(
                    Lead.assigned_to == assigned_to,
                    Lead.secondary_salesperson_id == assigned_to,
                )
            )
            has_any = True
        if lost_reason and lost_reason.strip():
            # Match stored meta_data lost_reason or status-change / note activity text
            reason_terms = [t.strip() for t in lost_reason.strip().split("|") if t.strip()]
            reason_clauses = []
            for term in reason_terms:
                like_pat = f"%{term}%"
                reason_clauses.append(
                    Lead.meta_data["lost_reason"].astext.ilike(like_pat)
                )
                reason_clauses.append(
                    exists(
                        select(1).where(
                            Activity.lead_id == Lead.id,
                            Activity.type.in_([ActivityType.STATUS_CHANGED, ActivityType.NOTE_ADDED]),
                            or_(
                                Activity.description.ilike(like_pat),
                                Activity.meta_data["notes"].astext.ilike(like_pat),
                            ),
                        )
                    )
                )
            if reason_clauses:
                lead_conds.append(or_(*reason_clauses))
                has_any = True
        # Apply date_from/date_to to the relevant event timestamp:
        # - has_checkin: already applied to ShowroomVisit.checked_in_at above
        # - sold_only: apply to Lead.converted_at (fallback Lead.created_at)
        # - include_sold_in_period: include leads created in period OR sold (converted_at) in period
        # - default: apply to Lead.created_at
        if not has_checkin:
            if sold_only:
                if date_from is not None:
                    lead_conds.append(func.coalesce(Lead.converted_at, Lead.created_at) >= date_from)
                    has_any = True
                if date_to is not None:
                    lead_conds.append(func.coalesce(Lead.converted_at, Lead.created_at) <= date_to)
                    has_any = True
            elif include_sold_in_period and (date_from is not None or date_to is not None):
                conv_stages = select(LeadStage.id).where(LeadStage.name == "converted")
                is_conv_expr = or_(Lead.outcome == "converted", Lead.stage_id.in_(conv_stages))
                created_clauses = []
                sold_clauses = [is_conv_expr]
                if date_from is not None:
                    created_clauses.append(Lead.created_at >= date_from)
                    sold_clauses.append(func.coalesce(Lead.converted_at, Lead.created_at) >= date_from)
                if date_to is not None:
                    created_clauses.append(Lead.created_at <= date_to)
                    sold_clauses.append(func.coalesce(Lead.converted_at, Lead.created_at) <= date_to)
                lead_conds.append(or_(and_(*created_clauses), and_(*sold_clauses)))
                has_any = True
            else:
                if date_from is not None:
                    lead_conds.append(Lead.created_at >= date_from)
                    has_any = True
                if date_to is not None:
                    lead_conds.append(Lead.created_at <= date_to)
                    has_any = True

        if not has_any:
            return None
        return exists(select(1).where(*lead_conds))

    @staticmethod
    async def list_customers(
        db: AsyncSession,
        page: int = 1,
        page_size: int = 20,
        search: Optional[str] = None,
        postal_code: Optional[str] = None,
        stage_id: Optional[UUID] = None,
        sold_only: Optional[bool] = None,
        has_checkin: Optional[bool] = None,
        source: Optional[str] = None,
        campaign_mapping_id: Optional[UUID] = None,
        partner_store_id: Optional[UUID] = None,
        partner_store_ids: Optional[List[UUID]] = None,
        assigned_to: Optional[UUID] = None,
        date_from: Optional[datetime] = None,
        date_to: Optional[datetime] = None,
        lost_reason: Optional[str] = None,
    ) -> Tuple[List[Customer], int]:
        conditions = []
        if search and search.strip():
            conditions.append(CustomerService._build_search_filter(search.strip()))
        if postal_code and postal_code.strip():
            zip_digits = "".join(ch for ch in postal_code if ch.isdigit())[:5]
            if zip_digits:
                conditions.append(Customer.postal_code.ilike(f"{zip_digits}%"))
            else:
                conditions.append(Customer.postal_code.ilike(f"%{postal_code.strip()}%"))

        lead_filter = CustomerService._build_lead_filter(
            stage_id=stage_id,
            sold_only=sold_only,
            has_checkin=has_checkin,
            source=source,
            campaign_mapping_id=campaign_mapping_id,
            partner_store_id=partner_store_id,
            partner_store_ids=partner_store_ids,
            assigned_to=assigned_to,
            date_from=date_from,
            date_to=date_to,
            lost_reason=lost_reason,
        )
        if lead_filter is not None:
            conditions.append(lead_filter)

        count_q = select(func.count()).select_from(Customer)
        items_q = select(Customer)
        if conditions:
            for cond in conditions:
                count_q = count_q.where(cond)
                items_q = items_q.where(cond)

        total = (await db.execute(count_q)).scalar() or 0
        items_q = (
            items_q
            .order_by(Customer.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        items = (await db.execute(items_q)).scalars().all()
        return items, total

    @staticmethod
    async def list_customers_for_map(
        db: AsyncSession,
        search: Optional[str] = None,
        stage_id: Optional[UUID] = None,
        sold_only: Optional[bool] = None,
        has_checkin: Optional[bool] = None,
        source: Optional[str] = None,
        campaign_mapping_id: Optional[UUID] = None,
        partner_store_id: Optional[UUID] = None,
        partner_store_ids: Optional[List[UUID]] = None,
        assigned_to: Optional[UUID] = None,
        date_from: Optional[datetime] = None,
        date_to: Optional[datetime] = None,
        lost_reason: Optional[str] = None,
        include_sold_in_period: Optional[bool] = None,
    ) -> List[Customer]:
        """Return matching customers for ZIP-code map clustering."""
        q = select(Customer).order_by(Customer.created_at.desc())
        if search and search.strip():
            q = q.where(CustomerService._build_search_filter(search.strip()))
        lead_filter = CustomerService._build_lead_filter(
            stage_id=stage_id,
            sold_only=sold_only,
            has_checkin=has_checkin,
            source=source,
            campaign_mapping_id=campaign_mapping_id,
            partner_store_id=partner_store_id,
            partner_store_ids=partner_store_ids,
            assigned_to=assigned_to,
            date_from=date_from,
            date_to=date_to,
            lost_reason=lost_reason,
            include_sold_in_period=include_sold_in_period,
        )
        if lead_filter is not None:
            q = q.where(lead_filter)
        return list((await db.execute(q)).scalars().all())

    @staticmethod
    async def match_customers(
        db: AsyncSession,
        phone: Optional[str] = None,
        email: Optional[str] = None,
        limit: int = 5,
    ) -> List[Customer]:
        """
        Find customers matching phone (normalized, exact) or email (exact, case-insensitive).
        Name is not used for matching (lead name can vary). Returns up to `limit` distinct customers.
        """
        if not phone and not email:
            return []
        conditions = []
        normalized_phone = normalize_phone(phone)
        if normalized_phone:
            conditions.append(Customer.phone == normalized_phone)
        if email and email.strip():
            conditions.append(func.lower(Customer.email) == email.strip().lower())
        if not conditions:
            return []
        filter_or = or_(*conditions)
        q = (
            select(Customer)
            .where(filter_or)
            .order_by(Customer.created_at.desc())
            .limit(limit)
        )
        result = await db.execute(q)
        return list(result.scalars().unique().all())
