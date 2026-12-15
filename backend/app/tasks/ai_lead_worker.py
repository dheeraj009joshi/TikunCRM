"""Scheduled nudges for the chat lead worker."""
import logging

from app.core.config import settings

logger = logging.getLogger(__name__)


async def run_ai_lead_nudges() -> None:
    if not settings.ai_lead_worker_ready:
        return
    from app.db.database import get_background_session_maker
    from app.services.ai_lead_worker import run_due_nudges

    async with get_background_session_maker()() as db:
        sent = await run_due_nudges(db)
        await db.commit()
    if sent:
        logger.info("AI lead worker sent %s nudge(s)", sent)
