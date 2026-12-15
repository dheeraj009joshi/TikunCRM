"""Twice-a-day pull of partner store inventory."""
import logging

logger = logging.getLogger(__name__)


async def run_partner_inventory_sync() -> None:
    from app.db.database import get_background_session_maker
    from app.services.partner_inventory import sync_partner_inventory

    async with get_background_session_maker()() as db:
        summary = await sync_partner_inventory(db)
    logger.info(
        "Partner inventory sync: %s stores, %s vehicles saved, %s marked sold, %s feeds failed",
        summary["stores"],
        summary["vehicles"],
        summary["sold"],
        summary["failed"],
    )
