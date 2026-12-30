"""
Tikun AI write actions — executed only after user confirms in chat.
Respects the same RBAC / dealership scope as the rest of the CRM:
- super_admin: all dealerships
- dealership_admin / owner: own dealership
- bdc: all leads in accessible dealerships (multi-store junction)
- salesperson: dealership leads (AI defaults search pool to mine)
"""
from __future__ import annotations

import logging
import re
from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.access_scope import (
    get_accessible_dealership_ids,
    user_can_access_dealership,
    user_can_access_lead,
)
from app.core.permissions import ARCHIVED_ROLES, Permission, UserRole, has_permission
from app.core.timezone import utc_now
from app.models.activity import Activity, ActivityType
from app.models.customer import Customer
from app.models.follow_up import FollowUp, FollowUpStatus
from app.models.lead import Lead
from app.models.notification import NotificationType
from app.models.user import User
from app.models.user_dealership_access import UserDealershipAccess
from app.services.activity import ActivityService
from app.services.lead_stage_service import LeadStageService
from app.services.notification_service import NotificationService, emit_activity_added, emit_badges_refresh

logger = logging.getLogger(__name__)

WRITE_TOOL_NAMES = frozenset(
    {"assign_leads", "update_lead_stages", "create_follow_ups", "add_lead_notes"}
)


async def _lead_labels(db: AsyncSession, lead_ids: List[UUID]) -> str:
    if not lead_ids:
        return "no leads"
    res = await db.execute(
        select(Lead).options(selectinload(Lead.customer)).where(Lead.id.in_(lead_ids))
    )
    names: List[str] = []
    for lead in res.scalars().all():
        customer = lead.customer
        if customer:
            names.append(f"{customer.first_name or ''} {customer.last_name or ''}".strip() or str(lead.id))
        else:
            names.append(str(lead.id))
    if not names:
        return f"{len(lead_ids)} lead(s)"
    if len(names) <= 6:
        return ", ".join(names)
    return ", ".join(names[:6]) + f" and {len(names) - 6} more"


def _parse_uuids(raw: Any) -> List[UUID]:
    out: List[UUID] = []
    if not raw:
        return out
    for item in raw:
        try:
            out.append(UUID(str(item)))
        except (ValueError, TypeError):
            continue
    return out


def _user_full_name(user: User) -> str:
    return f"{user.first_name or ''} {user.last_name or ''}".strip()


_NAME_END = r"(?![^\W\d_'-])"


def match_mentioned_users(content: str, users: List[Any]) -> List[Any]:
    """
    Resolve teammates named in a Copilot note.

    Matches CRM-style @First / @First Last, explicit "mention Name" phrasing,
    and unique full names so a prose note still notifies the right people.
    """
    if not content or not users:
        return []

    by_full: Dict[str, List[Any]] = {}
    by_first: Dict[str, List[Any]] = {}
    for user in users:
        full = _user_full_name(user).lower()
        first = (getattr(user, "first_name", None) or "").strip().lower()
        if full:
            by_full.setdefault(full, []).append(user)
        if first:
            by_first.setdefault(first, []).append(user)

    matched: Dict[Any, Any] = {}
    lower = content.lower()

    def _mark_unique(people: List[Any]) -> None:
        if len(people) == 1:
            person = people[0]
            matched[person.id] = person

    # Longest names first so @Kathleen Heredia-Duarte wins over @Kathleen.
    for full, people in sorted(by_full.items(), key=lambda item: len(item[0]), reverse=True):
        if re.search(rf"@{re.escape(full)}{_NAME_END}", lower):
            _mark_unique(people)
        if " " in full and re.search(rf"\b{re.escape(full)}\b", lower):
            _mark_unique(people)
        if re.search(
            rf"\b(?:mention(?:ed|ing)?|notify|notifying)\s+@?{re.escape(full)}{_NAME_END}",
            lower,
        ):
            _mark_unique(people)

    for first, people in by_first.items():
        if len(people) != 1:
            continue
        person = people[0]
        if person.id in matched:
            continue
        if re.search(rf"@{re.escape(first)}{_NAME_END}", lower):
            matched[person.id] = person
            continue
        if re.search(
            rf"\b(?:mention(?:ed|ing)?|notify|notifying)\s+@?{re.escape(first)}{_NAME_END}",
            lower,
        ):
            matched[person.id] = person

    return list(matched.values())


