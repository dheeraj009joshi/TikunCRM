"""Sales Boss reviews, notifications, playground, and approved learning."""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import timedelta
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from app.core.access_scope import resolve_user_dealership_id
from app.core.permissions import UserRole
from app.core.timezone import utc_now
from app.models.appointment import Appointment, AppointmentStatus
from app.models.call_log import CallLog
from app.models.customer import Customer
from app.models.lead import Lead
from app.models.notification import NotificationType
from app.models.sales_boss import (
    SalesBossLearningProposal,
    SalesBossPlaybook,
    SalesBossPlaygroundMessage,
    SalesBossPlaygroundSession,
    SalesBossProposalStatus,
    SalesBossReview,
    SalesBossReviewStatus,
)
from app.models.showroom_visit import ShowroomVisit
from app.models.user import User
from app.services.notification_service import NotificationService
from app.services.sales_boss_playbook import PLAYGROUND_INSTRUCTIONS, default_playbook_payload
from app.services.sales_boss_scorer import (
    enrich_with_llm,
    extract_json_object,
    llm_complete,
    rule_score_call,
)

logger = logging.getLogger(__name__)

MANAGER_ROLES = {UserRole.SUPER_ADMIN, UserRole.DEALERSHIP_ADMIN, UserRole.DEALERSHIP_OWNER}


def is_manager(user: User) -> bool:
    return user.role in MANAGER_ROLES


def schedule_review(event_type: str, event_id: UUID) -> None:
    from app.core.config import settings

    if not settings.sales_boss_enabled:
        return
    asyncio.create_task(_run_review_background(event_type, event_id))


async def _run_review_background(event_type: str, event_id: UUID) -> None:
    from app.db.database import create_app_engine

    engine = create_app_engine(force_null_pool=True)
    session_maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    try:
        for attempt in range(8):
            await asyncio.sleep(0.4 * (attempt + 1))
            async with session_maker() as db:
                review = await SalesBossService.review_event(db, event_type, event_id)
                if review is not None:
                    await db.commit()
                    return
        logger.warning("Sales Boss review skipped; event not found %s %s", event_type, event_id)
    except Exception:
        logger.exception("Sales Boss background review failed for %s %s", event_type, event_id)
    finally:
        await engine.dispose()


