"""
Strictly READ-ONLY Meta (Facebook) Marketing API Sync Service.

IMPORTANT SAFETY INVARIANT:
This module ONLY executes HTTP GET requests against Meta Graph API using an
`ads_read` / View-Performance System User token. It NEVER creates, edits,
pauses, publishes, or deletes any object on Meta Ad Accounts.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID
import httpx
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.timezone import utc_now
from app.models.campaign_extensions import (
    CampaignChangeLog,
    CampaignPublication,
    CampaignSpendEntry,
    MetaAdCreative,
)
from app.models.campaign_mapping import CampaignMapping
from app.utils.timezone import DEFAULT_DEALERSHIP_TIMEZONE, get_zone, local_today

logger = logging.getLogger(__name__)

META_GRAPH_BASE = "https://graph.facebook.com/v21.0"

# Cache live FX rates in-process for 12 hours
_fx_cache: Dict[str, Tuple[float, float]] = {}  # currency -> (rate_to_usd, fetched_ts)
_FX_CACHE_TTL = 12 * 3600

# Meta activity event types we want to capture into Publications & Change Logs
_TRANSIENT_STATUS_VALUES = {
    "pending process",
    "pending review",
    "in process",
    "preapproved",
    "with issues",
}


def _extract_budget_usd(val: Any, fx_rate: float) -> Optional[str]:
    """Parse Meta budget old_value/new_value (int minor units or payment_amount dict) into '$XX.XX/day'."""
    if val is None:
        return None
    raw_num: Optional[float] = None
    suffix = "/day"
    if isinstance(val, (int, float)):
        raw_num = float(val)
    elif isinstance(val, dict):
        # Meta sends {'type': 'payment_amount', 'currency': 'INR', 'old_value': 100000, 'additional_value': 'Per day'}
        for key in ("new_value", "old_value", "value", "amount"):
            if isinstance(val.get(key), (int, float)):
                raw_num = float(val[key])
                break
        add_val = str(val.get("additional_value") or "").lower()
        if "lifetime" in add_val:
            suffix = " lifetime"
    elif isinstance(val, str):
        s = val.strip()
        try:
            raw_num = float(s)
        except ValueError:
            return s[:120]
    if raw_num is None:
        return None
    usd = round((raw_num / 100.0) * fx_rate, 2)
    return f"${usd:.2f}{suffix}"


def _parse_meta_targeting_list(val: Any) -> Dict[str, str]:
    """Flatten Meta's [{'content': 'Location:', 'children': [...]}] list into {label: text}."""
    out: Dict[str, str] = {}
    if not isinstance(val, list):
        return out
    for item in val:
        if not isinstance(item, dict):
            continue
        label = str(item.get("content") or "").strip().rstrip(":")
        children = item.get("children") or []
        if isinstance(children, list):
            text = ", ".join(str(c).strip() for c in children if c is not None and str(c).strip())
        else:
            text = str(children).strip()
        if label and text:
            out[label] = text
    return out


def _format_meta_targeting_diff(old_v: Any, new_v: Any) -> Tuple[Optional[str], Optional[str]]:
    """Return human-readable diff of ONLY the targeting fields that actually changed."""
    old_map = _parse_meta_targeting_list(old_v)
    new_map = _parse_meta_targeting_list(new_v)
    if not old_map and not new_map:
        return None, None
    all_keys = list(dict.fromkeys(list(old_map.keys()) + list(new_map.keys())))
    prev_parts: List[str] = []
    new_parts: List[str] = []
    for k in all_keys:
        ov = old_map.get(k)
        nv = new_map.get(k)
        if ov != nv:
            if k.lower() == "placements":
                def _short_pl(v: str) -> str:
                    has_fb = "facebook" in v.lower() or "feed on" in v.lower() or "marketplace" in v.lower()
                    has_ig = "instagram" in v.lower()
                    has_desk = "desktop" in v.lower()
                    has_mob = "mobile" in v.lower()
                    plats = " & ".join([p for p, ok in (("Facebook", has_fb), ("Instagram", has_ig)) if ok]) or "Meta"
                    devs = " + ".join([d for d, ok in (("Desktop", has_desk), ("Mobile", has_mob)) if ok]) or "All devices"
                    return f"{plats} ({devs})"
                if ov:
                    prev_parts.append(f"Placements: {_short_pl(ov)}")
                if nv:
                    new_parts.append(f"Placements: {_short_pl(nv)}")
            else:
                if ov:
                    prev_parts.append(f"{k}: {ov[:110]}")
                if nv:
                    new_parts.append(f"{k}: {nv[:110]}")
    if not prev_parts and not new_parts:
        return None, None
    return (" · ".join(prev_parts)[:400] or None), (" · ".join(new_parts)[:400] or None)


def _is_url_or_url_list(val: Any) -> bool:
    if isinstance(val, str):
        return "http://" in val or "https://" in val or "fbcdn.net" in val
    if isinstance(val, list):
        return any(isinstance(x, str) and ("http://" in x or "https://" in x or "fbcdn.net" in x) for x in val)
    return False


def _format_meta_activity(
    category: str,
    old_v: Any,
    new_v: Any,
    fx_rate: float,
) -> Tuple[bool, Optional[str], Optional[str]]:
    """
    Returns (should_keep, prev_val, new_val) in clean human-readable format.
    Filters out noisy transient review status changes and strips raw dicts / CDN URLs.
    """
    if category == "status":
        o_str = str(old_v).strip() if old_v is not None else ""
        n_str = str(new_v).strip() if new_v is not None else ""
        if o_str.lower() in _TRANSIENT_STATUS_VALUES or n_str.lower() in _TRANSIENT_STATUS_VALUES:
            return False, None, None
        if o_str and n_str and o_str.lower() == n_str.lower():
            return False, None, None
        return True, (o_str or None), (n_str or None)

    if category == "budget":
        prev_s = _extract_budget_usd(old_v, fx_rate)
        new_s = _extract_budget_usd(new_v, fx_rate)
        if prev_s and new_s and prev_s == new_s:
            return False, None, None
        return True, prev_s, new_s

    if category == "targeting":
        prev_s, new_s = _format_meta_targeting_diff(old_v, new_v)
        if not prev_s and not new_s:
            return False, None, None
        return True, prev_s, new_s

    if category == "creative":
        if _is_url_or_url_list(old_v) or _is_url_or_url_list(new_v):
            return True, "Previous ad creative", "Updated ad creative"

    if category in {"display_name", "name"}:
        def _name(v: Any) -> Optional[str]:
            if v is None:
                return None
            if isinstance(v, dict):
                for k in ("name", "new_value", "old_value", "value"):
                    if v.get(k):
                        return str(v.get(k)).strip()[:240] or None
                return None
            s = str(v).strip()
            return s[:240] or None

        return True, _name(old_v), _name(new_v)

    if category == "created":
        # create_campaign_group extras are usually budget composites — name comes from object_name
        return True, None, None

    # Generic fallback: never dump raw dicts/lists
    def _clean(v: Any) -> Optional[str]:
        if v is None:
            return None
        if isinstance(v, (dict, list)):
            return None
        s = str(v).strip()
        if "fbcdn.net" in s or s.startswith("http://") or s.startswith("https://"):
            return None
        return s[:240] or None

    return True, _clean(old_v), _clean(new_v)


def _is_status_going_inactive(prev_val: Optional[str], new_val: Optional[str]) -> bool:
    """True when a Meta status change is a pause/stop (not a go-live)."""
    n = (new_val or "").strip().lower()
    return n in {"inactive", "paused", "campaign paused", "ad set paused", "ad paused", "archived", "deleted"}


def _is_status_going_active(prev_val: Optional[str], new_val: Optional[str]) -> bool:
    n = (new_val or "").strip().lower()
    return n in {"active", "campaign active"}


def _human_pub_title(category: str, translated: str, actor: str, prev_val: Optional[str], new_val: Optional[str]) -> str:
    if category == "budget" and new_val:
        return f"Budget updated ({prev_val} → {new_val})" if prev_val else f"Budget set to {new_val}"
    if category == "targeting":
        return "Targeting updated"
    if category == "creative":
        return "Creative updated"
    if category in {"display_name", "name"}:
        if prev_val and new_val:
            return f"Renamed ({prev_val} → {new_val})"[:120]
        return "Campaign renamed"
    if category == "status" and new_val:
        if _is_status_going_active(prev_val, new_val):
            if not prev_val or (prev_val or "").lower() in {"unknown", "none", ""}:
                return "Created & launched"
            return "Relaunched"
        if _is_status_going_inactive(prev_val, new_val):
            return f"Paused ({prev_val} → {new_val})" if prev_val else f"Paused ({new_val})"
        return f"Status: {prev_val} → {new_val}" if prev_val else f"Status: {new_val}"
    if category == "created":
        return f"Created & launched as {new_val}"[:120] if new_val else "Created & launched"
    return f"{translated} ({actor})"[:120]


_TRACKED_ACTIVITY_EVENTS: Dict[str, Tuple[str, str]] = {
    # event_type -> (category, human label)
    "create_campaign_group": ("created", "Campaign created in Meta"),
    "update_campaign_budget": ("budget", "Campaign budget updated"),
    "update_ad_set_budget": ("budget", "Ad set budget updated"),
    "update_campaign_run_status": ("status", "Campaign status updated"),
    "update_ad_set_run_status": ("status", "Ad set status updated"),
    "update_ad_run_status": ("status", "Ad status updated"),
    "update_ad_set_target_spec": ("targeting", "Targeting updated"),
    "create_ad": ("creative", "New ad launched"),
    "update_ad_creative": ("creative", "Ad creative updated"),
    "update_ad_friendly_name": ("creative", "Ad renamed"),
    "update_campaign_name": ("display_name", "Campaign renamed"),
    "update_campaign_schedule": ("schedule", "Campaign schedule updated"),
    "update_ad_set_schedule": ("schedule", "Ad set schedule updated"),
    "update_ad_set_bidding": ("bidding", "Ad set bidding updated"),
}


async def get_rate_to_usd(currency: str) -> float:
    """Return multiplier converting 1 unit of `currency` into USD."""
    code = (currency or "USD").upper().strip()
    if code == "USD":
        return 1.0
    now_ts = time.time()
    cached = _fx_cache.get(code)
    if cached and (now_ts - cached[1]) < _FX_CACHE_TTL:
        return cached[0]

    # Try lightweight public FX API (read-only GET), fall back to config setting
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(f"https://open.er-api.com/v6/latest/{code}")
            if r.status_code == 200:
                usd_rate = r.json().get("rates", {}).get("USD")
                if usd_rate and float(usd_rate) > 0:
                    val = float(usd_rate)
                    _fx_cache[code] = (val, now_ts)
                    return val
    except Exception as exc:
        logger.debug("FX lookup fallback for %s: %s", code, exc)

    if code == "INR":
        return float(settings.meta_inr_to_usd_rate or 0.0118)
    return 1.0