async def _lead_display_name(db: AsyncSession, lead: Lead) -> str:
    customer = getattr(lead, "customer", None)
    if customer is not None:
        name = (getattr(customer, "full_name", None) or "").strip()
        if name:
            return name
    if lead.customer_id:
        row = await db.execute(select(Customer).where(Customer.id == lead.customer_id))
        customer = row.scalar_one_or_none()
        if customer and customer.full_name:
            return customer.full_name
    return "Lead"


async def _mentionable_users_for_lead(db: AsyncSession, lead: Lead) -> List[User]:
    stmt = select(User).where(
        User.is_active == True,  # noqa: E712
        User.role.notin_(ARCHIVED_ROLES),
    )
    if lead.dealership_id:
        access_ids = select(UserDealershipAccess.user_id).where(
            UserDealershipAccess.dealership_id == lead.dealership_id
        )
        stmt = stmt.where(
            or_(
                User.dealership_id == lead.dealership_id,
                User.id.in_(access_ids),
                User.role == UserRole.SUPER_ADMIN,
            )
        )
    result = await db.execute(stmt)
    return list(result.scalars().all())


async def _notify_lead_assignment(
    db: AsyncSession,
    user: User,
    lead: Lead,
    assignee: User,
    previous_assignee_id: Optional[UUID],
) -> None:
    if previous_assignee_id == assignee.id:
        return
    try:
        await NotificationService(db).notify_lead_assigned(
            user_id=assignee.id,
            lead_name=await _lead_display_name(db, lead),
            lead_id=lead.id,
            assigned_by=_user_full_name(user) or "Tikun AI",
        )
    except Exception:
        logger.exception(
            "Failed to notify AI assignment of lead %s to user %s",
            lead.id,
            assignee.id,
        )


async def _write_ai_note(
    db: AsyncSession,
    user: User,
    lead: Lead,
    content: str,
    notification_service: NotificationService,
    performer_name: str,
) -> Activity:
    mentioned = match_mentioned_users(
        content, await _mentionable_users_for_lead(db, lead)
    )
    meta_data: Dict[str, Any] = {
        "content": content,
        "performer_name": performer_name,
        "via": "tikun_ai",
    }
    if mentioned:
        meta_data["mentioned_user_ids"] = [str(person.id) for person in mentioned]
        meta_data["mentioned_users"] = [
            {"id": str(person.id), "name": _user_full_name(person)}
            for person in mentioned
        ]

    note = Activity(
        lead_id=lead.id,
        user_id=user.id,
        dealership_id=lead.dealership_id,
        type=ActivityType.NOTE_ADDED,
        description=f"Note added by {performer_name} via Tikun AI",
        meta_data=meta_data,
    )
    db.add(note)
    await db.flush()

    lead_name = await _lead_display_name(db, lead)
    preview = content[:100] + "..." if len(content) > 100 else content
    notified = False
    for person in mentioned:
        if person.id == user.id:
            continue
        try:
            await notification_service.create_notification(
                user_id=person.id,
                notification_type=NotificationType.MENTION,
                title=f"You were mentioned by {performer_name}",
                message=f"In a note on lead: {lead_name}",
                link=f"/leads/{lead.id}?note={note.id}",
                related_id=lead.id,
                related_type="lead",
                meta_data={
                    "lead_id": str(lead.id),
                    "activity_id": str(note.id),
                    "lead_name": lead_name,
                    "mentioned_by": performer_name,
                    "note_preview": preview,
                    "via": "tikun_ai",
                },
                send_push=True,
                send_email=True,
                send_sms=True,
            )
            notified = True
        except Exception:
            logger.exception(
                "Failed to notify mention of user %s on lead %s",
                person.id,
                lead.id,
            )

    if notified:
        try:
            await emit_badges_refresh(notifications=True)
        except Exception:
            logger.exception("Failed to refresh notification badges after AI mention")

    try:
        await emit_activity_added(
            str(lead.id),
            str(lead.dealership_id) if lead.dealership_id else None,
            {
                "activity_id": str(note.id),
                "type": "note_added",
                "performer_name": performer_name,
                "content_preview": content[:100] if content else "",
                "has_mentions": bool(mentioned),
                "is_reply": False,
                "timestamp": utc_now().isoformat(),
            },
        )
    except Exception:
        logger.exception("Failed to emit AI note activity for lead %s", lead.id)

    return note


async def _user_dealership_scope(
    db: AsyncSession, user: User
) -> Optional[List[UUID]]:
    """None = unrestricted (super_admin). [] = none."""
    return await get_accessible_dealership_ids(db, user)


