"""
Direct Meta (Facebook) Lead Ads Ingestion Service.

- Real-time ingestion via Meta `leadgen` webhook (1–3 seconds after form submit)
- 3-minute safety fallback poller across all assigned Pages so zero leads are ever lost
- Mirrors TikunCRM's EXACT duplicate & repeat-submission logic from google_sheets_sync.py:
  1. Uses `external_id = "l:<leadgen_id>"` (identical to existing Google Sheets leads -> zero dupes)
  2. Exact `external_id` already exists -> non-destructive backfill only, skipped as duplicate
  3. Same phone + same dealership already exists (repeat form submit with new leadgen_id):
     - Different campaign -> links a new LeadCampaign row, stars lead, updates last_inbound_at,
       reopens Lost -> New (leaves Interested & other stages untouched), notifies repeat interest
     - Same campaign -> stars lead, updates last_inbound_at, reopens Lost -> New
  4. Brand-new person -> creates Customer + Lead, matches CampaignMapping (meta_campaign_id first,
     then pattern/display_name), applies campaign language, sends push/email/SMS notifications.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.timezone import utc_now
from app.models.activity import Activity, ActivityType
from app.models.campaign_mapping import CampaignMapping
from app.models.dealership import Dealership
from app.models.lead import Lead, LeadSource
from app.models.lead_campaign import LeadCampaign
from app.services.campaign_version_service import ensure_current_version
from app.services.customer_service import CustomerService
from app.services.google_sheets_sync import (
    _fill_missing_postal_codes,
    _is_invalid_campaign_name,
    _lead_campaign_association_exists,
    _reopen_lost_duplicate,
    clean_phone,
    load_leads_by_phone_dealership_pairs,
    parse_full_name,
)
from app.services.lead_stage_service import LeadStageService
from app.services.meta_insights_sync_service import (
    META_GRAPH_BASE,
    _match_campaign_mapping,
    _parse_meta_dt,
)

logger = logging.getLogger(__name__)

# In-process cache for Page access tokens (refreshed every 30 min from /me/accounts)
_page_tokens_cache: Tuple[float, Dict[str, Dict[str, str]]] = (0.0, {})
_PAGE_TOKENS_TTL = 1800


async def get_assigned_pages(force_refresh: bool = False) -> Dict[str, Dict[str, str]]:
    """Return {page_id: {'id', 'name', 'access_token'}} for all Pages assigned to the System User."""
    global _page_tokens_cache
    token = (settings.meta_access_token or "").strip()
    if not token:
        return {}
    now_ts = time.time()
    if not force_refresh and _page_tokens_cache[1] and (now_ts - _page_tokens_cache[0]) < _PAGE_TOKENS_TTL:
        return _page_tokens_cache[1]

    pages: Dict[str, Dict[str, str]] = {}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            url = f"{META_GRAPH_BASE}/me/accounts"
            params = {"fields": "id,name,access_token", "limit": 100, "access_token": token}
            resp = await client.get(url, params=params)
            if resp.status_code == 200:
                for p in resp.json().get("data") or []:
                    pid = str(p.get("id") or "")
                    ptok = p.get("access_token")
                    if pid and ptok:
                        pages[pid] = {
                            "id": pid,
                            "name": (p.get("name") or pid).strip(),
                            "access_token": ptok,
                        }
                _page_tokens_cache = (now_ts, pages)
            else:
                logger.warning("Meta /me/accounts failed (%s): %s", resp.status_code, resp.text[:300])
    except Exception:
        logger.exception("Failed to fetch Meta assigned pages")
    return pages


def _flatten_field_data(field_data: Optional[List[Dict[str, Any]]]) -> Dict[str, str]:
    flat: Dict[str, str] = {}
    for item in field_data or []:
        key = (item.get("name") or "").strip().lower()
        vals = item.get("values") or []
        if key and vals:
            val = str(vals[0]).strip()
            if val:
                flat[key] = val
    return flat


def _extract_contact_fields(flat: Dict[str, str]) -> Dict[str, Optional[str]]:
    """Extract name, phone, email, postal_code from Meta Instant Form field_data."""
    full_name = (
        flat.get("full_name")
        or flat.get("nombre_completo")
        or flat.get("name")
        or " ".join(
            p for p in [flat.get("first_name") or flat.get("nombre"), flat.get("last_name") or flat.get("apellido")] if p
        ).strip()
        or None
    )
    phone_raw = (
        flat.get("phone_number")
        or flat.get("phone")
        or flat.get("telefono")
        or flat.get("teléfono")
        or flat.get("mobile")
        or ""
    )
    phone = clean_phone(phone_raw) if phone_raw else None
    email = flat.get("email") or flat.get("correo_electrónico") or flat.get("correo") or None
    postal = (
        flat.get("zip_code")
        or flat.get("postal_code")
        or flat.get("zip")
        or flat.get("código_postal")
        or flat.get("codigo_postal")
        or None
    )
    if postal:
        digits = "".join(ch for ch in postal if ch.isdigit())
        postal = digits[:5] if len(digits) >= 5 else postal[:16]
    return {
        "full_name": full_name,
        "phone": phone,
        "email": email,
        "postal_code": postal,
    }


async def _resolve_default_dealership_id(db: AsyncSession) -> Optional[UUID]:
    """Resolve Carvamonos (or first active dealership) as fallback when a mapping has no dealership_id."""
    res = await db.execute(
        select(Dealership.id)
        .where(Dealership.is_active == True)
        .order_by(Dealership.created_at.asc())
    )
    rows = res.all()
    if not rows:
        return None
    # Prefer Carvamonos if present
    carv = await db.execute(
        select(Dealership.id).where(Dealership.name.ilike("%carvam%")).limit(1)
    )
    cid = carv.scalar_one_or_none()
    return cid or rows[0][0]


async def ingest_meta_lead_payload(
    db: AsyncSession,
    raw_lead: Dict[str, Any],
    *,
    page_id: Optional[str] = None,
    page_name: Optional[str] = None,
    all_mappings: Optional[List[CampaignMapping]] = None,
    default_dealership_id: Optional[UUID] = None,
) -> Dict[str, Any]:
    """
    Ingest a single Meta Lead Ads payload into TikunCRM using our exact
    google_sheets_sync duplicate & repeat-submission logic.
    """
    leadgen_id = str(raw_lead.get("id") or "").strip()
    if not leadgen_id:
        return {"status": "skipped", "reason": "missing_leadgen_id"}

    external_id = f"l:{leadgen_id}"[:255]
    flat = _flatten_field_data(raw_lead.get("field_data"))
    contact = _extract_contact_fields(flat)
    phone = contact["phone"]
    full_name = contact["full_name"]
    if not phone and not contact["email"]:
        return {"status": "skipped", "reason": "missing_phone_and_email", "external_id": external_id}

    first_name, last_name = parse_full_name(full_name or "Facebook Lead")
    first_name = (first_name or "Unknown")[:100]
    last_name = (last_name or "")[:100] or None

    meta_cid = str(raw_lead.get("campaign_id") or "").strip()
    raw_cname = (raw_lead.get("campaign_name") or "").strip()
    if _is_invalid_campaign_name(raw_cname):
        raw_cname = ""
    created_at = _parse_meta_dt(raw_lead.get("created_time")) or utc_now()

    if all_mappings is None:
        all_mappings = list((await db.execute(select(CampaignMapping))).scalars().all())
    matched_mapping = _match_campaign_mapping(meta_cid, raw_cname, all_mappings)

    if default_dealership_id is None:
        default_dealership_id = await _resolve_default_dealership_id(db)
    target_dealership_id = (matched_mapping.dealership_id if matched_mapping else None) or default_dealership_id

    # Build meta_data preserving all form answers & Meta attribution
    campaign_display = matched_mapping.display_name if matched_mapping else (raw_cname or "Meta Ads")
    meta_data: Dict[str, Any] = {
        "source_display": campaign_display,
        "meta_leadgen_id": leadgen_id,
        "meta_form_id": raw_lead.get("form_id"),
        "meta_ad_id": raw_lead.get("ad_id"),
        "meta_ad_name": raw_lead.get("ad_name"),
        "meta_adset_id": raw_lead.get("adset_id"),
        "meta_adset_name": raw_lead.get("adset_name"),
        "meta_campaign_id": meta_cid or None,
        "campaign_name": matched_mapping.display_name if matched_mapping else (raw_cname or None),
        "meta_page_id": page_id,
        "meta_page_name": page_name,
        "meta_platform": raw_lead.get("platform"),
    }
    if contact["postal_code"]:
        meta_data["postal_code"] = contact["postal_code"]
    # Store custom form Q&As cleanly
    standard_keys = {"full_name", "first_name", "last_name", "phone_number", "phone", "email", "zip_code", "postal_code", "phone_number_verified"}
    extra_answers = {k: v for k, v in flat.items() if k not in standard_keys}
    if extra_answers:
        meta_data["form_answers"] = extra_answers

    # 1. Exact duplicate check by external_id (`l:<leadgen_id>`)
    ex_res = await db.execute(select(Lead).where(Lead.external_id == external_id).limit(1))
    existing_exact = ex_res.scalar_one_or_none()
    if existing_exact is not None:
        # Non-destructive backfill only
        if matched_mapping and not existing_exact.campaign_mapping_id:
            existing_exact.campaign_mapping_id = matched_mapping.id
            if not existing_exact.campaign_version_id:
                ver = await ensure_current_version(db, matched_mapping)
                existing_exact.campaign_version_id = ver.id
            matched_mapping.leads_matched += 1
        if matched_mapping and not existing_exact.language:
            existing_exact.language = matched_mapping.language
        if not existing_exact.source_campaign_raw and raw_cname:
            existing_exact.source_campaign_raw = raw_cname
        if contact["postal_code"] and existing_exact.customer_id:
            await _fill_missing_postal_codes(db, [(existing_exact.customer_id, contact["postal_code"])])
        await db.commit()
        return {"status": "duplicate_exact", "lead_id": str(existing_exact.id), "external_id": external_id}

    # 2. Repeat-submission check: same phone + same dealership
    if phone:
        phone_map = await load_leads_by_phone_dealership_pairs(db, [(phone, target_dealership_id)])
        existing_lead = phone_map.get((phone, target_dealership_id))
        if existing_lead is not None:
            campaign_name = (
                matched_mapping.display_name if matched_mapping else (raw_cname or "Meta Lead Ad")
            )
            already_linked = await _lead_campaign_association_exists(
                db,
                existing_lead.id,
                matched_mapping,
                campaign_name,
            )
            now_ts = utc_now()
            is_recent = (now_ts - created_at).total_seconds() <= 7 * 86400

            if not already_linked:
                ver_id = (await ensure_current_version(db, matched_mapping)).id if matched_mapping else None
                lc = LeadCampaign(
                    lead_id=existing_lead.id,
                    campaign_mapping_id=matched_mapping.id if matched_mapping else None,
                    campaign_version_id=ver_id,
                    campaign_name=campaign_name,
                    sync_source_id=matched_mapping.sync_source_id if matched_mapping else None,
                    added_at=created_at,
                )
                db.add(lc)
                if matched_mapping:
                    matched_mapping.leads_matched += 1

            if is_recent:
                existing_lead.is_starred = True
                if existing_lead.last_inbound_at is None or created_at > existing_lead.last_inbound_at:
                    existing_lead.last_inbound_at = created_at
                await _reopen_lost_duplicate(db, existing_lead)

            if contact["postal_code"] and existing_lead.customer_id:
                await _fill_missing_postal_codes(db, [(existing_lead.customer_id, contact["postal_code"])])

            # Log repeat submission activity
            db.add(
                Activity(
                    type=ActivityType.NOTE_ADDED,
                    description=f"Repeat Meta Lead Ad submission on '{campaign_name}' ({page_name or 'Meta'})",
                    user_id=None,
                    lead_id=existing_lead.id,
                    dealership_id=existing_lead.dealership_id,
                    meta_data={
                        "repeat_interest": True,
                        "source": "meta_ads",
                        "external_id": external_id,
                        "campaign_name": campaign_name,
                        "form_answers": extra_answers,
                    },
                )
            )
            await db.commit()

            if is_recent:
                try:
                    from app.services.notification_service import emit_lead_created
                    await emit_lead_created(
                        str(existing_lead.id),
                        str(existing_lead.dealership_id) if existing_lead.dealership_id else None,
                        {
                            "first_name": first_name,
                            "last_name": last_name or "",
                            "phone": phone or "",
                            "source": f"{campaign_name} (Repeat)",
                        },
                    )
                except Exception:
                    pass

            return {
                "status": "repeat_submission",
                "lead_id": str(existing_lead.id),
                "external_id": external_id,
                "campaign_name": campaign_name,
            }

    # 3. Brand-new Lead
    default_stage = await LeadStageService.get_default_stage(db, target_dealership_id)
    customer, _ = await CustomerService.find_or_create(
        db,
        phone=phone,
        email=contact["email"],
        first_name=first_name,
        last_name=last_name,
        source="meta_ads",
        postal_code=contact["postal_code"],
    )

    ver_id = (await ensure_current_version(db, matched_mapping)).id if matched_mapping else None
    notes_str = None
    if extra_answers:
        notes_str = " | ".join(f"{k.replace('_', ' ').title()}: {v}" for k, v in extra_answers.items())

    new_lead = Lead(
        customer_id=customer.id,
        stage_id=default_stage.id,
        source=LeadSource.META_ADS,
        notes=notes_str,
        meta_data=meta_data,
        external_id=external_id,
        dealership_id=target_dealership_id,
        assigned_to=None,
        created_by=None,
        sync_source_id=matched_mapping.sync_source_id if matched_mapping else None,
        campaign_mapping_id=matched_mapping.id if matched_mapping else None,
        campaign_version_id=ver_id,
        source_campaign_raw=raw_cname or None,
        language=matched_mapping.language if matched_mapping else None,
        created_at=created_at,
    )
    db.add(new_lead)
    if matched_mapping:
        matched_mapping.leads_matched += 1
    await db.flush()

    db.add(
        Activity(
            type=ActivityType.LEAD_CREATED,
            description=f"Lead created instantly from Meta Lead Ads ({page_name or 'Facebook'})",
            user_id=None,
            lead_id=new_lead.id,
            dealership_id=new_lead.dealership_id,
            meta_data={
                "source": "meta_ads",
                "external_id": external_id,
                "meta_campaign_id": meta_cid or None,
                "meta_page_name": page_name,
            },
        )
    )
    await db.commit()

    # Emit real-time WebSocket + push/email/SMS notifications (only for fresh leads <= 24h)
    if (utc_now() - created_at).total_seconds() <= 86400:
        try:
            from app.services.notification_service import (
                emit_lead_created,
                notify_lead_assigned_to_dealership_background,
            )
            await emit_lead_created(
                str(new_lead.id),
                str(new_lead.dealership_id) if new_lead.dealership_id else None,
                {
                    "first_name": first_name,
                    "last_name": last_name or "",
                    "phone": phone or "",
                    "source": campaign_display,
                },
            )
            if new_lead.dealership_id:
                await notify_lead_assigned_to_dealership_background(
                    lead_id=new_lead.id,
                    lead_name=full_name or first_name,
                    dealership_id=new_lead.dealership_id,
                    source=campaign_display,
                )
        except Exception as exc:
            logger.warning("Notification error for Meta lead %s: %s", new_lead.id, exc)

    return {"status": "created", "lead_id": str(new_lead.id), "external_id": external_id}


async def process_meta_leadgen_webhook_event(
    db: AsyncSession,
    *,
    leadgen_id: str,
    page_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Fetch a single lead from Meta Graph API (GET only) and ingest it immediately."""
    pages = await get_assigned_pages()
    page_info = pages.get(str(page_id)) if page_id else None
    if page_id and not page_info:
        pages = await get_assigned_pages(force_refresh=True)
        page_info = pages.get(str(page_id))

    tok = (page_info["access_token"] if page_info else None) or settings.meta_access_token
    if not tok:
        return {"status": "error", "reason": "meta_token_not_configured"}

    url = f"{META_GRAPH_BASE}/{leadgen_id}"
    params = {
        "fields": "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform,field_data",
        "access_token": tok,
    }
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url, params=params)
        if resp.status_code != 200:
            logger.warning("Meta GET lead %s failed (%s): %s", leadgen_id, resp.status_code, resp.text[:300])
            return {"status": "error", "http_status": resp.status_code, "detail": resp.text[:300]}
        raw_lead = resp.json()

    res = await ingest_meta_lead_payload(
        db,
        raw_lead,
        page_id=page_id,
        page_name=page_info["name"] if page_info else None,
    )
    try:
        from app.services.campaign_settings_service import record_meta_leads_sync_status
        await record_meta_leads_sync_status(
            db,
            f"Webhook ({page_info['name'] if page_info else 'Meta'}): {res.get('status')}",
        )
    except Exception:
        pass
    return res


