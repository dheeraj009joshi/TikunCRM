"""
Background task for strictly READ-ONLY Meta (Facebook) Ads metrics, creatives, and activity sync.
"""
import logging

from app.core.config import settings
from app.db.database import async_session_maker
from app.services.meta_insights_sync_service import sync_meta_ads_readonly

logger = logging.getLogger(__name__)


async def run_meta_ads_sync():
    """Scheduled periodic read-only sync of Meta Ads metrics + creatives + activities.

    Runs every ~15 minutes (META_SYNC_INTERVAL_MINUTES) so campaigns that go live
    in Meta Ads Manager are pulled into TikunCRM on Meta's Insights refresh cadence,
    not only when the first lead arrives.
    """
    if not (settings.meta_access_token or "").strip() or not settings.meta_ad_account_ids_list:
        return
    try:
        from app.services.campaign_settings_service import get_campaign_settings
        async with async_session_maker() as db:
            cfg = await get_campaign_settings(db)
            if not cfg.get("metrics_sync_enabled", True):
                logger.info("Meta Ads metrics sync is paused in Campaign Settings; skipping.")
                return
            # 40 days covers MTD + prior-month edge so selected ranges stay fresh
            result = await sync_meta_ads_readonly(
                db,
                days_back=40,
                include_creatives=True,
                include_activities=True,
            )
            logger.info(
                "Meta Ads read-only sync completed: accounts=%s matched=%s spend_rows=%s creatives=%s changes=%s",
                result.get("accounts_synced"),
                result.get("campaigns_matched"),
                result.get("spend_rows_upserted"),
                result.get("creatives_upserted"),
                result.get("changes_logged"),
            )
    except Exception:
        logger.exception("Meta Ads read-only sync task failed")


async def run_meta_leads_fallback_poll():
    """Safety fallback poller (every 3 min) for Meta Lead Ads across all assigned Pages."""
    if not (settings.meta_access_token or "").strip():
        return
    try:
        from app.services.campaign_settings_service import get_campaign_settings
        from app.services.meta_lead_ingestion_service import poll_recent_meta_leads
        async with async_session_maker() as db:
            cfg = await get_campaign_settings(db)
            if not cfg.get("leads_sync_enabled", True):
                logger.debug("Meta Lead Ads receiving is paused in Campaign Settings; skipping poll.")
                return
            res = await poll_recent_meta_leads(db, hours_back=24)
            if res.get("created") or res.get("repeats"):
                logger.info(
                    "Meta Lead Ads fallback poll: pages=%s created=%s repeats=%s dupes=%s",
                    res.get("pages_checked"),
                    res.get("created"),
                    res.get("repeats"),
                    res.get("duplicates"),
                )
    except Exception:
        logger.exception("Meta Lead Ads fallback poll failed")