def _apply_user_dealership_filter(stmt, scope: Optional[List[UUID]]):
    if scope is None:
        return stmt
    if not scope:
        return stmt.where(User.id.is_(None))
    return stmt.where(User.dealership_id.in_(scope))


def _role_scope_note(user: User) -> str:
    if user.role == UserRole.SUPER_ADMIN:
        return "You can see all dealerships."
    if user.role == UserRole.BDC:
        return (
            "You can see all leads in your accessible dealerships "
            "(not limited to leads assigned to you)."
        )
    if user.role in (UserRole.DEALERSHIP_ADMIN, UserRole.DEALERSHIP_OWNER):
        return "You can see all leads in your dealership."
    if user.role == UserRole.SALESPERSON:
        return (
            "Default searches use your assigned leads (pool=mine); "
            "you can ask for all dealership leads."
        )
    return "Access is limited by your role."


async def resolve_salesperson(
    db: AsyncSession,
    user: User,
    *,
    user_id: Optional[str] = None,
    name: Optional[str] = None,
    for_dealership_id: Optional[UUID] = None,
) -> Optional[User]:
    scope = await _user_dealership_scope(db, user)

    if user_id:
        try:
            uid = UUID(str(user_id))
        except (ValueError, TypeError):
            return None
        res = await db.execute(
            select(User).where(User.id == uid, User.is_active == True)  # noqa: E712
        )
        candidate = res.scalar_one_or_none()
        if not candidate:
            return None
        if scope is not None and candidate.dealership_id not in scope:
            return None
        if for_dealership_id and candidate.dealership_id != for_dealership_id:
            return None
        return candidate

    if not name or not name.strip():
        return None
    q = name.strip()
    stmt = select(User).where(User.is_active == True)  # noqa: E712
    stmt = _apply_user_dealership_filter(stmt, scope)
    if for_dealership_id:
        if scope is not None and for_dealership_id not in scope:
            return None
        stmt = stmt.where(User.dealership_id == for_dealership_id)
    stmt = stmt.where(
        or_(
            User.first_name.ilike(f"%{q}%"),
            User.last_name.ilike(f"%{q}%"),
            func.concat(User.first_name, " ", User.last_name).ilike(f"%{q}%"),
        )
    ).limit(5)
    res = await db.execute(stmt)
    matches = list(res.scalars().all())
    if len(matches) == 1:
        return matches[0]
    ql = q.lower()
    for m in matches:
        full = f"{m.first_name or ''} {m.last_name or ''}".strip().lower()
        if full == ql:
            return m
    return matches[0] if matches else None


async def list_salespersons(
    db: AsyncSession, user: User, args: Optional[dict] = None
) -> Dict[str, Any]:
    """Assignable people in caller's dealership scope (BDC = all accessible stores)."""
    args = args or {}
    scope = await _user_dealership_scope(db, user)

    dealership_id = None
    if args.get("dealership_id"):
        try:
            dealership_id = UUID(str(args["dealership_id"]))
        except (ValueError, TypeError):
            return {"error": "Invalid dealership_id"}
        if not await user_can_access_dealership(db, user, dealership_id):
            return {"error": "Not authorized for this dealership"}

    stmt = select(User).where(
        User.is_active == True,  # noqa: E712
        User.role.in_(
            [
                UserRole.BDC,
                UserRole.SALESPERSON,
                UserRole.DEALERSHIP_ADMIN,
                UserRole.DEALERSHIP_OWNER,
                UserRole.SUPER_ADMIN,
            ]
        ),
    )
    if dealership_id:
        stmt = stmt.where(User.dealership_id == dealership_id)
    else:
        stmt = _apply_user_dealership_filter(stmt, scope)

    stmt = stmt.order_by(User.first_name).limit(100)
    res = await db.execute(stmt)
    people = [
        {
            "id": str(u.id),
            "name": f"{u.first_name or ''} {u.last_name or ''}".strip(),
            "role": u.role.value if hasattr(u.role, "value") else str(u.role),
            "dealership_id": str(u.dealership_id) if u.dealership_id else None,
        }
        for u in res.scalars().all()
    ]
    return {"salespersons": people, "scope_note": _role_scope_note(user)}