async def poll_recent_meta_leads(
    db: AsyncSession,
    *,
    hours_back: int = 24,
) -> Dict[str, Any]:
    """
    Safety fallback poller (strictly read-only GET) across all assigned Pages & active forms.
    Catches any leads from the last `hours_back` hours in case a webhook was delayed or missed.
    """
    pages = await get_assigned_pages()
    if not pages:
        return {"ok": False, "reason": "no_assigned_pages", "created": 0, "repeats": 0, "duplicates": 0}

    cutoff = utc_now() - timedelta(hours=max(1, min(hours_back, 168)))
    all_mappings = list((await db.execute(select(CampaignMapping))).scalars().all())
    default_dealership_id = await _resolve_default_dealership_id(db)

    created = 0
    repeats = 0
    duplicates = 0
    errors = 0

    async with httpx.AsyncClient(timeout=20.0) as client:
        for pid, pinfo in pages.items():
            ptok = pinfo["access_token"]
            pname = pinfo["name"]
            try:
                f_resp = await client.get(
                    f"{META_GRAPH_BASE}/{pid}/leadgen_forms",
                    params={"fields": "id,name,status,leads_count", "limit": 50, "access_token": ptok},
                )
                if f_resp.status_code != 200:
                    continue
                forms = f_resp.json().get("data") or []
                for form in forms:
                    if (form.get("status") or "").upper() != "ACTIVE":
                        continue
                    fid = form.get("id")
                    if not fid:
                        continue
                    l_resp = await client.get(
                        f"{META_GRAPH_BASE}/{fid}/leads",
                        params={
                            "fields": "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform,field_data",
                            "limit": 25,
                            "access_token": ptok,
                        },
                    )
                    if l_resp.status_code != 200:
                        continue
                    for raw_lead in l_resp.json().get("data") or []:
                        ct = _parse_meta_dt(raw_lead.get("created_time"))
                        if ct and ct < cutoff:
                            continue
                        res = await ingest_meta_lead_payload(
                            db,
                            raw_lead,
                            page_id=pid,
                            page_name=pname,
                            all_mappings=all_mappings,
                            default_dealership_id=default_dealership_id,
                        )
                        st = res.get("status")
                        if st == "created":
                            created += 1
                        elif st == "repeat_submission":
                            repeats += 1
                        elif st == "duplicate_exact":
                            duplicates += 1
            except Exception:
                logger.exception("Fallback lead poll failed for Page %s (%s)", pname, pid)
                errors += 1

    out = {
        "ok": True,
        "pages_checked": len(pages),
        "created": created,
        "repeats": repeats,
        "duplicates": duplicates,
        "errors": errors,
    }
    try:
        from app.services.campaign_settings_service import record_meta_leads_sync_status
        await record_meta_leads_sync_status(
            db,
            f"OK: {len(pages)} pages checked · {created} new · {repeats} repeat · {duplicates} dupes",
        )
    except Exception:
        pass
    return out