def _parse_meta_dt(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    try:
        # Meta format: 2026-12-07T15:05:21+0000
        cleaned = raw.replace("+0000", "+00:00")
        if len(cleaned) >= 5 and (cleaned[-5] in ("+", "-")) and cleaned[-3] != ":":
            cleaned = cleaned[:-2] + ":" + cleaned[-2:]
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


async def sync_meta_video_assets(
    db: AsyncSession,
    client: httpx.AsyncClient,
    *,
    acct_id: str,
    fx_rate: float,
    since_d: date,
    until_d: date,
) -> int:
    """Pull every video Meta delivered inside each ad, day by day.

    One ad can rotate several videos. The ad creative only stores the current
    primary file, so delivery history has to come from the video_asset breakdown.
    """
    from sqlalchemy.orm.attributes import flag_modified

    rows = await _meta_get_paginated(
        client,
        f"{acct_id}/insights",
        {
            "level": "ad",
            "breakdowns": "video_asset",
            "time_increment": 1,
            "time_range": json.dumps({"since": since_d.isoformat(), "until": until_d.isoformat()}),
            "fields": (
                "ad_id,ad_name,campaign_id,date_start,spend,impressions,clicks,actions,"
                "video_p25_watched_actions,video_p50_watched_actions,"
                "video_p75_watched_actions,video_p100_watched_actions"
            ),
            "limit": 500,
        },
        max_pages=40,
    )
    if not rows:
        return 0

    creatives = list(
        (
            await db.execute(
                select(MetaAdCreative).where(MetaAdCreative.meta_ad_account_id == acct_id)
            )
        ).scalars().all()
    )
    by_ad = {c.meta_ad_id: c for c in creatives}
    # video_id -> daily date -> metrics, grouped per ad
    grouped: Dict[str, Dict[str, Dict[str, Dict[str, Any]]]] = defaultdict(lambda: defaultdict(dict))
    names: Dict[str, Dict[str, Dict[str, Optional[str]]]] = defaultdict(dict)

    for ins in rows:
        ad_id = str(ins.get("ad_id") or "")
        asset = ins.get("video_asset") or {}
        if isinstance(asset, str):
            try:
                asset = json.loads(asset)
            except Exception:
                asset = {}
        if not isinstance(asset, dict):
            continue
        video_id = str(asset.get("video_id") or "").strip()
        day = str(ins.get("date_start") or "")[:10]
        if not ad_id or not video_id or len(day) != 10:
            continue
        try:
            day_d = date.fromisoformat(day)
        except Exception:
            continue
        if day_d < since_d or day_d > until_d:
            continue
        spend = round(float(ins.get("spend") or 0) * fx_rate, 2)
        grouped[ad_id][video_id][day] = {
            "spend_usd": spend,
            "impressions": int(float(ins.get("impressions") or 0)),
            "clicks": int(float(ins.get("clicks") or 0)),
            "meta_leads": _extract_meta_leads(ins.get("actions")),
            "plays_3s": _extract_video_3s_views(ins.get("actions")),
            "plays_p25": _action_count(ins.get("video_p25_watched_actions")),
            "plays_p50": _action_count(ins.get("video_p50_watched_actions")),
            "plays_p75": _action_count(ins.get("video_p75_watched_actions")),
            "plays_p100": _action_count(ins.get("video_p100_watched_actions")),
        }
        names[ad_id][video_id] = {
            "video_name": (asset.get("video_name") or video_id).strip(),
            "thumbnail_url": asset.get("thumbnail_url"),
        }

    updated = 0
    for ad_id, videos in grouped.items():
        rec = by_ad.get(ad_id)
        if rec is None:
            continue
        assets = dict(rec.video_assets or {})
        for video_id, daily in videos.items():
            slot = dict(assets.get(video_id) or {})
            old_daily = dict(slot.get("daily") or {})
            # Replace only the days in this sync window so a short sync
            # does not erase older video history.
            for key in list(old_daily.keys()):
                try:
                    key_d = date.fromisoformat(str(key)[:10])
                except Exception:
                    continue
                if since_d <= key_d <= until_d:
                    old_daily.pop(key, None)
            old_daily.update(daily)
            meta = names[ad_id].get(video_id) or {}
            slot.update(
                {
                    "video_id": video_id,
                    "video_name": meta.get("video_name") or slot.get("video_name") or video_id,
                    "thumbnail_url": meta.get("thumbnail_url") or slot.get("thumbnail_url"),
                    "video_url": _watch_url(video_id),
                    "daily": old_daily,
                }
            )
            assets[video_id] = slot
        rec.video_assets = assets
        flag_modified(rec, "video_assets")
        if assets:
            rec.is_video = True
        updated += 1
    return updated


def _placement_label(platform: str, position: str) -> str:
    names = {
        ("facebook", "facebook_reels"): "Facebook Reels",
        ("facebook", "facebook_reels_overlay"): "Facebook Reels overlay",
        ("facebook", "facebook_stories"): "Facebook Stories",
        ("facebook", "feed"): "Facebook Feed",
        ("facebook", "instream_video"): "Facebook in-stream",
        ("facebook", "marketplace"): "Facebook Marketplace",
        ("facebook", "search"): "Facebook Search",
        ("instagram", "feed"): "Instagram Feed",
        ("instagram", "instagram_reels"): "Instagram Reels",
        ("instagram", "instagram_stories"): "Instagram Stories",
        ("instagram", "instagram_explore"): "Instagram Explore",
        ("instagram", "instagram_explore_grid_home"): "Instagram Explore",
        ("audience_network", "an_classic"): "Audience Network",
        ("audience_network", "rewarded_video"): "Audience Network rewarded",
        ("messenger", "messenger_inbox"): "Messenger inbox",
        ("messenger", "messenger_stories"): "Messenger Stories",
    }
    found = names.get((platform, position))
    if found:
        return found
    platform_name = (platform or "Placement").replace("_", " ").title()
    position_name = (position or "").replace("_", " ").title()
    if position_name.lower().startswith(platform_name.lower()):
        return position_name
    return f"{platform_name} {position_name}".strip()


async def sync_meta_placements(
    db: AsyncSession,
    client: httpx.AsyncClient,
    *,
    acct_id: str,
    fx_rate: float,
    since_d: date,
    until_d: date,
) -> int:
    """Pull spend, impressions, clicks, and leads by placement for each ad."""
    from sqlalchemy.orm.attributes import flag_modified

    rows = await _meta_get_paginated(
        client,
        f"{acct_id}/insights",
        {
            "level": "ad",
            "breakdowns": "publisher_platform,platform_position",
            "time_increment": 1,
            "time_range": json.dumps({"since": since_d.isoformat(), "until": until_d.isoformat()}),
            "fields": "ad_id,date_start,spend,impressions,clicks,actions",
            "limit": 500,
        },
        max_pages=40,
    )
    if not rows:
        return 0

    creatives = list(
        (
            await db.execute(
                select(MetaAdCreative).where(MetaAdCreative.meta_ad_account_id == acct_id)
            )
        ).scalars().all()
    )
    by_ad = {c.meta_ad_id: c for c in creatives}
    grouped: Dict[str, Dict[str, Dict[str, Dict[str, Any]]]] = defaultdict(lambda: defaultdict(dict))
    labels: Dict[str, Dict[str, Dict[str, str]]] = defaultdict(dict)

    for ins in rows:
        ad_id = str(ins.get("ad_id") or "")
        platform = str(ins.get("publisher_platform") or "").strip()
        position = str(ins.get("platform_position") or "").strip()
        day = str(ins.get("date_start") or "")[:10]
        if not ad_id or not platform or not position or len(day) != 10:
            continue
        try:
            day_d = date.fromisoformat(day)
        except Exception:
            continue
        if day_d < since_d or day_d > until_d:
            continue
        key = f"{platform}|{position}"
        grouped[ad_id][key][day] = {
            "spend_usd": round(float(ins.get("spend") or 0) * fx_rate, 2),
            "impressions": int(float(ins.get("impressions") or 0)),
            "clicks": int(float(ins.get("clicks") or 0)),
            "meta_leads": _extract_meta_leads(ins.get("actions")),
        }
        labels[ad_id][key] = {
            "publisher_platform": platform,
            "platform_position": position,
            "label": _placement_label(platform, position),
        }

    updated = 0
    for ad_id, slots in grouped.items():
        rec = by_ad.get(ad_id)
        if rec is None:
            continue
        stored = dict(rec.placement_metrics or {})
        for key, daily in slots.items():
            slot = dict(stored.get(key) or {})
            old_daily = dict(slot.get("daily") or {})
            for day_key in list(old_daily.keys()):
                try:
                    key_d = date.fromisoformat(str(day_key)[:10])
                except Exception:
                    continue
                if since_d <= key_d <= until_d:
                    old_daily.pop(day_key, None)
            old_daily.update(daily)
            meta = labels[ad_id].get(key) or {}
            slot.update(
                {
                    "publisher_platform": meta.get("publisher_platform") or slot.get("publisher_platform"),
                    "platform_position": meta.get("platform_position") or slot.get("platform_position"),
                    "label": meta.get("label") or slot.get("label") or key,
                    "daily": old_daily,
                }
            )
            stored[key] = slot
        rec.placement_metrics = stored
        flag_modified(rec, "placement_metrics")
        updated += 1
    return updated


async def sync_meta_ad_rankings(
    db: AsyncSession,
    client: httpx.AsyncClient,
    *,
    acct_id: str,
) -> int:
    """Store Meta's current quality, engagement, and conversion rankings."""
    rows = await _meta_get_paginated(
        client,
        f"{acct_id}/insights",
        {
            "level": "ad",
            "date_preset": "maximum",
            "fields": "ad_id,quality_ranking,engagement_rate_ranking,conversion_rate_ranking",
            "limit": 500,
        },
        max_pages=20,
    )
    if not rows:
        return 0
    creatives = list(
        (
            await db.execute(
                select(MetaAdCreative).where(MetaAdCreative.meta_ad_account_id == acct_id)
            )
        ).scalars().all()
    )
    by_ad = {c.meta_ad_id: c for c in creatives}
    updated = 0
    for row in rows:
        rec = by_ad.get(str(row.get("ad_id") or ""))
        if rec is None:
            continue
        rec.quality_ranking = row.get("quality_ranking") or None
        rec.engagement_rate_ranking = row.get("engagement_rate_ranking") or None
        rec.conversion_rate_ranking = row.get("conversion_rate_ranking") or None
        updated += 1
    return updated


async def sync_meta_ad_watch(
    db: AsyncSession,
    client: httpx.AsyncClient,
    *,
    acct_id: str,
    since_d: date,
    until_d: date,
) -> int:
    """Merge ThruPlays and average watch time onto each ad's daily metrics.

    Meta only returns these for the whole ad, not for each video inside it.
    """
    from sqlalchemy.orm.attributes import flag_modified

    rows = await _meta_get_paginated(
        client,
        f"{acct_id}/insights",
        {
            "level": "ad",
            "time_increment": 1,
            "time_range": json.dumps({"since": since_d.isoformat(), "until": until_d.isoformat()}),
            "fields": "ad_id,date_start,actions,video_thruplay_watched_actions,video_avg_time_watched_actions",
            "limit": 500,
        },
        max_pages=40,
    )
    if not rows:
        return 0
    creatives = list(
        (
            await db.execute(
                select(MetaAdCreative).where(MetaAdCreative.meta_ad_account_id == acct_id)
            )
        ).scalars().all()
    )
    by_ad = {c.meta_ad_id: c for c in creatives}
    touched = set()
    for row in rows:
        ad_id = str(row.get("ad_id") or "")
        day = str(row.get("date_start") or "")[:10]
        rec = by_ad.get(ad_id)
        if rec is None or len(day) != 10:
            continue
        daily = dict(rec.daily_metrics or {})
        slot = dict(daily.get(day) or {})
        slot["thru_plays"] = _action_count(row.get("video_thruplay_watched_actions"))
        slot["video_plays_3s"] = _extract_video_3s_views(row.get("actions")) or int(slot.get("video_plays_3s") or 0)
        if row.get("video_avg_time_watched_actions"):
            slot["avg_watch_seconds"] = _action_count(row.get("video_avg_time_watched_actions"))
        daily[day] = slot
        rec.daily_metrics = daily
        touched.add(ad_id)
    for ad_id in touched:
        flag_modified(by_ad[ad_id], "daily_metrics")
    return len(touched)


def _action_count(actions: Optional[List[Dict[str, Any]]]) -> int:
    if not actions:
        return 0
    total = 0
    for action in actions:
        try:
            total += int(float(action.get("value", 0) or 0))
        except Exception:
            continue
    return total


def _extract_meta_leads(actions: Optional[List[Dict[str, Any]]]) -> int:
    """Extract lead count from Meta insights `actions` array without double counting."""
    if not actions:
        return 0
    # Meta often returns both `lead` and `onsite_conversion.lead_grouped` with the same value.
    # Prefer `lead`; fall back to `onsite_conversion.lead_grouped`.
    lead_val = 0
    grouped_val = 0
    for a in actions:
        at = a.get("action_type")
        try:
            v = int(float(a.get("value", 0) or 0))
        except Exception:
            v = 0
        if at == "lead":
            lead_val += v
        elif at == "onsite_conversion.lead_grouped":
            grouped_val += v
    return lead_val if lead_val > 0 else grouped_val


def _extract_video_3s_views(actions: Optional[List[Dict[str, Any]]]) -> int:
    if not actions:
        return 0
    for a in actions:
        if a.get("action_type") == "video_view":
            try:
                return int(float(a.get("value", 0) or 0))
            except Exception:
                return 0
    return 0


def _summarize_targeting(targeting: Optional[Dict[str, Any]]) -> Optional[str]:
    if not targeting or not isinstance(targeting, dict):
        return None
    parts: List[str] = []
    geo = targeting.get("geo_locations") or {}
    loc_bits: List[str] = []
    for c in (geo.get("cities") or [])[:5]:
        name = c.get("name")
        rad = c.get("radius")
        unit = c.get("distance_unit", "mi")
        if name:
            loc_bits.append(f"{name} (+{rad}{unit})" if rad else name)
    for z in (geo.get("zips") or [])[:5]:
        k = z.get("name") or z.get("key")
        if k:
            loc_bits.append(str(k))
    for r in (geo.get("regions") or [])[:4]:
        if r.get("name"):
            loc_bits.append(r["name"])
    if not loc_bits and geo.get("countries"):
        loc_bits.extend(geo["countries"][:3])
    if loc_bits:
        parts.append("Locations: " + ", ".join(loc_bits))

    age_min = targeting.get("age_min")
    age_max = targeting.get("age_max")
    if age_min or age_max:
        parts.append(f"Age: {age_min or 18}–{age_max or '65+'}")

    locales = targeting.get("locales")
    if locales:
        lang_map = {
            6: "English",
            7: "Spanish",
            23: "Spanish",
            24: "English (US)",
            1001: "English",
            1002: "Spanish",
        }
        seen_langs: List[str] = []
        for l in locales[:4]:
            if str(l).isdigit():
                lbl = lang_map.get(int(l))
                if lbl and lbl not in seen_langs:
                    seen_langs.append(lbl)
        if seen_langs:
            parts.append("Lang: " + ", ".join(seen_langs))

    return " · ".join(parts) if parts else None


def _audience_names(raw: Any) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if isinstance(item, dict):
            name = str(item.get("name") or item.get("id") or "").strip()
            if not name:
                continue
            out.append({
                "id": str(item.get("id") or ""),
                "name": name[:180],
                "subtype": str(item.get("subtype") or ""),
            })
        elif item:
            out.append({"id": "", "name": str(item)[:180], "subtype": ""})
    return out


def _is_lookalike(aud: Dict[str, str]) -> bool:
    subtype = (aud.get("subtype") or "").upper()
    name = (aud.get("name") or "").lower()
    return subtype == "LOOKALIKE" or "lookalike" in name


def _structure_targeting(targeting: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Locations, age, lookalikes, and saved audiences from an ad set targeting spec."""
    if not targeting or not isinstance(targeting, dict):
        return {}
    geo = targeting.get("geo_locations") or {}
    locations: List[str] = []
    if isinstance(geo, dict):
        for city in (geo.get("cities") or [])[:8]:
            if not isinstance(city, dict) or not city.get("name"):
                continue
            rad = city.get("radius")
            unit = city.get("distance_unit") or "mi"
            locations.append(f"{city['name']} (+{rad}{unit})" if rad else str(city["name"]))
        for region in (geo.get("regions") or [])[:6]:
            if isinstance(region, dict) and region.get("name"):
                locations.append(str(region["name"]))
        for z in (geo.get("zips") or [])[:8]:
            if isinstance(z, dict):
                key = z.get("name") or z.get("key")
                if key:
                    locations.append(str(key))
        if not locations:
            for country in (geo.get("countries") or [])[:4]:
                locations.append(str(country))
        for custom in (geo.get("custom_locations") or [])[:4]:
            if isinstance(custom, dict):
                label = custom.get("name") or custom.get("address_string")
                if label:
                    locations.append(str(label))

    genders: List[str] = []
    for g in targeting.get("genders") or []:
        if g == 1:
            genders.append("Men")
        elif g == 2:
            genders.append("Women")

    lang_map = {6: "English", 7: "Spanish", 23: "Spanish", 24: "English (US)", 1001: "English", 1002: "Spanish"}
    languages: List[str] = []
    for locale in (targeting.get("locales") or [])[:6]:
        try:
            label = lang_map.get(int(locale))
        except (TypeError, ValueError):
            label = None
        if label and label not in languages:
            languages.append(label)

    saved = _audience_names(targeting.get("custom_audiences"))
    lookalikes = [a for a in saved if _is_lookalike(a)]
    specific = [a for a in saved if not _is_lookalike(a)]
    interests: List[str] = []
    for spec in targeting.get("flexible_spec") or []:
        if not isinstance(spec, dict):
            continue
        for bucket in ("interests", "behaviors", "life_events", "industries"):
            for item in spec.get(bucket) or []:
                if isinstance(item, dict) and item.get("name"):
                    interests.append(str(item["name"])[:80])
    interests = interests[:12]
    automation = targeting.get("targeting_automation") or {}
    advantage = bool(isinstance(automation, dict) and automation.get("advantage_audience") in (1, "1", True))
    return {
        "summary": _summarize_targeting(targeting),
        "age_min": targeting.get("age_min"),
        "age_max": targeting.get("age_max"),
        "genders": genders,
        "locations": locations,
        "languages": languages,
        "lookalikes": [{"id": a["id"], "name": a["name"]} for a in lookalikes],
        "specific_audiences": [{"id": a["id"], "name": a["name"]} for a in specific],
        "excluded_audiences": [
            {"id": a["id"], "name": a["name"]} for a in _audience_names(targeting.get("excluded_custom_audiences"))
        ],
        "interests": interests,
        "advantage_audience": advantage,
    }


async def _estimate_audience_size(
    client: httpx.AsyncClient,
    adset_id: str,
) -> Tuple[Optional[int], Optional[int]]:
    """Monthly people Meta says this ad set's targeting can reach."""
    token = (settings.meta_access_token or "").strip()
    if not token or not adset_id:
        return None, None
    url = f"{META_GRAPH_BASE}/{adset_id}/delivery_estimate"
    for extra in ({"optimization_goal": "LEAD_GENERATION"}, {}):
        try:
            resp = await client.get(url, params={"access_token": token, **extra})
        except Exception:
            return None, None
        if resp.status_code != 200:
            continue
        data = (resp.json() or {}).get("data") or []
        row = data[0] if data and isinstance(data[0], dict) else {}
        lo = row.get("estimate_mau_lower_bound")
        hi = row.get("estimate_mau_upper_bound")
        try:
            lo_i = int(lo) if lo is not None else None
            hi_i = int(hi) if hi is not None else None
        except (TypeError, ValueError):
            return None, None
        if lo_i is None and hi_i is None:
            continue
        return lo_i, hi_i
    return None, None


def _extract_creative_fields(creative: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Pull headline, primary text, CTA, thumbnail/image, and video metadata from a Meta creative."""
    out: Dict[str, Any] = {
        "creative_id": None,
        "headline": None,
        "primary_text": None,
        "description": None,
        "call_to_action": None,
        "thumbnail_url": None,
        "image_url": None,
        "video_id": None,
        "video_url": None,
        "is_video": False,
    }
    if not creative or not isinstance(creative, dict):
        return out

    out["creative_id"] = creative.get("id")
    out["headline"] = creative.get("title")
    out["primary_text"] = creative.get("body")
    out["call_to_action"] = creative.get("call_to_action_type")
    out["thumbnail_url"] = creative.get("thumbnail_url")
    out["image_url"] = creative.get("image_url")
    out["video_id"] = creative.get("video_id")

    oss = creative.get("object_story_spec") or {}
    if isinstance(oss, dict):
        vd = oss.get("video_data") or {}
        ld = oss.get("link_data") or {}
        if isinstance(vd, dict) and vd:
            out["is_video"] = True
            out["video_id"] = out["video_id"] or vd.get("video_id")
            out["headline"] = out["headline"] or vd.get("title")
            out["primary_text"] = out["primary_text"] or vd.get("message")
            out["description"] = out["description"] or vd.get("link_description")
            # Prefer full-resolution video poster image over Meta's tiny 64x64 thumbnail_url
            if vd.get("image_url"):
                out["image_url"] = vd.get("image_url")
                out["thumbnail_url"] = vd.get("image_url")
            cta = vd.get("call_to_action") or {}
            if isinstance(cta, dict):
                out["call_to_action"] = out["call_to_action"] or cta.get("type")
        if isinstance(ld, dict) and ld:
            out["headline"] = out["headline"] or ld.get("name")
            out["primary_text"] = out["primary_text"] or ld.get("message")
            out["description"] = out["description"] or ld.get("description")
            out["image_url"] = out["image_url"] or ld.get("picture")
            cta = ld.get("call_to_action") or {}
            if isinstance(cta, dict):
                out["call_to_action"] = out["call_to_action"] or cta.get("type")

    # object_story_spec.video_data.video_id is the file actually running in the ad.
    # The top-level creative.video_id is often a later wrapper of that same upload.
    if isinstance(oss, dict):
        vd_for_id = oss.get("video_data") if isinstance(oss.get("video_data"), dict) else {}
        if vd_for_id.get("video_id"):
            out["video_id"] = str(vd_for_id.get("video_id"))
    if out["video_id"]:
        out["is_video"] = True
        out["video_url"] = f"https://www.facebook.com/watch/?v={out['video_id']}"
    return out


def _creative_activity_asset_id(value: Any) -> Optional[str]:
    """Last id in a Meta update_ad_creative old/new list (creative id or video id)."""
    if isinstance(value, list) and value:
        last = str(value[-1]).strip()
        if last.isdigit() and len(last) >= 8:
            return last
    if isinstance(value, str) and value.strip().isdigit() and len(value.strip()) >= 8:
        return value.strip()
    return None


def _watch_url(video_id: Optional[str]) -> Optional[str]:
    vid = (video_id or "").strip()
    if not vid:
        return None
    return f"https://www.facebook.com/watch/?v={vid}"


def _creative_change_labels(old: Dict[str, Any], new: Dict[str, Any]) -> Tuple[Optional[str], Optional[str]]:
    """Human diff for a creative edit: video file and lead form, when they actually change."""
    old_bits: List[str] = []
    new_bits: List[str] = []
    old_video = (old.get("video_id") or "").strip()
    new_video = (new.get("video_id") or "").strip()
    if old_video or new_video:
        old_bits.append("Video: " + (old.get("video_title") or old_video or "previous"))
        new_label = new.get("video_title") or new_video or old.get("video_title") or "same"
        if old_video and new_video and old_video == new_video:
            new_bits.append("Same video: " + (new.get("video_title") or old.get("video_title") or new_video))
        else:
            new_bits.append("Video: " + new_label)
    old_form = (old.get("form_id") or "").strip()
    new_form = (new.get("form_id") or "").strip()
    if old_form and new_form and old_form != new_form:
        old_bits.append("Lead form: " + (old.get("form_name") or old_form))
        new_bits.append("Lead form: " + (new.get("form_name") or new_form))
    if not old_bits and not new_bits:
        return None, None
    return (" · ".join(old_bits) or None), (" · ".join(new_bits) or None)


def _form_ids_from_creative(creative: Any) -> List[str]:
    """Lead form ids attached to an ad creative (video, link, or dynamic creative)."""
    ids: List[str] = []

    def add_cta(cta: Any) -> None:
        if not isinstance(cta, dict):
            return
        value = cta.get("value")
        if not isinstance(value, dict):
            return
        fid = str(value.get("lead_gen_form_id") or "").strip()
        if fid and fid not in ids:
            ids.append(fid)

    if not isinstance(creative, dict):
        return ids
    oss = creative.get("object_story_spec") or {}
    if isinstance(oss, dict):
        for key in ("link_data", "video_data", "template_data"):
            block = oss.get(key)
            if not isinstance(block, dict):
                continue
            add_cta(block.get("call_to_action"))
            for child in block.get("child_attachments") or []:
                if isinstance(child, dict):
                    add_cta(child.get("call_to_action"))
    feed = creative.get("asset_feed_spec") or {}
    if isinstance(feed, dict):
        for cta in feed.get("call_to_actions") or []:
            add_cta(cta)
    return ids


# campaign_id -> (fetched_ts, detected language or None)
_campaign_form_lang_cache: Dict[str, Tuple[float, Optional[str]]] = {}


async def language_for_meta_campaign(
    campaign_id: str,
    client: Optional[httpx.AsyncClient] = None,
) -> Optional[str]:
    """
    Read the lead form attached to a Meta campaign and return 'en' or 'es'.
    None when the form cannot be read. Cached so repeated syncs do not re-fetch.
    """
    from app.services.meta_lead_ingestion_service import resolve_language_from_forms

    cid = str(campaign_id or "").strip()
    if cid.lower().startswith("c:"):
        cid = cid[2:].strip()
    if not cid:
        return None
    now_ts = time.time()
    cached = _campaign_form_lang_cache.get(cid)
    if cached and now_ts - cached[0] < (12 * 3600 if cached[1] else 30 * 60):
        return cached[1]

    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=20.0)
    detected: Optional[str] = None
    try:
        ads = await _meta_get_paginated(
            http,
            f"{cid}/ads",
            {
                "fields": "id,creative{object_story_spec,asset_feed_spec}",
                "limit": 50,
            },
            max_pages=2,
        )
        form_ids: List[str] = []
        for ad in ads:
            creative = ad.get("creative") if isinstance(ad, dict) else None
            for fid in _form_ids_from_creative(creative):
                if fid not in form_ids:
                    form_ids.append(fid)
        if form_ids:
            detected = await resolve_language_from_forms([(fid, 1, None) for fid in form_ids])
    except Exception:
        logger.exception("Failed to read lead form language for Meta campaign %s", cid)
        detected = None
    finally:
        if owns_client:
            await http.aclose()

    _campaign_form_lang_cache[cid] = (now_ts, detected)
    return detected


async def _lead_form_name(
    client: httpx.AsyncClient,
    form_id: Optional[str],
    cache: Dict[str, Dict[str, Any]],
) -> Optional[str]:
    if not form_id:
        return None
    key = f"form:{form_id}"
    if key in cache:
        return cache[key].get("form_name")
    resp = await client.get(
        f"{META_GRAPH_BASE}/{form_id}",
        params={"fields": "name", "access_token": settings.meta_access_token},
    )
    name = None
    if resp.status_code == 200:
        name = (resp.json().get("name") or "").strip() or None
    cache[key] = {"form_name": name}
    return name


async def _resolve_meta_creative_asset(
    client: httpx.AsyncClient,
    asset_id: Optional[str],
    cache: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    """Resolve a Meta creative-or-video id to the file that actually plays."""
    if not asset_id:
        return {}
    if asset_id in cache:
        return cache[asset_id]
    token = settings.meta_access_token
    result: Dict[str, Any] = {"asset_id": asset_id}
    resp = await client.get(
        f"{META_GRAPH_BASE}/{asset_id}",
        params={
            "fields": "id,title,name,video_id,thumbnail_url,object_story_spec",
            "access_token": token,
        },
    )
    data = resp.json() if resp.status_code == 200 else {}
    if resp.status_code == 200 and "error" not in data:
        oss = data.get("object_story_spec") or {}
        vd = oss.get("video_data") if isinstance(oss, dict) and isinstance(oss.get("video_data"), dict) else {}
        video_id = str(vd.get("video_id") or data.get("video_id") or "").strip() or None
        cta = vd.get("call_to_action") if isinstance(vd.get("call_to_action"), dict) else {}
        cta_val = cta.get("value") if isinstance(cta.get("value"), dict) else {}
        form_id = str(cta_val.get("lead_gen_form_id") or "").strip() or None
        result.update(
            {
                "video_id": video_id,
                "video_url": _watch_url(video_id),
                "thumbnail_url": vd.get("image_url") or data.get("thumbnail_url"),
                "title": (vd.get("title") or data.get("title") or data.get("name") or "").strip() or None,
                "form_id": form_id,
            }
        )
        if video_id:
            vr = await client.get(
                f"{META_GRAPH_BASE}/{video_id}",
                params={"fields": "title,picture", "access_token": token},
            )
            vdata = vr.json() if vr.status_code == 200 else {}
            if vr.status_code == 200 and "error" not in vdata:
                if vdata.get("title"):
                    result["video_title"] = str(vdata["title"]).strip()
                if vdata.get("picture") and not result.get("thumbnail_url"):
                    result["thumbnail_url"] = vdata.get("picture")
        if form_id:
            result["form_name"] = await _lead_form_name(client, form_id, cache)
    else:
        vr = await client.get(
            f"{META_GRAPH_BASE}/{asset_id}",
            params={"fields": "id,title,picture", "access_token": token},
        )
        vdata = vr.json() if vr.status_code == 200 else {}
        if vr.status_code == 200 and "error" not in vdata and vdata.get("id"):
            result.update(
                {
                    "video_id": asset_id,
                    "video_url": _watch_url(asset_id),
                    "video_title": (vdata.get("title") or "").strip() or None,
                    "thumbnail_url": vdata.get("picture"),
                }
            )
    cache[asset_id] = result
    return result


async def _meta_get_paginated(
    client: httpx.AsyncClient,
    path: str,
    params: Dict[str, Any],
    max_pages: int = 10,
) -> List[Dict[str, Any]]:
    """Strictly READ-ONLY paginated GET helper for Meta Graph API."""
    url = f"{META_GRAPH_BASE}/{path.lstrip('/')}"
    items: List[Dict[str, Any]] = []
    req_params = {**params, "access_token": settings.meta_access_token}
    page = 0
    while url and page < max_pages:
        resp = await client.get(url, params=req_params if page == 0 else None)
        if resp.status_code != 200:
            logger.warning("Meta GET %s failed (%s): %s", path, resp.status_code, resp.text[:400])
            break
        payload = resp.json()
        items.extend(payload.get("data") or [])
        url = (payload.get("paging") or {}).get("next")
        page += 1
    return items


def _match_campaign_mapping(
    meta_cid: str,
    meta_name: str,
    mappings: List[CampaignMapping],
) -> Optional[CampaignMapping]:
    """Match a Meta campaign to an existing CRM CampaignMapping."""
    # 1. Exact meta_campaign_id match
    for m in mappings:
        if m.meta_campaign_id and m.meta_campaign_id == meta_cid:
            return m

    clean_meta = (meta_name or "").strip().lower()
    if not clean_meta:
        return None

    # 2. Exact case-insensitive match on match_pattern or display_name
    for m in mappings:
        if (m.match_pattern or "").strip().lower() == clean_meta:
            return m
    for m in mappings:
        if (m.display_name or "").strip().lower() == clean_meta:
            return m

    # 3. Pattern match via CampaignMapping.matches()
    for m in sorted(mappings, key=lambda x: (x.priority, not x.is_active)):
        if m.matches(meta_name):
            return m

    return None


def _is_meta_active_status(status: Optional[str]) -> bool:
    return (status or "").strip().upper() == "ACTIVE"


async def refresh_meta_campaign_statuses(db: AsyncSession) -> Dict[str, Any]:
    """Pull the Meta campaign list and copy effective_status onto each mapping.

    Insights, creatives, and activities are left alone. Linked campaigns get
    is_active from Meta so the CRM cannot keep a paused campaign marked Active.
    """
    token = (settings.meta_access_token or "").strip()
    account_ids = settings.meta_ad_account_ids_list
    if not token or not account_ids:
        return {
            "ok": False,
            "configured": False,
            "message": "META_ACCESS_TOKEN or META_AD_ACCOUNT_IDS is not configured.",
            "updated": [],
        }

    all_mappings: List[CampaignMapping] = list(
        (await db.execute(select(CampaignMapping))).scalars().all()
    )
    now = utc_now()
    updated: List[Dict[str, Any]] = []

    async with httpx.AsyncClient(timeout=30.0) as client:
        for acct_id in account_ids:
            info_resp = await client.get(
                f"{META_GRAPH_BASE}/{acct_id}",
                params={"fields": "name", "access_token": token},
            )
            acct_name = acct_id
            if info_resp.status_code == 200:
                acct_name = (info_resp.json().get("name") or acct_id).strip()

            campaigns_raw = await _meta_get_paginated(
                client,
                f"{acct_id}/campaigns",
                {
                    "fields": "id,name,status,effective_status",
                    "limit": 200,
                },
            )
            for c in campaigns_raw:
                mcid = str(c.get("id") or "")
                mname = (c.get("name") or "").strip()
                if not mcid:
                    continue
                matched = _match_campaign_mapping(mcid, mname, all_mappings)
                if not matched:
                    continue
                new_status = (c.get("effective_status") or c.get("status") or "").strip()
                matched.meta_campaign_id = mcid
                matched.meta_ad_account_id = acct_id
                matched.meta_ad_account_name = acct_name
                if new_status:
                    matched.meta_status = new_status
                    matched.is_active = _is_meta_active_status(new_status)
                matched.meta_last_synced_at = now
                updated.append(
                    {
                        "display_name": matched.display_name,
                        "meta_status": matched.meta_status,
                        "is_active": matched.is_active,
                    }
                )

    await db.commit()
    return {"ok": True, "configured": True, "updated": updated}


async def _ensure_go_live_publication(
    db: AsyncSession,
    *,
    mapping: CampaignMapping,
    pubs_by_cm: Dict[UUID, List[CampaignPublication]],
    effective_at: datetime,
    previous_status: Optional[str],
    new_status: str,
) -> bool:
    """Create a 'Campaign went live' publication when Meta status flips to ACTIVE."""
    # Avoid duplicate go-live rows within ±30 minutes
    for p in pubs_by_cm.get(mapping.id, []):
        title = (p.title or "").lower()
        if "went live" in title or "campaign went live" in title:
            if abs((effective_at - p.published_at).total_seconds()) <= 1800:
                return False

    next_num = max((p.publication_number for p in pubs_by_cm.get(mapping.id, [])), default=0) + 1
    prev_label = (previous_status or "Unknown").replace("_", " ").title()
    is_first_launch = not previous_status or prev_label.lower() in {"unknown", "none", ""}
    title = "Created & launched" if is_first_launch else "Relaunched"
    camp_name = (mapping.display_name or mapping.meta_campaign_id or "Campaign").strip()
    pub = CampaignPublication(
        campaign_mapping_id=mapping.id,
        publication_number=next_num,
        title=title,
        notes=(
            f'Created in Meta as "{camp_name}"'
            if is_first_launch
            else "Synced from Meta Ads Manager when effective_status became ACTIVE"
        ),
        published_at=effective_at,
    )
    db.add(pub)
    await db.flush()
    pubs_by_cm.setdefault(mapping.id, []).append(pub)

    raw_key = f"meta:go_live:{mapping.meta_campaign_id}:{effective_at.isoformat()}"
    ev_key = hashlib.sha256(raw_key.encode()).hexdigest()[:48]
    db.add(
        CampaignChangeLog(
            campaign_mapping_id=mapping.id,
            publication_id=pub.id,
            category="status",
            scope="external",
            summary=(
                f'Created & launched as "{camp_name}"'
                if is_first_launch
                else f"Relaunched: {camp_name}"
            )[:255],
            previous_value=prev_label if not is_first_launch else None,
            new_value="Active",
            reason="Synced from Meta Ads Manager (status → ACTIVE)",
            effective_at=effective_at,
            is_manual=False,
            meta_event_key=ev_key,
        )
    )
    return True


_GENERIC_CREATIVE_VALUES = {"previous ad creative", "updated ad creative", "previous creative", "new creative"}


def _is_generated_creative_value(value: Optional[str]) -> bool:
    text = (value or "").strip().lower()
    if not text or text in _GENERIC_CREATIVE_VALUES:
        return True
    return text.startswith("lead form:") or text.startswith("video:") or text.startswith("same video:")


async def refresh_creative_video_history(db: AsyncSession, *, days_back: int = 120) -> Dict[str, Any]:
    """Re-read Meta creative edits and point each change at the video file that was live.

    update_ad_creative stores the old and new creative ids. Those creatives can
    share one video file and differ only by lead form, or they can be different
    videos. Existing logs had been stamped with whatever video is on the ad now.
    """
    token = (settings.meta_access_token or "").strip()
    account_ids = settings.meta_ad_account_ids_list
    if not token or not account_ids:
        return {"ok": False, "configured": False, "updated": 0}

    logs = list(
        (
            await db.execute(
                select(CampaignChangeLog).where(CampaignChangeLog.meta_event_key.is_not(None))
            )
        ).scalars().all()
    )
    logs_by_key = {lg.meta_event_key: lg for lg in logs if lg.meta_event_key}
    creatives = list((await db.execute(select(MetaAdCreative))).scalars().all())
    creatives_by_cid = {c.creative_id: c for c in creatives if c.creative_id}
    creatives_by_ad = {c.meta_ad_id: c for c in creatives if c.meta_ad_id}

    since_ts = int((utc_now() - timedelta(days=max(1, days_back))).timestamp())
    updated = 0
    asset_cache: Dict[str, Dict[str, Any]] = {}

    async with httpx.AsyncClient(timeout=40.0) as client:
        for acct_id in account_ids:
            acts = await _meta_get_paginated(
                client,
                f"{acct_id}/activities",
                {
                    "fields": "event_type,event_time,object_id,object_name,extra_data",
                    "since": since_ts,
                    "limit": 200,
                },
                max_pages=25,
            )
            per_ad_old: Dict[str, str] = {}
            per_ad_title: Dict[str, str] = {}
            create_keys: Dict[str, str] = {}
            for act in sorted(acts, key=lambda a: a.get("event_time") or ""):
                etype = act.get("event_type") or ""
                if etype not in {"update_ad_creative", "create_ad"}:
                    continue
                obj_id = str(act.get("object_id") or "")
                raw_key = f"meta:{acct_id}:{etype}:{obj_id}:{act.get('event_time')}"
                ev_key = hashlib.sha256(raw_key.encode()).hexdigest()[:48]
                log = logs_by_key.get(ev_key)
                extra_raw = act.get("extra_data")
                extra_obj: Any = None
                if extra_raw:
                    try:
                        extra_obj = json.loads(extra_raw) if isinstance(extra_raw, str) else extra_raw
                    except Exception:
                        extra_obj = None
                old_v = extra_obj.get("old_value") if isinstance(extra_obj, dict) else None
                new_v = extra_obj.get("new_value") if isinstance(extra_obj, dict) else None
                if etype == "create_ad":
                    if log:
                        create_keys[obj_id] = ev_key
                    continue
                old_asset = await _resolve_meta_creative_asset(
                    client, _creative_activity_asset_id(old_v), asset_cache
                )
                new_asset = await _resolve_meta_creative_asset(
                    client, _creative_activity_asset_id(new_v), asset_cache
                )
                if obj_id not in per_ad_old and old_asset.get("video_url"):
                    per_ad_old[obj_id] = old_asset["video_url"]
                    launch_title = (old_asset.get("video_title") or old_asset.get("video_id") or "").strip()
                    if launch_title:
                        per_ad_title[obj_id] = launch_title
                if not log:
                    continue
                video_url = new_asset.get("video_url") or old_asset.get("video_url")
                label_prev, label_new = _creative_change_labels(old_asset, new_asset)
                changed = False
                if video_url and log.video_url != video_url:
                    log.video_url = video_url
                    changed = True
                prev_now = (log.previous_value or "").strip()
                new_now = (log.new_value or "").strip()
                if label_prev and _is_generated_creative_value(prev_now):
                    if log.previous_value != label_prev:
                        log.previous_value = label_prev
                        changed = True
                if label_new and _is_generated_creative_value(new_now):
                    if log.new_value != label_new:
                        log.new_value = label_new
                        changed = True
                if changed:
                    updated += 1
                new_creative_id = _creative_activity_asset_id(new_v)
                row = creatives_by_cid.get(new_creative_id) if new_creative_id else None
                if row is None:
                    row = creatives_by_ad.get(obj_id)
                story_id = (new_asset.get("video_id") or "").strip()
                if row is not None and story_id and row.video_id != story_id:
                    row.video_id = story_id
                    row.video_url = _watch_url(story_id)
                    row.is_video = True

            for ad_id, ev_key in create_keys.items():
                log = logs_by_key.get(ev_key)
                launch_video = per_ad_old.get(ad_id)
                if not log:
                    continue
                if launch_video and log.video_url != launch_video:
                    log.video_url = launch_video
                    updated += 1
                launch_title = per_ad_title.get(ad_id)
                if launch_title and not (log.new_value or "").strip():
                    log.new_value = f"Video: {launch_title}"
                    updated += 1

    await db.commit()
    return {"ok": True, "configured": True, "updated": updated}


async def sync_meta_ads_readonly(
    db: AsyncSession,
    *,
    days_back: int = 7,
    include_creatives: bool = True,
    include_activities: bool = True,
) -> Dict[str, Any]:
    """
    Strictly READ-ONLY sync from configured Meta Ad Accounts into TikunCRM.

    - Pulls campaigns, daily insights (converted to USD), ad sets + creatives/videos,
      and Meta account activities (auto-grouped into Publications & Change Logs).
    - NEVER sends POST/PUT/DELETE requests to Meta.
    """
    token = (settings.meta_access_token or "").strip()
    account_ids = settings.meta_ad_account_ids_list
    if not token or not account_ids:
        return {
            "ok": False,
            "configured": False,
            "message": "META_ACCESS_TOKEN or META_AD_ACCOUNT_IDS is not configured.",
            "accounts_synced": 0,
        }

    days_back = max(1, min(int(days_back or 7), 186))
    now = utc_now()
    # Default calendar window uses dealership-local "today" so MTD / this-month
    # selections stay aligned when the sync host is not in US Eastern.
    today_d = local_today(DEFAULT_DEALERSHIP_TIMEZONE)
    since_d = today_d - timedelta(days=days_back - 1)

    # Load all existing CampaignMappings once
    all_mappings: List[CampaignMapping] = list(
        (await db.execute(select(CampaignMapping))).scalars().all()
    )

    summary: Dict[str, Any] = {
        "ok": True,
        "configured": True,
        "synced_at": now.isoformat(),
        "days_back": days_back,
        "accounts": [],
        "campaigns_matched": 0,
        "spend_rows_upserted": 0,
        "creatives_upserted": 0,
        "changes_logged": 0,
        "publications_created": 0,
    }

    async with httpx.AsyncClient(timeout=30.0) as client:
        for acct_id in account_ids:
            acct_report: Dict[str, Any] = {
                "ad_account_id": acct_id,
                "name": acct_id,
                "currency": "USD",
                "fx_rate_to_usd": 1.0,
                "campaigns_found": 0,
                "campaigns_matched": 0,
                "spend_rows_upserted": 0,
                "creatives_upserted": 0,
                "changes_logged": 0,
                "error": None,
            }
            try:
                # 1. Account metadata (currency & friendly name)
                info_resp = await client.get(
                    f"{META_GRAPH_BASE}/{acct_id}",
                    params={
                        "fields": "name,currency,timezone_name,account_status",
                        "access_token": token,
                    },
                )
                if info_resp.status_code != 200:
                    acct_report["error"] = f"Account fetch HTTP {info_resp.status_code}: {info_resp.text[:200]}"
                    summary["accounts"].append(acct_report)
                    continue
                acct_info = info_resp.json()
                acct_name = (acct_info.get("name") or acct_id).strip()
                acct_currency = (acct_info.get("currency") or "USD").upper().strip()
                # Meta Insights date_start buckets use the ad account timezone.
                acct_tz_name = (acct_info.get("timezone_name") or "").strip() or DEFAULT_DEALERSHIP_TIMEZONE
                try:
                    acct_today = datetime.now(get_zone(acct_tz_name)).date()
                except Exception:
                    acct_today = today_d
                    acct_tz_name = DEFAULT_DEALERSHIP_TIMEZONE
                acct_since = acct_today - timedelta(days=days_back - 1)
                fx_rate = await get_rate_to_usd(acct_currency)
                acct_report["name"] = acct_name
                acct_report["currency"] = acct_currency
                acct_report["timezone_name"] = acct_tz_name
                acct_report["fx_rate_to_usd"] = round(fx_rate, 6)

                # 2. Campaigns list
                campaigns_raw = await _meta_get_paginated(
                    client,
                    f"{acct_id}/campaigns",
                    {
                        "fields": "id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,updated_time",
                        "limit": 200,
                    },
                )
                acct_report["campaigns_found"] = len(campaigns_raw)

                mapping_by_meta_cid: Dict[str, CampaignMapping] = {}
                meta_camp_name_by_id: Dict[str, str] = {}
                go_live_events: List[Tuple[CampaignMapping, Optional[str], str, datetime]] = []

                # Prefer a sync source that already hosts Meta-mapped campaigns for auto-create
                default_sync_source_id = next(
                    (m.sync_source_id for m in all_mappings if m.meta_campaign_id),
                    None,
                )
                if default_sync_source_id is None and all_mappings:
                    default_sync_source_id = all_mappings[0].sync_source_id
                default_dealership_id = next(
                    (m.dealership_id for m in all_mappings if m.dealership_id),
                    None,
                )

                for c in campaigns_raw:
                    mcid = str(c.get("id") or "")
                    mname = (c.get("name") or "").strip()
                    if not mcid:
                        continue
                    meta_camp_name_by_id[mcid] = mname
                    matched = _match_campaign_mapping(mcid, mname, all_mappings)
                    new_status = (c.get("effective_status") or c.get("status") or "").strip()
                    meta_start = _parse_meta_dt(c.get("start_time"))
                    meta_updated = _parse_meta_dt(c.get("updated_time")) or now
                    auto_created = False

                    # Auto-create a CRM mapping for any Meta campaign that is not yet
                    # mapped (ACTIVE or paused). Spend/analytics must include paused
                    # campaigns; is_active still mirrors Meta delivery status.
                    if (
                        matched is None
                        and default_sync_source_id
                        and mname
                    ):
                        is_live = _is_meta_active_status(new_status)
                        form_language = await language_for_meta_campaign(mcid, client)
                        matched = CampaignMapping(
                            sync_source_id=default_sync_source_id,
                            match_pattern=mname,
                            match_type="exact",
                            display_name=mname,
                            dealership_id=default_dealership_id,
                            priority=100,
                            is_active=is_live,
                            is_auto_mapped=True,
                            meta_campaign_id=mcid,
                            meta_ad_account_id=acct_id,
                            meta_ad_account_name=acct_name,
                            meta_status=new_status or "UNKNOWN",
                            started_at=meta_start or now,
                            language=form_language or "es",
                        )
                        db.add(matched)
                        await db.flush()
                        all_mappings.append(matched)
                        auto_created = True
                        logger.info(
                            "Auto-mapped Meta campaign %s (%s, status=%s, language=%s) → mapping %s",
                            mname,
                            mcid,
                            new_status or "UNKNOWN",
                            matched.language,
                            matched.id,
                        )
                        if is_live:
                            go_live_events.append(
                                (matched, None, new_status, meta_start or meta_updated)
                            )

                    elif matched.is_auto_mapped and (matched.language or "es") == "es":
                        # Older auto-maps were saved as Spanish without reading the form.
                        form_language = await language_for_meta_campaign(mcid, client)
                        if form_language and form_language != matched.language:
                            from app.services.google_sheets_sync import assign_detected_campaign_language

                            await assign_detected_campaign_language(db, matched, form_language)

                    if not matched:
                        continue

                    mapping_by_meta_cid[mcid] = matched
                    acct_report["campaigns_matched"] += 1
                    summary["campaigns_matched"] += 1

                    prev_status = None if auto_created else matched.meta_status
                    # Update Meta metadata on CampaignMapping (strictly non-destructive to CRM display_name)
                    matched.meta_campaign_id = mcid
                    matched.meta_ad_account_id = acct_id
                    matched.meta_ad_account_name = acct_name
                    matched.meta_status = new_status or matched.meta_status
                    matched.meta_last_synced_at = now
                    # Meta effective_status is the delivery status. A paused
                    # campaign in Ads Manager must not stay Active in the CRM.
                    if new_status:
                        matched.is_active = _is_meta_active_status(new_status)

                    # Update daily/lifetime budget in USD if Meta reports it
                    if c.get("daily_budget"):
                        raw_minor = float(c["daily_budget"]) / 100.0
                        matched.budget_type = "daily"
                        matched.budget_amount = Decimal(str(round(raw_minor * fx_rate, 2)))
                        matched.currency = "USD"
                    elif c.get("lifetime_budget"):
                        raw_minor = float(c["lifetime_budget"]) / 100.0
                        matched.budget_type = "lifetime"
                        matched.budget_amount = Decimal(str(round(raw_minor * fx_rate, 2)))
                        matched.currency = "USD"

                    # Prefer earliest real start: Meta start_time OR existing started_at
                    # (never overwrite an earlier CRM start with a later Meta restart date)
                    if meta_start:
                        if matched.started_at is None or meta_start < matched.started_at:
                            matched.started_at = meta_start

                    # Detect go-live (paused/inactive → ACTIVE) for already-mapped campaigns
                    if (
                        not auto_created
                        and _is_meta_active_status(new_status)
                        and not _is_meta_active_status(prev_status)
                        and prev_status is not None
                    ):
                        go_live_events.append(
                            (matched, prev_status, new_status, meta_updated)
                        )

                # 3. Daily Campaign Insights (spend, impressions, reach, clicks, ctr, cpc, cpm, meta_leads)
                # Window uses the ad-account calendar so date_start matches Meta Ads Manager.
                # Pull month-sized slices so a 6-month refresh is Meta's daily spend, not one oversized query.
                insights_raw: List[Dict[str, Any]] = []
                chunk_start = acct_since
                while chunk_start <= acct_today:
                    chunk_end = min(chunk_start + timedelta(days=30), acct_today)
                    insights_raw.extend(
                        await _meta_get_paginated(
                            client,
                            f"{acct_id}/insights",
                            {
                                "level": "campaign",
                                "time_increment": 1,
                                "time_range": json.dumps(
                                    {"since": chunk_start.isoformat(), "until": chunk_end.isoformat()}
                                ),
                                "fields": "campaign_id,campaign_name,date_start,spend,impressions,reach,frequency,clicks,ctr,cpc,cpm,actions",
                                "limit": 500,
                            },
                            max_pages=20,
                        )
                    )
                    chunk_start = chunk_end + timedelta(days=1)

                # Safety net: any campaign that spent in the window but was missing from
                # /campaigns (paused/archived edge cases) still gets a CRM mapping so
                # spend is never silently dropped.
                if default_sync_source_id:
                    for ins in insights_raw:
                        mcid = str(ins.get("campaign_id") or "")
                        mname = (ins.get("campaign_name") or "").strip()
                        if not mcid or mcid in mapping_by_meta_cid or not mname:
                            continue
                        matched = _match_campaign_mapping(mcid, mname, all_mappings)
                        if matched is None:
                            form_language = await language_for_meta_campaign(mcid, client)
                            matched = CampaignMapping(
                                sync_source_id=default_sync_source_id,
                                match_pattern=mname,
                                match_type="exact",
                                display_name=mname,
                                dealership_id=default_dealership_id,
                                priority=100,
                                is_active=False,
                                is_auto_mapped=True,
                                meta_campaign_id=mcid,
                                meta_ad_account_id=acct_id,
                                meta_ad_account_name=acct_name,
                                meta_status="PAUSED",
                                started_at=now,
                                language=form_language or "es",
                            )
                            db.add(matched)
                            await db.flush()
                            all_mappings.append(matched)
                            logger.info(
                                "Auto-mapped Meta campaign from insights spend %s (%s, language=%s) → mapping %s",
                                mname,
                                mcid,
                                matched.language,
                                matched.id,
                            )
                        else:
                            matched.meta_campaign_id = mcid
                            matched.meta_ad_account_id = acct_id
                            matched.meta_ad_account_name = acct_name
                            matched.meta_last_synced_at = now
                            if matched.is_auto_mapped and (matched.language or "es") == "es":
                                form_language = await language_for_meta_campaign(mcid, client)
                                if form_language and form_language != matched.language:
                                    from app.services.google_sheets_sync import assign_detected_campaign_language

                                    await assign_detected_campaign_language(db, matched, form_language)
                        mapping_by_meta_cid[mcid] = matched
                        acct_report["campaigns_matched"] += 1
                        summary["campaigns_matched"] += 1
                    await db.flush()

                # Preload existing meta_api spend entries in this window for fast upsert
                matched_mapping_ids = {m.id for m in mapping_by_meta_cid.values()}
                existing_spend_map: Dict[Tuple[UUID, date], CampaignSpendEntry] = {}
                if matched_mapping_ids:
                    ex_rows = (
                        await db.execute(
                            select(CampaignSpendEntry).where(
                                and_(
                                    CampaignSpendEntry.campaign_mapping_id.in_(matched_mapping_ids),
                                    CampaignSpendEntry.spend_date >= acct_since,
                                    CampaignSpendEntry.spend_date <= acct_today,
                                    CampaignSpendEntry.source == "meta_api",
                                )
                            )
                        )
                    ).scalars().all()
                    for row in ex_rows:
                        existing_spend_map[(row.campaign_mapping_id, row.spend_date)] = row

                for ins in insights_raw:
                    mcid = str(ins.get("campaign_id") or "")
                    matched = mapping_by_meta_cid.get(mcid)
                    if not matched:
                        continue
                    try:
                        sp_date = date.fromisoformat(ins["date_start"])
                    except Exception:
                        continue

                    orig_spend = float(ins.get("spend") or 0)
                    usd_spend = round(orig_spend * fx_rate, 2)
                    impr = int(float(ins.get("impressions") or 0))
                    reach = int(float(ins.get("reach") or 0))
                    clicks = int(float(ins.get("clicks") or 0))
                    freq = round(float(ins.get("frequency") or 0), 3) if ins.get("frequency") else None
                    ctr_val = round(float(ins.get("ctr") or 0), 4) if ins.get("ctr") else None
                    cpc_val = round(float(ins.get("cpc") or 0) * fx_rate, 4) if ins.get("cpc") else None
                    cpm_val = round(float(ins.get("cpm") or 0) * fx_rate, 4) if ins.get("cpm") else None
                    m_leads = _extract_meta_leads(ins.get("actions"))

                    key = (matched.id, sp_date)
                    entry = existing_spend_map.get(key)
                    if entry is None:
                        entry = CampaignSpendEntry(
                            campaign_mapping_id=matched.id,
                            spend_date=sp_date,
                            amount=Decimal(str(usd_spend)),
                            currency="USD",
                            impressions=impr,
                            clicks=clicks,
                            reach=reach,
                            frequency=Decimal(str(freq)) if freq is not None else None,
                            ctr=Decimal(str(ctr_val)) if ctr_val is not None else None,
                            cpc=Decimal(str(cpc_val)) if cpc_val is not None else None,
                            cpm=Decimal(str(cpm_val)) if cpm_val is not None else None,
                            meta_leads=m_leads,
                            original_amount=Decimal(str(round(orig_spend, 2))),
                            original_currency=acct_currency,
                            source="meta_api",
                            notes=f"Synced from Meta ({acct_name})",
                        )
                        db.add(entry)
                        existing_spend_map[key] = entry
                    else:
                        entry.amount = Decimal(str(usd_spend))
                        entry.currency = "USD"
                        entry.impressions = impr
                        entry.clicks = clicks
                        entry.reach = reach
                        entry.frequency = Decimal(str(freq)) if freq is not None else None
                        entry.ctr = Decimal(str(ctr_val)) if ctr_val is not None else None
                        entry.cpc = Decimal(str(cpc_val)) if cpc_val is not None else None
                        entry.cpm = Decimal(str(cpm_val)) if cpm_val is not None else None
                        entry.meta_leads = m_leads
                        entry.original_amount = Decimal(str(round(orig_spend, 2)))
                        entry.original_currency = acct_currency

                    acct_report["spend_rows_upserted"] += 1
                    summary["spend_rows_upserted"] += 1

                # Backfill started_at from earliest Meta spend when CRM start is missing
                # or later than reality (e.g. Meta start_time was reset on a rename/restart).
                if matched_mapping_ids:
                    first_spend_rows = (
                        await db.execute(
                            select(
                                CampaignSpendEntry.campaign_mapping_id,
                                func.min(CampaignSpendEntry.spend_date),
                            )
                            .where(CampaignSpendEntry.campaign_mapping_id.in_(matched_mapping_ids))
                            .group_by(CampaignSpendEntry.campaign_mapping_id)
                        )
                    ).all()
                    first_spend_by_cm = {cm_id: sp_d for cm_id, sp_d in first_spend_rows}
                    for cm in mapping_by_meta_cid.values():
                        first_d = first_spend_by_cm.get(cm.id)
                        if not first_d:
                            continue
                        first_dt = datetime(
                            first_d.year, first_d.month, first_d.day, tzinfo=timezone.utc
                        )
                        if cm.started_at is None or first_dt < cm.started_at:
                            cm.started_at = first_dt

                # Go-live publications: record when Meta flips to ACTIVE (or auto-maps a live campaign)
                if go_live_events and matched_mapping_ids:
                    pubs_for_live: Dict[UUID, List[CampaignPublication]] = defaultdict(list)
                    live_pubs = (
                        await db.execute(
                            select(CampaignPublication)
                            .where(CampaignPublication.campaign_mapping_id.in_(matched_mapping_ids))
                            .order_by(CampaignPublication.published_at.asc())
                        )
                    ).scalars().all()
                    for p in live_pubs:
                        pubs_for_live[p.campaign_mapping_id].append(p)
                    for mapping, prev_st, new_st, eff_at in go_live_events:
                        created = await _ensure_go_live_publication(
                            db,
                            mapping=mapping,
                            pubs_by_cm=pubs_for_live,
                            effective_at=eff_at,
                            previous_status=prev_st,
                            new_status=new_st,
                        )
                        if created:
                            summary["publications_created"] += 1
                            summary["changes_logged"] += 1
                            acct_report["changes_logged"] += 1

                # 4. Ad Sets + Ads & Video/Image Creatives
                if include_creatives:
                    adsets_raw = await _meta_get_paginated(
                        client,
                        f"{acct_id}/adsets",
                        {
                            "fields": "id,name,campaign_id,daily_budget,lifetime_budget,targeting,effective_status",
                            "limit": 200,
                        },
                    )
                    adset_meta: Dict[str, Dict[str, Any]] = {}
                    for aset in adsets_raw:
                        asid = str(aset.get("id") or "")
                        if not asid:
                            continue
                        t_sum = _summarize_targeting(aset.get("targeting"))
                        as_budget = None
                        if aset.get("daily_budget"):
                            as_budget = round((float(aset["daily_budget"]) / 100.0) * fx_rate, 2)
                        adset_meta[asid] = {
                            "name": aset.get("name"),
                            "campaign_id": str(aset.get("campaign_id") or ""),
                            "targeting_summary": t_sum,
                            "targeting_detail": _structure_targeting(aset.get("targeting")),
                            "daily_budget_usd": as_budget,
                            "audience_size_lower": None,
                            "audience_size_upper": None,
                        }
                        # Backfill empty target_locations on CampaignMapping
                        cm = mapping_by_meta_cid.get(str(aset.get("campaign_id") or ""))
                        if cm and t_sum and not cm.target_locations:
                            cm.target_locations = t_sum

                    estimate_ids = [
                        asid
                        for asid, info in adset_meta.items()
                        if mapping_by_meta_cid.get(info.get("campaign_id") or "")
                    ][:80]
                    if estimate_ids:
                        sem = asyncio.Semaphore(6)

                        async def _fill_size(asid: str) -> None:
                            async with sem:
                                lo, hi = await _estimate_audience_size(client, asid)
                            adset_meta[asid]["audience_size_lower"] = lo
                            adset_meta[asid]["audience_size_upper"] = hi

                        await asyncio.gather(*[_fill_size(asid) for asid in estimate_ids])

                    ads_raw = await _meta_get_paginated(
                        client,
                        f"{acct_id}/ads",
                        {
                            "fields": "id,name,campaign_id,adset_id,status,effective_status,updated_time,creative{id,title,body,thumbnail_url,image_url,video_id,call_to_action_type,object_story_spec}",
                            "thumbnail_width": 640,
                            "thumbnail_height": 640,
                            "limit": 200,
                        },
                    )
                    # Daily ad insights (same account calendar window as campaign rows).
                    # Stored per-day so Campaigns Analysis can honor MTD / this-month / custom range.
                    ad_insights_raw = await _meta_get_paginated(
                        client,
                        f"{acct_id}/insights",
                        {
                            "level": "ad",
                            "time_increment": 1,
                            "time_range": json.dumps(
                                {"since": acct_since.isoformat(), "until": acct_today.isoformat()}
                            ),
                            "fields": (
                                "ad_id,date_start,spend,impressions,reach,clicks,ctr,cpc,cpm,actions,"
                                "video_thruplay_watched_actions,video_avg_time_watched_actions"
                            ),
                            "limit": 500,
                        },
                    )
                    ad_daily_by_id: Dict[str, Dict[str, Dict[str, Any]]] = defaultdict(dict)
                    for r in ad_insights_raw:
                        ad_key = str(r.get("ad_id") or "")
                        day_key = str(r.get("date_start") or "")
                        if not ad_key or not day_key:
                            continue
                        day_spend = round(float(r.get("spend") or 0) * fx_rate, 2)
                        day_impr = int(float(r.get("impressions") or 0))
                        day_reach = int(float(r.get("reach") or 0))
                        day_clicks = int(float(r.get("clicks") or 0))
                        day_leads = _extract_meta_leads(r.get("actions"))
                        day_v3s = _extract_video_3s_views(r.get("actions"))
                        ad_daily_by_id[ad_key][day_key] = {
                            "spend_usd": day_spend,
                            "impressions": day_impr,
                            "reach": day_reach,
                            "clicks": day_clicks,
                            "meta_leads": day_leads,
                            "video_plays_3s": day_v3s,
                            "thru_plays": _action_count(r.get("video_thruplay_watched_actions")),
                            "avg_watch_seconds": (
                                _action_count(r.get("video_avg_time_watched_actions"))
                                if r.get("video_avg_time_watched_actions")
                                else None
                            ),
                            "ctr": round(float(r.get("ctr") or 0), 4) if r.get("ctr") else None,
                            "cpc": round(float(r.get("cpc") or 0) * fx_rate, 4) if r.get("cpc") else None,
                            "cpm": round(float(r.get("cpm") or 0) * fx_rate, 4) if r.get("cpm") else None,
                        }

                    ad_ids = [str(a.get("id")) for a in ads_raw if a.get("id")]
                    existing_creatives: Dict[str, MetaAdCreative] = {}
                    if ad_ids:
                        ex_c = (
                            await db.execute(
                                select(MetaAdCreative).where(MetaAdCreative.meta_ad_id.in_(ad_ids))
                            )
                        ).scalars().all()
                        existing_creatives = {c.meta_ad_id: c for c in ex_c}

                    # Drop daily keys older than 90 days to keep JSONB bounded
                    prune_before = (acct_today - timedelta(days=90)).isoformat()

                    for ad in ads_raw:
                        ad_id = str(ad.get("id") or "")
                        if not ad_id:
                            continue
                        mcid = str(ad.get("campaign_id") or "")
                        asid = str(ad.get("adset_id") or "")
                        cm = mapping_by_meta_cid.get(mcid)
                        as_info = adset_meta.get(asid, {})
                        cfields = _extract_creative_fields(ad.get("creative"))
                        day_map = ad_daily_by_id.get(ad_id, {})

                        # Backfill ad copy on CampaignMapping if empty
                        if cm:
                            if not cm.ad_headline and cfields["headline"]:
                                cm.ad_headline = cfields["headline"][:255]
                            if not cm.ad_primary_text and cfields["primary_text"]:
                                cm.ad_primary_text = cfields["primary_text"]

                        rec = existing_creatives.get(ad_id)
                        if rec is None:
                            rec = MetaAdCreative(
                                meta_ad_id=ad_id,
                                meta_ad_account_id=acct_id,
                                meta_campaign_id=mcid,
                                ad_name=(ad.get("name") or ad_id)[:255],
                            )
                            db.add(rec)
                            existing_creatives[ad_id] = rec

                        merged_daily: Dict[str, Any] = dict(rec.daily_metrics or {})
                        for dk, dv in day_map.items():
                            merged_daily[dk] = dv
                        if merged_daily:
                            merged_daily = {
                                k: v for k, v in merged_daily.items() if str(k) >= prune_before
                            }

                        # Rollup fields = sum of days in this sync window (not lifetime / last_30d)
                        a_spend_usd = 0.0
                        a_impr = a_reach = a_clicks = a_leads = a_v3s = 0
                        for dk, dv in day_map.items():
                            a_spend_usd += float(dv.get("spend_usd") or 0)
                            a_impr += int(dv.get("impressions") or 0)
                            a_reach += int(dv.get("reach") or 0)
                            a_clicks += int(dv.get("clicks") or 0)
                            a_leads += int(dv.get("meta_leads") or 0)
                            a_v3s += int(dv.get("video_plays_3s") or 0)
                        a_spend_usd = round(a_spend_usd, 2)
                        a_ctr = round((a_clicks / a_impr) * 100, 4) if a_impr > 0 else None
                        a_cpc = round(a_spend_usd / a_clicks, 4) if a_clicks > 0 else None
                        a_cpm = round((a_spend_usd / a_impr) * 1000, 4) if a_impr > 0 else None

                        rec.campaign_mapping_id = cm.id if cm else rec.campaign_mapping_id
                        rec.meta_ad_account_name = acct_name
                        rec.meta_campaign_name = meta_camp_name_by_id.get(mcid) or rec.meta_campaign_name
                        rec.meta_adset_id = asid or None
                        rec.meta_adset_name = as_info.get("name")
                        rec.ad_name = (ad.get("name") or ad_id)[:255]
                        rec.status = ad.get("status")
                        rec.effective_status = ad.get("effective_status")
                        rec.creative_id = cfields["creative_id"]
                        rec.headline = cfields["headline"][:500] if cfields["headline"] else None
                        rec.primary_text = cfields["primary_text"]
                        rec.description = cfields["description"]
                        rec.call_to_action = cfields["call_to_action"]
                        rec.thumbnail_url = cfields["thumbnail_url"]
                        rec.image_url = cfields["image_url"]
                        rec.video_id = cfields["video_id"]
                        rec.video_url = cfields["video_url"]
                        rec.is_video = bool(cfields["is_video"])
                        rec.targeting_summary = as_info.get("targeting_summary")
                        rec.targeting_detail = as_info.get("targeting_detail") or {}
                        rec.audience_size_lower = as_info.get("audience_size_lower")
                        rec.audience_size_upper = as_info.get("audience_size_upper")
                        rec.adset_daily_budget_usd = (
                            Decimal(str(as_info["daily_budget_usd"]))
                            if as_info.get("daily_budget_usd") is not None
                            else None
                        )
                        rec.daily_metrics = merged_daily
                        rec.spend_usd = Decimal(str(a_spend_usd))
                        rec.impressions = a_impr
                        rec.reach = a_reach
                        rec.clicks = a_clicks
                        rec.ctr = Decimal(str(a_ctr)) if a_ctr is not None else None
                        rec.cpc = Decimal(str(a_cpc)) if a_cpc is not None else None
                        rec.cpm = Decimal(str(a_cpm)) if a_cpm is not None else None
                        rec.meta_leads = a_leads
                        rec.video_plays_3s = a_v3s
                        rec.meta_updated_time = _parse_meta_dt(ad.get("updated_time"))
                        rec.last_synced_at = now

                        acct_report["creatives_upserted"] += 1
                        summary["creatives_upserted"] += 1

                # Every video that actually delivered inside each ad, not only the
                # current primary creative file.
                video_rows = await sync_meta_video_assets(
                    db,
                    client,
                    acct_id=acct_id,
                    fx_rate=fx_rate,
                    since_d=acct_since,
                    until_d=acct_today,
                )
                acct_report["video_assets_updated"] = video_rows
                summary["video_assets_updated"] = summary.get("video_assets_updated", 0) + video_rows
                placement_rows = await sync_meta_placements(
                    db,
                    client,
                    acct_id=acct_id,
                    fx_rate=fx_rate,
                    since_d=acct_since,
                    until_d=acct_today,
                )
                ranking_rows = await sync_meta_ad_rankings(db, client, acct_id=acct_id)
                watch_rows = await sync_meta_ad_watch(
                    db,
                    client,
                    acct_id=acct_id,
                    since_d=acct_since,
                    until_d=acct_today,
                )
                acct_report["placements_updated"] = placement_rows
                acct_report["rankings_updated"] = ranking_rows
                acct_report["ad_watch_updated"] = watch_rows
                summary["placements_updated"] = summary.get("placements_updated", 0) + placement_rows
                summary["rankings_updated"] = summary.get("rankings_updated", 0) + ranking_rows

                # 5. Account Activities -> Auto-grouped Publications & Change Logs
                if include_activities and mapping_by_meta_cid:
                    # Always load MetaAdCreative rows for this account so ad/adset IDs & video URLs resolve
                    db_creatives = (
                        await db.execute(
                            select(MetaAdCreative).where(
                                MetaAdCreative.meta_ad_account_id == acct_id
                            )
                        )
                    ).scalars().all()
                    obj_to_mapping: Dict[str, CampaignMapping] = dict(mapping_by_meta_cid)
                    obj_to_video_url: Dict[str, str] = {}
                    cm_video_url: Dict[UUID, str] = {}
                    for cr in db_creatives:
                        cm = mapping_by_meta_cid.get(cr.meta_campaign_id)
                        if cm:
                            obj_to_mapping[cr.meta_ad_id] = cm
                            if cr.meta_adset_id:
                                obj_to_mapping[cr.meta_adset_id] = cm
                            v_url = cr.video_url or (f"https://www.facebook.com/watch/?v={cr.video_id}" if cr.video_id else None)
                            if v_url:
                                obj_to_video_url[cr.meta_ad_id] = v_url
                                if cr.meta_adset_id and cr.meta_adset_id not in obj_to_video_url:
                                    obj_to_video_url[cr.meta_adset_id] = v_url
                                # Prefer ACTIVE creative video as campaign fallback
                                if cm.id not in cm_video_url or (cr.effective_status or "").upper() == "ACTIVE":
                                    cm_video_url[cm.id] = v_url

                    since_ts = int((now - timedelta(days=max(days_back, 90))).timestamp())
                    acts_raw = await _meta_get_paginated(
                        client,
                        f"{acct_id}/activities",
                        {
                            "fields": "event_type,event_time,object_id,object_name,actor_name,extra_data,translated_event_type",
                            "since": since_ts,
                            "limit": 250,
                        },
                        max_pages=25,
                    )

                    # Preload existing meta_event_keys
                    existing_keys = set(
                        (
                            await db.execute(
                                select(CampaignChangeLog.meta_event_key).where(
                                    CampaignChangeLog.meta_event_key.is_not(None)
                                )
                            )
                        ).scalars().all()
                    )

                    # Sort oldest-first so publications number chronologically
                    acts_sorted = sorted(
                        acts_raw,
                        key=lambda a: a.get("event_time") or "",
                    )

                    # Cache publications per campaign_mapping_id
                    pubs_by_cm: Dict[UUID, List[CampaignPublication]] = defaultdict(list)
                    ex_pubs = (
                        await db.execute(
                            select(CampaignPublication)
                            .where(CampaignPublication.campaign_mapping_id.in_(matched_mapping_ids))
                            .order_by(CampaignPublication.published_at.asc())
                        )
                    ).scalars().all()
                    for p in ex_pubs:
                        pubs_by_cm[p.campaign_mapping_id].append(p)

                    asset_cache: Dict[str, Dict[str, Any]] = {}
                    create_logs_by_ad: Dict[str, CampaignChangeLog] = {}
                    first_old_video_by_ad: Dict[str, str] = {}
                    first_old_title_by_ad: Dict[str, str] = {}

                    for act in acts_sorted:
                        etype = act.get("event_type") or ""
                        if etype not in _TRACKED_ACTIVITY_EVENTS:
                            continue
                        obj_id = str(act.get("object_id") or "")
                        obj_name = (act.get("object_name") or "").strip()
                        cm = obj_to_mapping.get(obj_id)
                        if not cm and obj_name:
                            cm = _match_campaign_mapping(obj_id, obj_name, all_mappings)
                        if not cm:
                            continue

                        ev_dt = _parse_meta_dt(act.get("event_time")) or now
                        raw_key = f"meta:{acct_id}:{etype}:{obj_id}:{act.get('event_time')}"
                        ev_key = hashlib.sha256(raw_key.encode()).hexdigest()[:48]
                        if ev_key in existing_keys:
                            continue

                        category, default_label = _TRACKED_ACTIVITY_EVENTS[etype]
                        translated = (act.get("translated_event_type") or default_label).strip()
                        actor = (act.get("actor_name") or "Meta").strip()

                        prev_val = None
                        new_val = None
                        should_keep = True
                        extra_raw = act.get("extra_data")
                        if extra_raw:
                            try:
                                extra_obj = json.loads(extra_raw) if isinstance(extra_raw, str) else extra_raw
                                if isinstance(extra_obj, dict):
                                    old_v = extra_obj.get("old_value")
                                    new_v = extra_obj.get("new_value")
                                    should_keep, prev_val, new_val = _format_meta_activity(
                                        category, old_v, new_v, fx_rate
                                    )
                            except Exception:
                                pass

                        if not should_keep:
                            continue

                        # create_campaign_group: stamp the Meta campaign name as new_value
                        if category == "created":
                            new_val = (obj_name or cm.display_name or "").strip() or new_val
                            prev_val = None

                        # Find or create a Publication within ±30 minutes on this campaign.
                        # Pause / inactive status changes are NOT new publications — they attach
                        # to the previous pub so metric windows stay tied to real launches/edits.
                        # Renames get their own publication so old→new names stay visible.
                        target_pub: Optional[CampaignPublication] = None
                        is_pause_only = category == "status" and _is_status_going_inactive(
                            prev_val, new_val
                        )
                        is_rename = category in {"display_name", "name"}
                        for p in pubs_by_cm[cm.id]:
                            if abs((ev_dt - p.published_at).total_seconds()) <= 1800:
                                # Prefer merging create into an existing go-live / created pub
                                target_pub = p
                                if category == "created":
                                    title_l = (p.title or "").lower()
                                    if "went live" in title_l or "created" in title_l or "launch" in title_l:
                                        p.title = (
                                            f'Created & launched as {new_val}'[:120]
                                            if new_val
                                            else "Created & launched"
                                        )
                                        p.notes = (
                                            f'Created in Meta as "{new_val}"'
                                            if new_val
                                            else p.notes
                                        )
                                break
                        if target_pub is None and is_pause_only and pubs_by_cm[cm.id]:
                            # Attach pause to the most recent prior publication
                            prior = [
                                p for p in pubs_by_cm[cm.id] if p.published_at <= ev_dt
                            ]
                            target_pub = (
                                max(prior, key=lambda p: p.published_at)
                                if prior
                                else max(pubs_by_cm[cm.id], key=lambda p: p.published_at)
                            )
                        if target_pub is None and not is_pause_only:
                            next_num = max((p.publication_number for p in pubs_by_cm[cm.id]), default=0) + 1
                            target_pub = CampaignPublication(
                                campaign_mapping_id=cm.id,
                                publication_number=next_num,
                                title=_human_pub_title(category, translated, actor, prev_val, new_val),
                                notes=f"Synced from Meta Ads Manager (by {actor})",
                                published_at=ev_dt,
                            )
                            db.add(target_pub)
                            await db.flush()
                            pubs_by_cm[cm.id].append(target_pub)
                            summary["publications_created"] += 1
                        if target_pub is None:
                            # Pause with no prior publication — skip orphan pause pub
                            continue

                        cl_video_url: Optional[str] = None
                        if etype == "update_ad_creative":
                            extra_obj: Any = None
                            extra_raw = act.get("extra_data")
                            if extra_raw:
                                try:
                                    extra_obj = json.loads(extra_raw) if isinstance(extra_raw, str) else extra_raw
                                except Exception:
                                    extra_obj = None
                            old_v = extra_obj.get("old_value") if isinstance(extra_obj, dict) else None
                            new_v = extra_obj.get("new_value") if isinstance(extra_obj, dict) else None
                            old_asset = await _resolve_meta_creative_asset(
                                client, _creative_activity_asset_id(old_v), asset_cache
                            )
                            new_asset = await _resolve_meta_creative_asset(
                                client, _creative_activity_asset_id(new_v), asset_cache
                            )
                            label_prev, label_new = _creative_change_labels(old_asset, new_asset)
                            if label_prev and _is_generated_creative_value(prev_val):
                                prev_val = label_prev
                            if label_new and _is_generated_creative_value(new_val):
                                new_val = label_new
                            cl_video_url = new_asset.get("video_url") or old_asset.get("video_url")
                            if obj_id not in first_old_video_by_ad and old_asset.get("video_url"):
                                first_old_video_by_ad[obj_id] = old_asset["video_url"]
                                launch_title = (old_asset.get("video_title") or old_asset.get("video_id") or "").strip()
                                if launch_title:
                                    first_old_title_by_ad[obj_id] = launch_title
                        elif etype == "create_ad":
                            cl_video_url = None
                        elif category == "creative":
                            cl_video_url = obj_to_video_url.get(obj_id)

                        if is_rename and prev_val and new_val:
                            cl_summary = f'Renamed: "{prev_val}" → "{new_val}"'
                        elif category == "created" and new_val:
                            cl_summary = f'Created in Meta as "{new_val}"'
                        elif category == "status" and _is_status_going_inactive(prev_val, new_val):
                            cl_summary = f"Paused: {obj_name or cm.display_name}"
                        elif category == "status" and _is_status_going_active(prev_val, new_val):
                            cl_summary = f"Relaunched: {obj_name or cm.display_name}"
                        else:
                            cl_summary = f"{translated}: {obj_name or cm.display_name}"

                        cl = CampaignChangeLog(
                            campaign_mapping_id=cm.id,
                            publication_id=target_pub.id,
                            category=category,
                            scope="external",
                            summary=cl_summary[:255],
                            previous_value=prev_val,
                            new_value=new_val,
                            video_url=cl_video_url,
                            reason=f"Synced from Meta Ads Manager (by {actor})",
                            effective_at=ev_dt,
                            is_manual=False,
                            meta_event_key=ev_key,
                        )
                        db.add(cl)
                        existing_keys.add(ev_key)
                        if etype == "create_ad":
                            create_logs_by_ad[obj_id] = cl
                        acct_report["changes_logged"] += 1
                        summary["changes_logged"] += 1

                    for ad_id, created_log in create_logs_by_ad.items():
                        if not created_log.video_url and first_old_video_by_ad.get(ad_id):
                            created_log.video_url = first_old_video_by_ad[ad_id]
                        launch_title = first_old_title_by_ad.get(ad_id)
                        if launch_title and not (created_log.new_value or "").strip():
                            created_log.new_value = f"Video: {launch_title}"

                    # Keep publication_number strictly chronological per campaign
                    for cm_id, plist in pubs_by_cm.items():
                        ordered = sorted(plist, key=lambda p: (p.published_at, p.created_at or p.published_at))
                        for idx, pub in enumerate(ordered, start=1):
                            if pub.publication_number != idx:
                                pub.publication_number = idx

                    # Auto-relink historical unmapped leads whose raw campaign_name
                    # matches a previous name recorded in Meta rename logs.
                    if matched_mapping_ids:
                        await db.flush()
                        from app.models.lead import Lead
                        from sqlalchemy import or_, update as sa_update

                        rename_logs = (
                            await db.execute(
                                select(
                                    CampaignChangeLog.campaign_mapping_id,
                                    CampaignChangeLog.previous_value,
                                    CampaignChangeLog.new_value,
                                ).where(
                                    CampaignChangeLog.campaign_mapping_id.in_(matched_mapping_ids),
                                    CampaignChangeLog.previous_value.is_not(None),
                                    or_(
                                        CampaignChangeLog.summary.ilike("%name updated%"),
                                        CampaignChangeLog.summary.ilike("%name changed%"),
                                        CampaignChangeLog.summary.ilike("%renamed%"),
                                        CampaignChangeLog.category.in_(["display_name", "name"]),
                                    ),
                                )
                            )
                        ).all()
                        aliases_by_cm: Dict[UUID, set] = defaultdict(set)
                        for r_cm_id, r_prev, r_new in rename_logs:
                            for nm in (r_prev, r_new):
                                if nm and isinstance(nm, str) and nm.strip():
                                    aliases_by_cm[r_cm_id].add(nm.strip())
                        for cm_id, alias_names in aliases_by_cm.items():
                            alias_list = list(alias_names)
                            if not alias_list:
                                continue
                            await db.execute(
                                sa_update(Lead)
                                .where(
                                    Lead.campaign_mapping_id.is_(None),
                                    or_(
                                        Lead.meta_data["campaign_name"].astext.in_(alias_list),
                                        Lead.meta_data["campaign"].astext.in_(alias_list),
                                    ),
                                )
                                .values(campaign_mapping_id=cm_id)
                            )

            except Exception as exc:
                logger.exception("Meta read-only sync error for %s", acct_id)
                acct_report["error"] = str(exc)

            summary["accounts"].append(acct_report)

    await db.commit()
    summary["accounts_synced"] = len([a for a in summary["accounts"] if not a.get("error")])
    try:
        from app.services.campaign_settings_service import record_meta_metrics_sync_status
        status_msg = (
            f"OK: {summary['accounts_synced']} accounts, {summary['campaigns_matched']} campaigns, "
            f"{summary['spend_rows_upserted']} daily rows, {summary['creatives_upserted']} ads/videos"
        )
        await record_meta_metrics_sync_status(db, status_msg, synced_at=now)
    except Exception:
        logger.debug("Could not persist meta metrics sync status", exc_info=True)
    return summary