async def propose_assign_leads(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    if not has_permission(user.role, Permission.ASSIGN_LEAD_TO_SALESPERSON):
        return {"error": "You do not have permission to assign leads"}

    lead_ids = _parse_uuids(args.get("lead_ids"))
    if not lead_ids:
        return {"error": "lead_ids required"}

    for_dealership_id = None
    first = await db.execute(select(Lead).where(Lead.id == lead_ids[0]))
    first_lead = first.scalar_one_or_none()
    if first_lead and first_lead.dealership_id:
        if await user_can_access_dealership(db, user, first_lead.dealership_id):
            for_dealership_id = first_lead.dealership_id

    from app.services.ai_assistant_resolvers import ResolveError, resolve_person

    try:
        assignee = await resolve_person(
            db,
            user,
            user_id=args.get("assigned_to") or args.get("bdc_assigned_to_id"),
            name=args.get("assigned_to_name") or args.get("bdc_agent_name"),
        )
    except ResolveError as exc:
        return {"error": exc.message}

    assign_bdc = assignee.role == UserRole.BDC or bool(args.get("assign_bdc"))
    if assign_bdc and assignee.role != UserRole.BDC:
        return {"error": "BDC assignment requires a BDC agent."}
    if not assign_bdc and not has_permission(user.role, Permission.ASSIGN_LEAD_TO_SALESPERSON):
        return {"error": "You do not have permission to assign leads"}
    if assign_bdc and user.role not in (
        UserRole.SUPER_ADMIN,
        UserRole.DEALERSHIP_ADMIN,
        UserRole.DEALERSHIP_OWNER,
        UserRole.BDC,
    ):
        return {"error": "You do not have permission to assign a BDC agent"}

    target = "BDC agent" if assign_bdc else "owner"
    labels = await _lead_labels(db, lead_ids)
    return {
        "status": "pending_confirmation",
        "tool": "assign_leads",
        "summary": (
            f"Assign {labels} to {assignee.first_name} {assignee.last_name} ({target}). "
            "Nothing changes until you Allow."
        ),
        "args": {
            "lead_ids": [str(x) for x in lead_ids],
            "assigned_to": str(assignee.id),
            "assigned_to_name": f"{assignee.first_name or ''} {assignee.last_name or ''}".strip(),
            "assign_bdc": assign_bdc,
            "notes": args.get("notes"),
        },
    }


async def propose_update_stages(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    lead_ids = _parse_uuids(args.get("lead_ids"))
    if not lead_ids:
        return {"error": "lead_ids required"}

    from app.services.ai_assistant_resolvers import ResolveError, resolve_stage

    try:
        stage = await resolve_stage(
            db,
            user,
            stage_id=args.get("stage_id"),
            stage_name=args.get("stage_name") or args.get("stage"),
        )
    except ResolveError as exc:
        return {"error": exc.message}
    if not stage:
        return {"error": "Could not resolve stage. Call list_stages first."}

    if stage.is_terminal and user.role == UserRole.SALESPERSON:
        return {"error": "Only admins can move leads to terminal stages"}

    labels = await _lead_labels(db, lead_ids)
    return {
        "status": "pending_confirmation",
        "tool": "update_lead_stages",
        "summary": (
            f"Move {labels} to {stage.display_name}. Nothing changes until you Allow."
        ),
        "args": {
            "lead_ids": [str(x) for x in lead_ids],
            "stage_id": str(stage.id),
            "stage_name": stage.display_name,
            "notes": args.get("notes"),
        },
    }


async def propose_follow_ups(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    lead_ids = _parse_uuids(args.get("lead_ids"))
    if not lead_ids:
        return {"error": "lead_ids required"}

    due_raw = args.get("scheduled_at") or args.get("due_at")
    if not due_raw:
        return {"error": "scheduled_at (ISO datetime) is required"}
    try:
        if isinstance(due_raw, str):
            due = datetime.fromisoformat(due_raw.replace("Z", "+00:00"))
        else:
            return {"error": "scheduled_at must be an ISO string"}
    except ValueError:
        return {"error": f"Invalid scheduled_at: {due_raw}"}

    labels = await _lead_labels(db, lead_ids)
    note = (args.get("notes") or "Scheduled via Tikun AI").strip()
    return {
        "status": "pending_confirmation",
        "tool": "create_follow_ups",
        "summary": (
            f"Create a follow-up for {labels} at {due.isoformat()}"
            f"{f' with note: {note}' if note else ''}. Nothing changes until you Allow."
        ),
        "args": {
            "lead_ids": [str(x) for x in lead_ids],
            "scheduled_at": due.isoformat(),
            "notes": args.get("notes") or "Scheduled via Tikun AI",
        },
    }


async def execute_assign_leads(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    if not has_permission(user.role, Permission.ASSIGN_LEAD_TO_SALESPERSON):
        return {"ok": False, "error": "No permission to assign leads"}

    lead_ids = _parse_uuids(args.get("lead_ids"))
    try:
        assignee_id = UUID(str(args["assigned_to"]))
    except (KeyError, ValueError, TypeError):
        return {"ok": False, "error": "assigned_to required"}

    ures = await db.execute(select(User).where(User.id == assignee_id))
    assignee = ures.scalar_one_or_none()
    if not assignee:
        return {"ok": False, "error": "Assignee not found"}

    if not await user_can_access_dealership(db, user, assignee.dealership_id):
        return {"ok": False, "error": "Assignee is outside your dealership access"}

    ok, errors = 0, []
    assignment_notes = str(args.get("notes") or "").strip()
    notification_service = NotificationService(db)
    performer_name = _user_full_name(user) or "Tikun AI"
    for lid in lead_ids:
        res = await db.execute(
            select(Lead).options(selectinload(Lead.customer)).where(Lead.id == lid)
        )
        lead = res.scalar_one_or_none()
        if not lead:
            errors.append({"lead_id": str(lid), "error": "not found"})
            continue

        if not await user_can_access_lead(
            db, user, lead.dealership_id, lead.assigned_to
        ):
            errors.append({"lead_id": str(lid), "error": "no access"})
            continue

        # Same-store rule (matches POST /leads/{id}/assign for BDC/admin)
        if user.role != UserRole.SUPER_ADMIN:
            if not lead.dealership_id:
                errors.append({"lead_id": str(lid), "error": "lead has no dealership"})
                continue
            if assignee.dealership_id != lead.dealership_id:
                errors.append(
                    {
                        "lead_id": str(lid),
                        "error": "cannot assign to user in a different dealership",
                    }
                )
                continue

        name = f"{assignee.first_name} {assignee.last_name}"
        if args.get("assign_bdc") or assignee.role == UserRole.BDC:
            if user.role not in (
                UserRole.SUPER_ADMIN,
                UserRole.DEALERSHIP_ADMIN,
                UserRole.DEALERSHIP_OWNER,
                UserRole.BDC,
            ):
                errors.append({"lead_id": str(lid), "error": "no permission to assign BDC"})
                continue
            old_bdc = lead.bdc_assigned_to_id
            lead.bdc_assigned_to_id = assignee_id
            lead.last_activity_at = utc_now()
            await ActivityService.log_activity(
                db,
                activity_type=ActivityType.LEAD_ASSIGNED,
                description=(
                    f"BDC agent set to {name} by Tikun AI "
                    f"({user.first_name} {user.last_name})"
                ),
                user_id=user.id,
                lead_id=lead.id,
                dealership_id=lead.dealership_id,
                meta_data={
                    "bdc_assigned_to_id": str(assignee_id),
                    "old_bdc_assigned_to_id": str(old_bdc) if old_bdc else None,
                    "action": "assign_bdc",
                    "via": "tikun_ai",
                    "notes": args.get("notes"),
                },
            )
            await _notify_lead_assignment(db, user, lead, assignee, old_bdc)
        else:
            old = lead.assigned_to
            lead.assigned_to = assignee_id
            lead.clear_returned_to_pool_state()
            lead.last_activity_at = utc_now()
            await ActivityService.log_activity(
                db,
                activity_type=ActivityType.LEAD_ASSIGNED,
                description=(
                    f"Lead assigned to {name} by Tikun AI "
                    f"({user.first_name} {user.last_name})"
                ),
                user_id=user.id,
                lead_id=lead.id,
                dealership_id=lead.dealership_id,
                meta_data={
                    "assigned_to": str(assignee_id),
                    "via": "tikun_ai",
                    "notes": args.get("notes"),
                    "old_assigned_to": str(old) if old else None,
                },
            )
            await _notify_lead_assignment(db, user, lead, assignee, old)
        if assignment_notes:
            lead.last_activity_at = utc_now()
            await _write_ai_note(
                db,
                user,
                lead,
                assignment_notes,
                notification_service,
                performer_name,
            )
        ok += 1

    await db.flush()
    return {"ok": True, "assigned": ok, "errors": errors}


async def execute_update_stages(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    lead_ids = _parse_uuids(args.get("lead_ids"))
    try:
        stage_id = UUID(str(args["stage_id"]))
    except (KeyError, ValueError, TypeError):
        return {"ok": False, "error": "stage_id required"}

    stage = await LeadStageService.get_stage(db, stage_id)
    if not stage:
        return {"ok": False, "error": "Stage not found"}
    if stage.is_terminal and user.role == UserRole.SALESPERSON:
        return {"ok": False, "error": "Only admins can close leads"}

    ok, errors = 0, []
    for lid in lead_ids:
        res = await db.execute(select(Lead).where(Lead.id == lid))
        lead = res.scalar_one_or_none()
        if not lead:
            errors.append({"lead_id": str(lid), "error": "not found"})
            continue
        if not await user_can_access_lead(
            db, user, lead.dealership_id, lead.assigned_to
        ):
            errors.append({"lead_id": str(lid), "error": "no access"})
            continue
        try:
            await _apply_stage_change(db, user, lead, stage, args.get("notes"))
        except Exception as exc:
            logger.exception("AI stage change failed for lead %s", lid)
            errors.append({"lead_id": str(lid), "error": str(exc)})
            continue
        ok += 1

    await db.flush()
    return {"ok": True, "updated": ok, "errors": errors}


async def execute_create_follow_ups(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    lead_ids = _parse_uuids(args.get("lead_ids"))
    try:
        due = datetime.fromisoformat(str(args["scheduled_at"]).replace("Z", "+00:00"))
    except (KeyError, ValueError, TypeError):
        return {"ok": False, "error": "Invalid scheduled_at"}

    notes = args.get("notes") or "Scheduled via Tikun AI"
    ok, errors = 0, []
    for lid in lead_ids:
        res = await db.execute(select(Lead).where(Lead.id == lid))
        lead = res.scalar_one_or_none()
        if not lead:
            errors.append({"lead_id": str(lid), "error": "not found"})
            continue
        if not await user_can_access_lead(
            db, user, lead.dealership_id, lead.assigned_to
        ):
            errors.append({"lead_id": str(lid), "error": "no access"})
            continue
        assigned_to = (
            lead.bdc_assigned_to_id
            if user.role == UserRole.BDC and lead.bdc_assigned_to_id
            else (lead.assigned_to or user.id)
        )
        fu = FollowUp(
            lead_id=lid,
            assigned_to=assigned_to,
            scheduled_at=due,
            notes=notes,
            status=FollowUpStatus.PENDING,
        )
        db.add(fu)
        await db.flush()
        await ActivityService.log_activity(
            db,
            activity_type=ActivityType.FOLLOW_UP_SCHEDULED,
            description=(
                f"Follow-up scheduled for {due.strftime('%Y-%m-%d %H:%M')} via Tikun AI"
            ),
            user_id=user.id,
            lead_id=lid,
            dealership_id=lead.dealership_id,
            meta_data={"via": "tikun_ai", "scheduled_at": due.isoformat()},
        )
        lead_name = f"{lead.first_name or ''} {lead.last_name or ''}".strip() or "a lead"
        if not lead_name or lead_name == "a lead":
            lead_name = "a lead"
        try:
            await NotificationService(db).notify_follow_up_scheduled(
                user_id=assigned_to,
                lead_name=lead_name,
                lead_id=lead.id,
                follow_up_id=fu.id,
                scheduled_at=due,
                notes=notes,
                dealership_id=lead.dealership_id,
            )
        except Exception:
            logger.exception("Failed to notify AI follow-up for lead %s", lid)
        ok += 1

    await db.flush()
    return {"ok": True, "created": ok, "errors": errors}


async def execute_pending_actions(
    db: AsyncSession, user: User, actions: List[dict]
) -> Dict[str, Any]:
    results = []
    for action in actions:
        tool = action.get("tool")
        args = action.get("args") or {}
        if tool == "assign_leads":
            results.append({"tool": tool, **await execute_assign_leads(db, user, args)})
        elif tool == "update_lead_stages":
            results.append(
                {"tool": tool, **await execute_update_stages(db, user, args)}
            )
        elif tool == "create_follow_ups":
            results.append(
                {"tool": tool, **await execute_create_follow_ups(db, user, args)}
            )
        elif tool == "add_lead_notes":
            results.append({"tool": tool, **await execute_add_notes(db, user, args)})
        else:
            results.append({"tool": tool, "ok": False, "error": "Unknown action"})
    await db.commit()
    return {"results": results}


async def rank_leads_to_call(
    db: AsyncSession, user: User, args: dict
) -> Dict[str, Any]:
    """Same lead visibility as search_leads / GET /leads/."""
    from app.services.ai_assistant_service import AiAssistantService

    default_pool = "mine" if user.role in (UserRole.SALESPERSON, UserRole.BDC) else None
    search_args = {
        "pool": args.get("pool") if args.get("pool") is not None else default_pool,
        "is_active": True,
        "page_size": min(int(args.get("limit") or 15), 25),
        "has_ssn_stip": args.get("has_ssn_stip"),
        "has_dl_stip": args.get("has_dl_stip"),
        "has_license": args.get("has_license"),
        "is_business": args.get("is_business"),
        "down_min": args.get("down_min"),
        "down_max": args.get("down_max"),
        "dealership_id": args.get("dealership_id"),
    }
    search_args = {k: v for k, v in search_args.items() if v is not None}
    raw = await AiAssistantService._tool_search_leads(db, user, search_args)
    if raw.get("error"):
        return raw
    leads = raw.get("leads") or []

    ranked = []
    for lead in leads:
        score = 50
        reasons: List[str] = []
        if lead.get("has_ssn_stip") and lead.get("has_dl_stip"):
            score += 25
            reasons.append("SSN + DL stips ready")
        elif lead.get("has_dl_stip") or lead.get("has_ssn_stip"):
            score += 10
            reasons.append("partial stips")
        if lead.get("is_business") is True:
            score += 5
            reasons.append("business")
        dp = lead.get("down_payment")
        if dp is not None and 2000 <= float(dp) <= 5000:
            score += 15
            reasons.append(f"solid down ${float(dp):,.0f}")
        elif dp is not None and float(dp) >= 1000:
            score += 8
            reasons.append("has down payment")
        stage = (lead.get("stage") or "").lower()
        if "appointment" in stage or "follow" in stage or "interested" in stage:
            score += 12
            reasons.append(f"stage: {lead.get('stage')}")
        if "new" in stage or "contacted" in stage:
            score += 5
        ranked.append(
            {
                **lead,
                "priority_score": score,
                "reasons": reasons or ["in your accessible pipeline"],
                "rank": 0,
            }
        )

    ranked.sort(key=lambda x: x["priority_score"], reverse=True)
    for i, row in enumerate(ranked):
        row["rank"] = i + 1

    return {
        "total_considered": raw.get("total", len(ranked)),
        "ranked": ranked[: int(args.get("limit") or 10)],
        "filter_params": raw.get("filter_params") or search_args,
        "scope_note": _role_scope_note(user),
        "lead_ids": [row.get("id") for row in ranked[: int(args.get("limit") or 10)] if row.get("id")],
        "data_used": raw.get("data_used") or "active leads you can see",
    }


async def _apply_stage_change(db, user: User, lead: Lead, stage, notes: Optional[str]) -> None:
    """Apply the same core stage-change side effects as PATCH /leads/{id}/stage."""
    from datetime import timedelta, timezone

    from sqlalchemy import and_, or_

    from app.models.appointment import Appointment, AppointmentStatus
    from app.models.customer import Customer
    from app.models.showroom_visit import ShowroomVisit, ShowroomOutcome
    from app.services.follow_up_schedule_service import cancel_pending_follow_ups_for_lead
    from app.services.lead_milestones import mark_interested_if_reached

    old_stage = await LeadStageService.get_stage(db, lead.stage_id)
    lead.stage_id = stage.id
    lead.last_activity_at = utc_now()

    if stage.is_terminal:
        lead.is_active = False
        now_ts = utc_now()
        if stage.name == "converted":
            lead.outcome = "converted"
            lead.converted_at = now_ts
            lead.closed_at = now_ts
            from app.services.lead_action_required_service import (
                sync_lead_partner_store_from_appointments,
            )

            await sync_lead_partner_store_from_appointments(db, lead, is_converted=True)
            lead.snapshot_sold_partner()
            visit_dealership_id = lead.dealership_id or user.dealership_id
            if visit_dealership_id:
                recent_window_start = now_ts - timedelta(hours=48)
                visit_res = await db.execute(
                    select(ShowroomVisit)
                    .where(
                        ShowroomVisit.lead_id == lead.id,
                        or_(
                            ShowroomVisit.checked_out_at.is_(None),
                            and_(
                                ShowroomVisit.checked_in_at >= recent_window_start,
                                ShowroomVisit.checked_in_at <= now_ts + timedelta(hours=24),
                            ),
                        ),
                    )
                    .order_by(ShowroomVisit.checked_in_at.desc())
                    .limit(1)
                )
                existing_visit = visit_res.scalar_one_or_none()
                if existing_visit:
                    existing_visit.outcome = ShowroomOutcome.SOLD
                    if existing_visit.checked_out_at is None:
                        existing_visit.checked_out_at = now_ts
                        existing_visit.checked_out_by = user.id
                    if existing_visit.appointment_id:
                        appt_res = await db.execute(
                            select(Appointment).where(Appointment.id == existing_visit.appointment_id)
                        )
                        linked_appt = appt_res.scalar_one_or_none()
                        if linked_appt:
                            linked_appt.status = AppointmentStatus.SOLD
                            linked_appt.completed_at = linked_appt.completed_at or now_ts
                else:
                    db.add(
                        ShowroomVisit(
                            lead_id=lead.id,
                            dealership_id=visit_dealership_id,
                            checked_in_at=now_ts,
                            checked_out_at=now_ts,
                            checked_in_by=user.id,
                            checked_out_by=user.id,
                            outcome=ShowroomOutcome.SOLD,
                            notes=notes,
                        )
                    )
            cust = await db.execute(select(Customer).where(Customer.id == lead.customer_id))
            customer = cust.scalar_one_or_none()
            if customer:
                customer.lifetime_value += 1
        elif stage.name == "lost":
            lead.closed_at = now_ts
            lead.outcome = "lost"
            if notes and str(notes).strip():
                clean_reason = str(notes).strip()
                if clean_reason.lower().startswith("lost reason:"):
                    clean_reason = clean_reason[len("lost reason:") :].strip()
                meta = dict(lead.meta_data or {})
                meta["lost_reason"] = clean_reason
                lead.meta_data = meta
        else:
            lead.closed_at = now_ts
            lead.outcome = stage.name

    cancel_followup_stages = {"manager_review", "sold", "not_qualified", "lost"}
    if stage.is_terminal or stage.name.lower() in cancel_followup_stages:
        try:
            await cancel_pending_follow_ups_for_lead(db, lead.id)
        except Exception:
            logger.warning("Failed to cancel follow-ups for lead %s", lead.id)

    mark_interested_if_reached(
        lead,
        stage.name,
        when=lead.converted_at if stage.name == "converted" else None,
    )
    performer_name = f"{user.first_name} {user.last_name}"
    await ActivityService.log_lead_status_change(
        db,
        user_id=user.id,
        lead_id=lead.id,
        dealership_id=lead.dealership_id,
        old_status=old_stage.display_name if old_stage else "?",
        new_status=stage.display_name,
        performer_name=performer_name,
        notes=notes,
    )


async def propose_add_notes(db: AsyncSession, user: User, args: dict) -> Dict[str, Any]:
    lead_ids = _parse_uuids(args.get("lead_ids"))
    content = str(args.get("content") or args.get("note") or "").strip()
    if not lead_ids:
        return {"error": "lead_ids required"}
    if not content:
        return {"error": "Note text is required"}
    if len(content) > 5000:
        return {"error": "Note is too long"}
    labels = await _lead_labels(db, lead_ids)
    preview = content if len(content) <= 180 else content[:179] + "…"
    return {
        "status": "pending_confirmation",
        "tool": "add_lead_notes",
        "summary": (
            f"Add this note to {labels}: \"{preview}\". Nothing changes until you Allow."
        ),
        "args": {"lead_ids": [str(x) for x in lead_ids], "content": content},
    }


async def execute_add_notes(db: AsyncSession, user: User, args: dict) -> Dict[str, Any]:
    lead_ids = _parse_uuids(args.get("lead_ids"))
    content = str(args.get("content") or "").strip()
    if not lead_ids or not content:
        return {"ok": False, "error": "lead_ids and content required"}

    ok, errors = 0, []
    notification_service = NotificationService(db)
    performer_name = _user_full_name(user) or "Tikun AI"
    for lid in lead_ids:
        res = await db.execute(
            select(Lead).options(selectinload(Lead.customer)).where(Lead.id == lid)
        )
        lead = res.scalar_one_or_none()
        if not lead:
            errors.append({"lead_id": str(lid), "error": "not found"})
            continue
        if not await user_can_access_lead(db, user, lead.dealership_id, lead.assigned_to):
            errors.append({"lead_id": str(lid), "error": "no access"})
            continue
        from app.api.v1.endpoints.leads import auto_assign_on_first_activity

        await auto_assign_on_first_activity(db, lead, user, "note", notification_service)
        lead.last_activity_at = utc_now()
        await _write_ai_note(
            db,
            user,
            lead,
            content,
            notification_service,
            performer_name,
        )
        ok += 1
    await db.flush()
    return {"ok": True, "created": ok, "errors": errors}