async def subscribe_all_pages_to_leadgen_webhook() -> Dict[str, Any]:
    """
    Subscribe every assigned Facebook Page to the app's `leadgen` webhook.
    Only touches Page webhook subscription — NEVER touches Ad Accounts or Ads.
    """
    pages = await get_assigned_pages(force_refresh=True)
    if not pages:
        return {"ok": False, "message": "No Pages assigned to the Meta System User.", "pages": []}

    results = []
    async with httpx.AsyncClient(timeout=15.0) as client:
        for pid, pinfo in pages.items():
            ptok = pinfo["access_token"]
            pname = pinfo["name"]
            try:
                resp = await client.post(
                    f"{META_GRAPH_BASE}/{pid}/subscribed_apps",
                    params={"subscribed_fields": "leadgen", "access_token": ptok},
                )
                ok = resp.status_code == 200 and bool(resp.json().get("success"))
                results.append(
                    {
                        "page_id": pid,
                        "page_name": pname,
                        "subscribed": ok,
                        "detail": resp.json() if resp.status_code == 200 else resp.text[:300],
                    }
                )
            except Exception as exc:
                results.append({"page_id": pid, "page_name": pname, "subscribed": False, "detail": str(exc)})

    return {
        "ok": all(r["subscribed"] for r in results),
        "subscribed_count": sum(1 for r in results if r["subscribed"]),
        "total_pages": len(results),
        "pages": results,
    }