class SalesBossService:
    @staticmethod
    async def dealership_id_for(db: AsyncSession, user: User) -> UUID:
        dealership_id = await resolve_user_dealership_id(db, user)
        if not dealership_id:
            raise ValueError("No dealership is available for Sales Boss")
        return dealership_id

    @staticmethod
    async def get_or_seed_playbook(db: AsyncSession, dealership_id: UUID, user_id: Optional[UUID] = None) -> SalesBossPlaybook:
        result = await db.execute(
            select(SalesBossPlaybook).where(
                SalesBossPlaybook.dealership_id == dealership_id,
                SalesBossPlaybook.is_active.is_(True),
            ).order_by(SalesBossPlaybook.version.desc())
        )
        playbook = result.scalars().first()
        if playbook:
            return playbook
        payload = default_playbook_payload()
        playbook = SalesBossPlaybook(
            dealership_id=dealership_id,
            version=1,
            instructions=payload["instructions"],
            scorecard=payload["scorecard"],
            examples=payload["examples"],
            is_active=True,
            source="seed",
            created_by=user_id,
        )
        db.add(playbook)
        await db.flush()
        return playbook

    @staticmethod
    async def review_event(db: AsyncSession, event_type: str, event_id: UUID) -> Optional[SalesBossReview]:
        existing = await db.execute(
            select(SalesBossReview).where(
                SalesBossReview.event_type == event_type,
                SalesBossReview.event_id == event_id,
            )
        )
        found = existing.scalar_one_or_none()
        if found:
            return found
        if event_type == "call":
            return await SalesBossService._review_call(db, event_id)
        if event_type == "appointment_set":
            return await SalesBossService._review_appointment(db, event_id, "appointment_set")
        if event_type == "appointment_no_show":
            return await SalesBossService._review_appointment(db, event_id, "appointment_no_show")
        if event_type == "showroom_checkout":
            return await SalesBossService._review_showroom(db, event_id)
        return None

    @staticmethod
    async def _review_call(db: AsyncSession, call_id: UUID) -> Optional[SalesBossReview]:
        call = (
            await db.execute(select(CallLog).where(CallLog.id == call_id))
        ).scalar_one_or_none()
        if not call or not call.transcript:
            return None
        lead = await SalesBossService._lead(db, call.lead_id)
        playbook = None
        dealership_id = call.dealership_id or (lead.dealership_id if lead else None)
        if dealership_id:
            playbook = await SalesBossService.get_or_seed_playbook(db, dealership_id)
        appointment = await SalesBossService._latest_appointment(db, call.lead_id)
        rule = rule_score_call(
            transcript=call.transcript,
            duration_seconds=int(call.duration_seconds or 0),
            outcome=call.outcome,
            has_appointment=bool(appointment),
            appointment_confirmed=bool(appointment and (appointment.confirmed_at or appointment.status == AppointmentStatus.CONFIRMED)),
            appointment_location=appointment.location if appointment else None,
            lead_language=lead.language if lead else None,
            scorecard=playbook.scorecard if playbook else None,
        )
        if rule.get("skipped"):
            review = SalesBossReview(
                dealership_id=dealership_id,
                lead_id=call.lead_id,
                agent_id=call.answered_by or call.user_id,
                playbook_id=playbook.id if playbook else None,
                event_type="call",
                event_id=call.id,
                language=rule.get("language") or "en",
                score=0,
                skipped=True,
                skip_reason=rule.get("skip_reason"),
                summary="Skipped voicemail or short call.",
                facts=rule.get("facts") or {},
            )
            db.add(review)
            await db.flush()
            return review

        lead_name = await SalesBossService._lead_name(db, lead)
        agent = await SalesBossService._user(db, call.answered_by or call.user_id)
        agent_name = f"{agent.first_name} {agent.last_name}".strip() if agent else "Agent"
        enriched = rule
        if playbook:
            enriched = await enrich_with_llm(
                playbook_instructions=playbook.instructions,
                examples=playbook.examples or [],
                transcript=call.transcript,
                rule_result=rule,
                lead_name=lead_name,
                agent_name=agent_name,
            )
        review = SalesBossService._store_review(
            dealership_id=dealership_id,
            lead_id=call.lead_id,
            agent_id=call.answered_by or call.user_id,
            playbook=playbook,
            event_type="call",
            event_id=call.id,
            result=enriched,
        )
        db.add(review)
        await db.flush()
        await SalesBossService._notify(db, review, lead_name)
        return review

    @staticmethod
    async def _review_appointment(db: AsyncSession, appointment_id: UUID, event_type: str) -> Optional[SalesBossReview]:
        appointment = (
            await db.execute(select(Appointment).where(Appointment.id == appointment_id))
        ).scalar_one_or_none()
        if not appointment:
            return None
        lead = await SalesBossService._lead(db, appointment.lead_id)
        dealership_id = appointment.dealership_id or (lead.dealership_id if lead else None)
        playbook = await SalesBossService.get_or_seed_playbook(db, dealership_id) if dealership_id else None
        misses = []
        if event_type == "appointment_set":
            if not appointment.location:
                misses.append({
                    "id": "named_one_store",
                    "level": "confirm",
                    "title": "Appointment saved without a store address",
                    "detail": "The CRM appointment has no location. Send one store and the address.",
                })
            if not appointment.confirmed_at and appointment.status != AppointmentStatus.CONFIRMED:
                misses.append({
                    "id": "confirmed_visit",
                    "level": "confirm",
                    "title": "Appointment is not confirmed",
                    "detail": "Unconfirmed visits show less often. Confirm day, hour, and store.",
                })
        else:
            misses.append({
                "id": "no_show",
                "level": "check_in",
                "title": "Customer no-showed",
                "detail": "Review confirmation, address text, and document ask before the visit.",
            })
        score = 100.0 if not misses else max(20.0, 100.0 - 25.0 * len(misses))
        result = {
            "language": (lead.language if lead and lead.language in {"es", "en"} else "en"),
            "score": score,
            "misses": misses,
            "scorecard_results": [],
            "hidden_objections": [],
            "next_line_en": "Confirm tomorrow at the same hour, text the one store address, and ask them to bring license, ID, and down payment.",
            "next_line_es": "Confirma mañana a la misma hora, manda la dirección de una sola tienda y pide licencia, ID y el pago inicial.",
            "summary": "Appointment set review." if event_type == "appointment_set" else "No-show review.",
            "facts": {
                "status": appointment.status.value if appointment.status else None,
                "location": appointment.location,
                "scheduled_at": appointment.scheduled_at.isoformat() if appointment.scheduled_at else None,
            },
        }
        review = SalesBossService._store_review(
            dealership_id=dealership_id,
            lead_id=appointment.lead_id,
            agent_id=appointment.scheduled_by or appointment.assigned_to,
            playbook=playbook,
            event_type=event_type,
            event_id=appointment.id,
            result=result,
        )
        db.add(review)
        await db.flush()
        await SalesBossService._notify(db, review, await SalesBossService._lead_name(db, lead))
        return review

    @staticmethod
    async def _review_showroom(db: AsyncSession, visit_id: UUID) -> Optional[SalesBossReview]:
        visit = (
            await db.execute(select(ShowroomVisit).where(ShowroomVisit.id == visit_id))
        ).scalar_one_or_none()
        if not visit:
            return None
        lead = await SalesBossService._lead(db, visit.lead_id)
        playbook = await SalesBossService.get_or_seed_playbook(db, visit.dealership_id)
        outcome = (visit.outcome.value if visit.outcome else "unknown").lower()
        misses = []
        if outcome in {"follow_up", "couldnt_qualify", "not_interested"}:
            misses.append({
                "id": "unsold_check_in",
                "level": "close",
                "title": f"Checked in and left as {outcome.replace('_', ' ')}",
                "detail": "Review qualification, hidden objections, and whether documents or a co-buyer were missing.",
            })
        score = 90.0 if outcome == "sold" else 45.0 if misses else 70.0
        result = {
            "language": (lead.language if lead and lead.language in {"es", "en"} else "en"),
            "score": score,
            "misses": misses,
            "scorecard_results": [],
            "hidden_objections": [],
            "next_line_en": "If they could not qualify, name the missing document or co-buyer and book the return visit before they leave.",
            "next_line_es": "Si no calificó, nombra el documento o co-comprador que falta y agenda el regreso antes de que se vaya.",
            "summary": f"Showroom checkout: {outcome.replace('_', ' ')}.",
            "facts": {"outcome": outcome, "notes": visit.notes},
        }
        review = SalesBossService._store_review(
            dealership_id=visit.dealership_id,
            lead_id=visit.lead_id,
            agent_id=visit.checked_in_by if hasattr(visit, "checked_in_by") else None,
            playbook=playbook,
            event_type="showroom_checkout",
            event_id=visit.id,
            result=result,
        )
        db.add(review)
        await db.flush()
        await SalesBossService._notify(db, review, await SalesBossService._lead_name(db, lead))
        return review

    @staticmethod
    def _store_review(*, dealership_id, lead_id, agent_id, playbook, event_type, event_id, result) -> SalesBossReview:
        return SalesBossReview(
            dealership_id=dealership_id,
            lead_id=lead_id,
            agent_id=agent_id,
            playbook_id=playbook.id if playbook else None,
            event_type=event_type,
            event_id=event_id,
            language=result.get("language") or "en",
            score=float(result.get("score") or 0),
            summary=result.get("summary"),
            next_line_en=result.get("next_line_en"),
            next_line_es=result.get("next_line_es"),
            misses=result.get("misses") or [],
            scorecard_results=result.get("scorecard_results") or [],
            hidden_objections=result.get("hidden_objections") or [],
            facts=result.get("facts") or {},
        )

    @staticmethod
    async def _notify(db: AsyncSession, review: SalesBossReview, lead_name: str) -> None:
        if review.skipped or not review.misses:
            return
        svc = NotificationService(db)
        title = f"Sales Boss: {lead_name}"
        message = review.summary or "Sales Boss found a miss on this lead."
        link = f"/sales-boss?review={review.id}"
        recipients = set()
        if review.agent_id:
            recipients.add(review.agent_id)
        if review.dealership_id:
            managers = (
                await db.execute(
                    select(User.id).where(
                        User.is_active.is_(True),
                        User.role.in_([UserRole.DEALERSHIP_ADMIN, UserRole.SUPER_ADMIN]),
                        or_(User.dealership_id == review.dealership_id, User.dealership_id.is_(None)),
                    )
                )
            ).scalars().all()
            severe = review.event_type in {"appointment_no_show", "showroom_checkout"} or review.score < 50
            if severe:
                recipients.update(managers)
        for user_id in recipients:
            await svc.create_notification(
                user_id=user_id,
                notification_type=NotificationType.SALES_COACHING,
                title=title,
                message=message[:400],
                link=link,
                related_id=review.lead_id,
                related_type="lead",
                send_push=True,
                send_email=False,
                send_sms=False,
            )
        review.notified_at = utc_now()

    @staticmethod
    async def list_reviews(
        db: AsyncSession,
        user: User,
        *,
        mine: bool = False,
        lead_id: Optional[UUID] = None,
        limit: int = 50,
    ) -> List[SalesBossReview]:
        query = select(SalesBossReview).where(SalesBossReview.skipped.is_(False)).order_by(SalesBossReview.created_at.desc()).limit(limit)
        if lead_id:
            query = query.where(SalesBossReview.lead_id == lead_id)
        elif mine or not is_manager(user):
            query = query.where(SalesBossReview.agent_id == user.id)
        elif user.dealership_id:
            query = query.where(
                or_(SalesBossReview.dealership_id == user.dealership_id, SalesBossReview.dealership_id.is_(None))
            )
        result = await db.execute(query)
        return list(result.scalars().all())

    @staticmethod
    async def get_review(db: AsyncSession, user: User, review_id: UUID) -> Optional[SalesBossReview]:
        review = (
            await db.execute(select(SalesBossReview).where(SalesBossReview.id == review_id))
        ).scalar_one_or_none()
        if not review:
            return None
        if not is_manager(user) and review.agent_id != user.id:
            return None
        return review

    @staticmethod
    async def overview(db: AsyncSession, user: User) -> Dict[str, Any]:
        dealership_id = await SalesBossService.dealership_id_for(db, user)
        playbook = await SalesBossService.get_or_seed_playbook(db, dealership_id, user.id)
        reviews = await SalesBossService.list_reviews(db, user, mine=not is_manager(user), limit=80)
        my_open = [r for r in reviews if r.agent_id == user.id and r.status == SalesBossReviewStatus.OPEN.value]
        open_reviews = [r for r in reviews if r.status == SalesBossReviewStatus.OPEN.value]
        avg = None
        scored = [r.score for r in reviews if not r.skipped]
        if scored:
            avg = round(sum(scored) / len(scored), 1)
        pending = 0
        team: List[Dict[str, Any]] = []
        if is_manager(user):
            pending = (
                await db.execute(
                    select(func.count()).select_from(SalesBossLearningProposal).where(
                        SalesBossLearningProposal.dealership_id == dealership_id,
                        SalesBossLearningProposal.status == SalesBossProposalStatus.PENDING.value,
                    )
                )
            ).scalar() or 0
            by_agent: Dict[Optional[UUID], List[SalesBossReview]] = {}
            for review in reviews:
                by_agent.setdefault(review.agent_id, []).append(review)
            for agent_id, rows in by_agent.items():
                agent = await SalesBossService._user(db, agent_id)
                team.append({
                    "agent_id": str(agent_id) if agent_id else None,
                    "agent_name": f"{agent.first_name} {agent.last_name}".strip() if agent else "Unassigned",
                    "reviews": len(rows),
                    "avg_score": round(sum(r.score for r in rows) / len(rows), 1),
                    "open": sum(1 for r in rows if r.status == SalesBossReviewStatus.OPEN.value),
                })
            team.sort(key=lambda row: row["avg_score"])
        briefs = [await SalesBossService.to_brief(db, r) for r in reviews[:12]]
        return {
            "open_reviews": len(open_reviews),
            "my_open_reviews": len(my_open),
            "pending_proposals": int(pending),
            "avg_score": avg,
            "playbook_version": playbook.version,
            "team": team,
            "recent": briefs,
        }

    @staticmethod
    async def to_brief(db: AsyncSession, review: SalesBossReview) -> Dict[str, Any]:
        lead = await SalesBossService._lead(db, review.lead_id)
        agent = await SalesBossService._user(db, review.agent_id)
        return {
            "id": review.id,
            "lead_id": review.lead_id,
            "lead_name": await SalesBossService._lead_name(db, lead),
            "agent_id": review.agent_id,
            "agent_name": f"{agent.first_name} {agent.last_name}".strip() if agent else None,
            "event_type": review.event_type,
            "language": review.language,
            "score": review.score,
            "status": review.status,
            "summary": review.summary,
            "miss_count": len(review.misses or []),
            "created_at": review.created_at,
        }

    @staticmethod
    async def to_detail(db: AsyncSession, review: SalesBossReview) -> Dict[str, Any]:
        brief = await SalesBossService.to_brief(db, review)
        brief.update({
            "event_id": review.event_id,
            "next_line_en": review.next_line_en,
            "next_line_es": review.next_line_es,
            "misses": review.misses or [],
            "scorecard_results": review.scorecard_results or [],
            "hidden_objections": review.hidden_objections or [],
            "facts": review.facts or {},
            "acknowledged_at": review.acknowledged_at,
        })
        return brief

    @staticmethod
    async def acknowledge(db: AsyncSession, user: User, review_id: UUID) -> Optional[SalesBossReview]:
        review = await SalesBossService.get_review(db, user, review_id)
        if not review:
            return None
        review.status = SalesBossReviewStatus.ACKNOWLEDGED.value
        review.acknowledged_at = utc_now()
        await db.flush()
        return review

    @staticmethod
    async def correct(db: AsyncSession, user: User, review_id: UUID, note: str) -> Optional[SalesBossLearningProposal]:
        review = await SalesBossService.get_review(db, user, review_id)
        if not review or not review.dealership_id:
            return None
        playbook = await SalesBossService.get_or_seed_playbook(db, review.dealership_id, user.id)
        proposed = (
            playbook.instructions.rstrip()
            + "\n\nLearned correction:\n"
            + note.strip()
        )
        examples = list(playbook.examples or [])
        examples.append({
            "language": review.language,
            "situation": review.summary or "Corrected review",
            "coaching": note.strip(),
            "next_line_es": review.next_line_es,
            "next_line_en": review.next_line_en,
        })
        proposal = SalesBossLearningProposal(
            dealership_id=review.dealership_id,
            playbook_id=playbook.id,
            review_id=review.id,
            created_by=user.id,
            reason=note.strip(),
            proposed_instructions=proposed,
            proposed_examples=examples[-12:],
        )
        review.status = SalesBossReviewStatus.CORRECTED.value
        db.add(proposal)
        await db.flush()
        return proposal

    @staticmethod
    async def apply_playbook(
        db: AsyncSession,
        user: User,
        dealership_id: UUID,
        instructions: str,
        examples: Optional[List[dict]],
        source: str,
    ) -> SalesBossPlaybook:
        current = await SalesBossService.get_or_seed_playbook(db, dealership_id, user.id)
        current.is_active = False
        nxt = SalesBossPlaybook(
            dealership_id=dealership_id,
            version=current.version + 1,
            instructions=instructions.strip(),
            scorecard=current.scorecard,
            examples=examples if examples is not None else current.examples,
            is_active=True,
            source=source,
            created_by=user.id,
        )
        db.add(nxt)
        await db.flush()
        return nxt

    @staticmethod
    async def list_proposals(db: AsyncSession, dealership_id: UUID) -> List[SalesBossLearningProposal]:
        result = await db.execute(
            select(SalesBossLearningProposal)
            .where(
                SalesBossLearningProposal.dealership_id == dealership_id,
                SalesBossLearningProposal.status == SalesBossProposalStatus.PENDING.value,
            )
            .order_by(SalesBossLearningProposal.created_at.desc())
        )
        return list(result.scalars().all())

    @staticmethod
    async def decide_proposal(db: AsyncSession, user: User, proposal_id: UUID, approve: bool) -> Optional[SalesBossLearningProposal]:
        proposal = (
            await db.execute(select(SalesBossLearningProposal).where(SalesBossLearningProposal.id == proposal_id))
        ).scalar_one_or_none()
        if not proposal or proposal.status != SalesBossProposalStatus.PENDING.value:
            return None
        proposal.decided_at = utc_now()
        proposal.decided_by = user.id
        if approve:
            await SalesBossService.apply_playbook(
                db,
                user,
                proposal.dealership_id,
                proposal.proposed_instructions,
                proposal.proposed_examples,
                source="approved_learning",
            )
            proposal.status = SalesBossProposalStatus.APPROVED.value
        else:
            proposal.status = SalesBossProposalStatus.REJECTED.value
        await db.flush()
        return proposal

    @staticmethod
    async def create_playground_session(
        db: AsyncSession, user: User, review_id: Optional[UUID] = None, title: Optional[str] = None
    ) -> SalesBossPlaygroundSession:
        dealership_id = await SalesBossService.dealership_id_for(db, user)
        session = SalesBossPlaygroundSession(
            dealership_id=dealership_id,
            user_id=user.id,
            review_id=review_id,
            title=title or "Playground",
        )
        db.add(session)
        await db.flush()
        playbook = await SalesBossService.get_or_seed_playbook(db, dealership_id, user.id)
        intro = (
            "I am Sales Boss. Tell me how you want calls coached.\n\n"
            "Examples:\n"
            "- If the customer asks what documents they need, treat it as credit worry and lock a visit.\n"
            "- Never leave a voicemail without the agent name, one store, and a callback time.\n"
            "- If they say they will call tomorrow, still lock a day, hour, and store.\n\n"
            "I will draft a playbook update. Nothing goes live until you approve it."
        )
        if review_id:
            review = await SalesBossService.get_review(db, user, review_id)
            if review:
                intro += f"\n\nCurrent review: {review.summary}"
        db.add(SalesBossPlaygroundMessage(session_id=session.id, role="assistant", content=intro))
        await db.flush()
        session.title = title or f"Playbook v{playbook.version}"
        return session

    @staticmethod
    async def get_playground_session(db: AsyncSession, user: User, session_id: UUID) -> Optional[Dict[str, Any]]:
        session = (
            await db.execute(select(SalesBossPlaygroundSession).where(SalesBossPlaygroundSession.id == session_id))
        ).scalar_one_or_none()
        if not session or (session.user_id != user.id and not is_manager(user)):
            return None
        messages = (
            await db.execute(
                select(SalesBossPlaygroundMessage)
                .where(SalesBossPlaygroundMessage.session_id == session.id)
                .order_by(SalesBossPlaygroundMessage.created_at)
            )
        ).scalars().all()
        pending = (
            await db.execute(
                select(SalesBossLearningProposal.id).where(
                    SalesBossLearningProposal.session_id == session.id,
                    SalesBossLearningProposal.status == SalesBossProposalStatus.PENDING.value,
                ).order_by(SalesBossLearningProposal.created_at.desc())
            )
        ).scalars().first()
        return {
            "id": session.id,
            "title": session.title,
            "review_id": session.review_id,
            "created_at": session.created_at,
            "updated_at": session.updated_at,
            "messages": [
                {"id": m.id, "role": m.role, "content": m.content, "created_at": m.created_at}
                for m in messages
            ],
            "pending_proposal_id": pending,
        }

    @staticmethod
    async def playground_reply(db: AsyncSession, user: User, session_id: UUID, content: str) -> Optional[Dict[str, Any]]:
        session = (
            await db.execute(select(SalesBossPlaygroundSession).where(SalesBossPlaygroundSession.id == session_id))
        ).scalar_one_or_none()
        if not session or session.user_id != user.id:
            return None
        db.add(SalesBossPlaygroundMessage(session_id=session.id, role="user", content=content.strip()))
        playbook = await SalesBossService.get_or_seed_playbook(db, session.dealership_id, user.id)
        history = (
            await db.execute(
                select(SalesBossPlaygroundMessage)
                .where(SalesBossPlaygroundMessage.session_id == session.id)
                .order_by(SalesBossPlaygroundMessage.created_at)
            )
        ).scalars().all()
        review_blob = ""
        if session.review_id:
            review = await SalesBossService.get_review(db, user, session.review_id)
            if review:
                review_blob = json.dumps(await SalesBossService.to_detail(db, review), default=str)
        system = (
            PLAYGROUND_INSTRUCTIONS
            + "\n\nCurrent live playbook:\n"
            + playbook.instructions
            + "\n\nDo not claim the live playbook already changed."
        )
        transcript = "\n".join(f"{m.role}: {m.content}" for m in history[-16:])
        raw = await llm_complete(system, f"Review context:\n{review_blob}\n\nChat:\n{transcript}\nmanager: {content}")
        parsed = extract_json_object(raw or "") or {}
        reply = str(parsed.get("reply") or raw or "I saved your note. Approve a proposal if I drafted one.")
        db.add(SalesBossPlaygroundMessage(session_id=session.id, role="assistant", content=reply))
        session.updated_at = utc_now()
        proposal = None
        if parsed.get("propose_update") and parsed.get("proposed_instructions"):
            proposal = SalesBossLearningProposal(
                dealership_id=session.dealership_id,
                playbook_id=playbook.id,
                session_id=session.id,
                review_id=session.review_id,
                created_by=user.id,
                reason=str(parsed.get("reason") or content)[:2000],
                proposed_instructions=str(parsed["proposed_instructions"]),
                proposed_examples=parsed.get("proposed_examples") if isinstance(parsed.get("proposed_examples"), list) else playbook.examples,
            )
            db.add(proposal)
        elif not parsed:
            proposal = SalesBossLearningProposal(
                dealership_id=session.dealership_id,
                playbook_id=playbook.id,
                session_id=session.id,
                review_id=session.review_id,
                created_by=user.id,
                reason=content.strip(),
                proposed_instructions=playbook.instructions.rstrip() + "\n\nPlayground instruction:\n" + content.strip(),
                proposed_examples=playbook.examples or [],
            )
            db.add(proposal)
        await db.flush()
        data = await SalesBossService.get_playground_session(db, user, session.id)
        if data and proposal:
            data["pending_proposal_id"] = proposal.id
        return data

    @staticmethod
    async def scan_recent_calls(db: AsyncSession, user: User, limit: int = 5) -> int:
        dealership_id = await SalesBossService.dealership_id_for(db, user)
        since = utc_now() - timedelta(days=14)
        calls = (
            await db.execute(
                select(CallLog)
                .where(
                    CallLog.transcript.is_not(None),
                    CallLog.created_at >= since,
                    or_(CallLog.dealership_id == dealership_id, CallLog.dealership_id.is_(None)),
                )
                .order_by(CallLog.created_at.desc())
                .limit(limit)
            )
        ).scalars().all()
        scored = 0
        for call in calls:
            review = await SalesBossService.review_event(db, "call", call.id)
            if review and not review.skipped:
                scored += 1
        return scored

    @staticmethod
    async def _lead(db: AsyncSession, lead_id: Optional[UUID]) -> Optional[Lead]:
        if not lead_id:
            return None
        return (
            await db.execute(select(Lead).options(selectinload(Lead.customer)).where(Lead.id == lead_id))
        ).scalar_one_or_none()

    @staticmethod
    async def _lead_name(db: AsyncSession, lead: Optional[Lead]) -> str:
        if not lead:
            return "Lead"
        customer = lead.customer
        if customer:
            return customer.full_name
        if lead.customer_id:
            customer = (await db.execute(select(Customer).where(Customer.id == lead.customer_id))).scalar_one_or_none()
            if customer:
                return customer.full_name
        return "Lead"

    @staticmethod
    async def _user(db: AsyncSession, user_id: Optional[UUID]) -> Optional[User]:
        if not user_id:
            return None
        return (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()

    @staticmethod
    async def _latest_appointment(db: AsyncSession, lead_id: Optional[UUID]) -> Optional[Appointment]:
        if not lead_id:
            return None
        return (
            await db.execute(
                select(Appointment).where(Appointment.lead_id == lead_id).order_by(Appointment.created_at.desc())
            )
        ).scalars().first()
