"""
Direct Meta (Facebook) Lead Ads Ingestion Service.

- Real-time ingestion via Meta `leadgen` webhook (1–3 seconds after form submit)
- 3-minute safety fallback poller across all assigned Pages so zero leads are ever lost
- Mirrors TikunCRM's EXACT duplicate & repeat-submission logic from google_sheets_sync.py:
  1. Uses `external_id = "l:<leadgen_id>"` (identical to existing Google Sheets leads -> zero dupes)
  2. Exact `external_id` already exists -> non-destructive backfill only, skipped as duplicate
  3. Same phone + same dealership already exists (repeat form submit with new leadgen_id):
     - The same leadgen id is logged once. Later polls of that submission do not add another note.
     - Different campaign -> links a new LeadCampaign row, stars lead, updates last_inbound_at,
       reopens Lost -> New (leaves Interested & other stages untouched), notifies repeat interest
     - Same campaign -> stars lead, updates last_inbound_at, reopens Lost -> New
  4. Brand-new person -> creates Customer + Lead, matches CampaignMapping (meta_campaign_id first,
     then pattern/display_name), detects Instant Form language (en/es) from Meta form locale /
     field keys / form copy (falls back to campaign mapping), sends push/email/SMS notifications.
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

# Form language cache: form_id -> {"language": "en"|"es", "locale": str|None, "source": str, "ts": float}
_form_lang_cache: Dict[str, Dict[str, Any]] = {}
_FORM_LANG_TTL = 3600

# Standard Instant Form field keys Meta uses when the form locale is Spanish vs English
_ES_FIELD_KEYS = {
    "nombre_completo",
    "nombre",
    "apellido",
    "número_de_teléfono",
    "numero_de_telefono",
    "telefono",
    "teléfono",
    "correo_electrónico",
    "correo_electronico",
    "correo",
    "código_postal",
    "codigo_postal",
    "código_zip",
    "ciudad",
}
_EN_FIELD_KEYS = {
    "full_name",
    "first_name",
    "last_name",
    "phone_number",
    "phone",
    "email",
    "zip_code",
    "postal_code",
    "city",
    "work_email",
    "work_phone_number",
}

_ES_TEXT_MARKERS = (
    "gracias",
    "estás",
    "estas",
    "estamos",
    "listo",
    "lista",
    "déjanos",
    "dejanos",
    "llamaremos",
    "llámamos",
    "llamamos",
    "contactaremos",
    "contactarnos",
    "aprobar",
    "aprueben",
    "crédito",
    "credito",
    "sin licencia",
    "seguro social",
    "concesionario",
    "vehículo",
    "vehiculo",
    "asesor",
    "español",
    "espanol",
    "completa este formulario",
    "completa nuestro formulario",
    "completar el formulario",
    "formulario de contacto",
    "emocionados",
    "ayudarte",
    "por favor",
    "lo contactaremos",
    "te contactará",
    "te contactara",
    "próximo",
    "proximo",
    "financiamiento",
    "podemos",
    "información",
    "informacion",
    "llama ahora",
    "llamar",
    "hola",
)
_EN_TEXT_MARKERS = (
    "thank you",
    "you're all set",
    "you are all set",
    "we will contact",
    "we'll contact",
    "contact you soon",
    "call now",
    "your next",
    "waiting",
    "perfect",
    "get one step closer",
    "driving home",
    "find your",
    "view website",
    "leave your information",
    "we’ll contact",
)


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


def _normalize_key(value: Optional[str]) -> str:
    return (value or "").strip().lower().replace(" ", "_")


def _score_text_language(text: str) -> Tuple[int, int]:
    """Return (spanish_score, english_score) from Instant Form copy."""
    low = (text or "").lower()
    if not low.strip():
        return 0, 0
    es = sum(1 for m in _ES_TEXT_MARKERS if m in low)
    en = sum(1 for m in _EN_TEXT_MARKERS if m in low)
    # Accented Spanish characters are a strong signal in form copy
    if any(ch in low for ch in "áéíóúñü¿¡"):
        es += 2
    return es, en


def _score_field_keys(keys: List[str]) -> Tuple[int, int]:
    """
    Score Instant Form field keys.
    Spanish keys (nombre_completo, …) are decisive.
    English keys are Meta's default even on Spanish-copy forms, so they do not
    add English weight by themselves — copy/locale decide those cases.
    """
    es = 0
    for raw in keys:
        key = _normalize_key(raw)
        if not key or key in {"phone_number_verified"}:
            continue
        if key in _ES_FIELD_KEYS or any(
            k in key for k in ("nombre", "apellido", "teléfono", "telefono", "correo", "código", "codigo", "número", "numero")
        ):
            es += 3
    return es, 0


def detect_language_from_field_data(field_data: Optional[List[Dict[str, Any]]]) -> Optional[str]:
    """
    Infer 'en' / 'es' from lead field_data keys alone.
    Spanish Instant Forms often emit nombre_completo / número_de_teléfono.
    Returns None when keys are ambiguous (common English keys used on Spanish-copy forms).
    """
    keys = [(item.get("name") or "") for item in (field_data or [])]
    es, en = _score_field_keys(keys)
    if es > en and es > 0:
        return "es"
    if en > es and es == 0 and en > 0:
        # English keys alone are weak — Meta often keeps English keys on Spanish forms
        return None
    return None


def detect_language_from_form_payload(form: Dict[str, Any]) -> Tuple[str, str]:
    """
    Detect Instant Form language from Meta form definition.

    Priority signals (validated against live Carvamonos / Ford / Toyota forms):
    1. locale (es_* / en_*)
    2. Question field keys (nombre_completo vs full_name)
    3. Form copy: headline, thank-you, context card (many Spanish forms keep locale=en_US)
    """
    locale = str(form.get("locale") or "").strip()
    locale_low = locale.lower().replace("-", "_")
    es = 0
    en = 0
    source_bits: List[str] = []

    if locale_low.startswith("es"):
        es += 5
        source_bits.append(f"locale:{locale}")
    elif locale_low.startswith("en"):
        en += 1  # weak — many Spanish-audience forms still report en_US
        source_bits.append(f"locale:{locale}")

    questions = form.get("questions") or []
    q_keys = [str(q.get("key") or "") for q in questions]
    q_labels = [str(q.get("label") or "") for q in questions if q.get("label")]
    key_es, key_en = _score_field_keys(q_keys)
    if key_es or key_en:
        es += key_es
        en += key_en
        source_bits.append("question_keys")

    label_es, label_en = 0, 0
    for label in q_labels:
        a, b = _score_text_language(label)
        label_es += a
        label_en += b
    if label_es or label_en:
        es += label_es
        en += label_en
        source_bits.append("question_labels")

    copy_parts: List[str] = []
    headline = form.get("question_page_custom_headline")
    if headline:
        copy_parts.append(str(headline))
    thank = form.get("thank_you_page") or {}
    for k in ("title", "body", "short_message", "button_text"):
        if thank.get(k):
            copy_parts.append(str(thank[k]))
    ctx = form.get("context_card") or {}
    if ctx.get("title"):
        copy_parts.append(str(ctx["title"]))
    content = ctx.get("content")
    if isinstance(content, list):
        copy_parts.extend(str(c) for c in content if c)
    elif content:
        copy_parts.append(str(content))
    privacy = form.get("privacy_policy") or {}
    if privacy.get("link_text"):
        copy_parts.append(str(privacy["link_text"]))

    copy_es, copy_en = 0, 0
    for part in copy_parts:
        a, b = _score_text_language(part)
        copy_es += a
        copy_en += b
    if copy_es or copy_en:
        # Form intro / thank-you copy is the best signal when locale stays en_US
        es += copy_es * 2
        en += copy_en * 2
        source_bits.append("form_copy")

    form_name = str(form.get("name") or "")
    name_low = form_name.lower()
    if any(tok in name_low for tok in ("spanish", "español", "espanol", "es_la", "es-la")):
        es += 2
        source_bits.append("form_name")
    elif any(tok in name_low for tok in ("english", "en_us", "en-us")):
        en += 2
        source_bits.append("form_name")

    if es > en:
        return "es", "+".join(source_bits) or "scores"
    if en > es:
        return "en", "+".join(source_bits) or "scores"
    # Tie / no signal: prefer Meta locale, else Spanish (dealership default)
    if locale_low.startswith("en"):
        return "en", "locale_fallback"
    return "es", "default_es"


async def fetch_meta_form_language(
    form_id: Optional[str],
    access_token: Optional[str],
    *,
    field_data: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Resolve Instant Form language for a lead.
    Returns {"language": "en"|"es", "locale": optional, "source": str}.
    """
    fid = normalize_meta_form_id(form_id)
    now_ts = time.time()
    if fid and fid in _form_lang_cache:
        cached = _form_lang_cache[fid]
        if now_ts - float(cached.get("ts") or 0) < _FORM_LANG_TTL:
            # A failed form fetch must not hide Spanish field keys on the lead itself.
            if cached.get("source") != "default_es" or not field_data:
                return {
                    "language": cached["language"],
                    "locale": cached.get("locale"),
                    "source": cached.get("source") or "cache",
                }

    token = (access_token or settings.meta_access_token or "").strip()
    form: Dict[str, Any] = {}
    form_fields = (
        "id,name,locale,questions,thank_you_page,context_card,question_page_custom_headline"
    )
    # Try provided token first, then each assigned Page token (form GET requires page privileges).
    tokens_to_try: List[str] = []
    if token:
        tokens_to_try.append(token)
    try:
        pages = await get_assigned_pages()
        for pinfo in pages.values():
            ptok = (pinfo.get("access_token") or "").strip()
            if ptok and ptok not in tokens_to_try:
                tokens_to_try.append(ptok)
    except Exception:
        pass

    if fid and tokens_to_try:
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                last_err = ""
                for tok in tokens_to_try:
                    resp = await client.get(
                        f"{META_GRAPH_BASE}/{fid}",
                        params={"fields": form_fields, "access_token": tok},
                    )
                    if resp.status_code == 200:
                        form = resp.json() or {}
                        break
                    last_err = resp.text[:200]
                if not form:
                    logger.warning(
                        "Meta GET form %s failed after %d token(s): %s",
                        fid,
                        len(tokens_to_try),
                        last_err,
                    )
        except Exception:
            logger.exception("Failed fetching Meta form %s for language detection", fid)

    if form:
        language, source = detect_language_from_form_payload(form)
        locale = form.get("locale")
        result = {"language": language, "locale": locale, "source": source, "form_name": form.get("name")}
        if fid:
            _form_lang_cache[fid] = {**result, "ts": now_ts}
        return result

    # Fallback: field_data keys only (Spanish keys are decisive; English keys alone are not)
    from_fields = detect_language_from_field_data(field_data)
    if from_fields:
        return {"language": from_fields, "locale": None, "source": "field_data_keys"}
    result = {"language": "es", "locale": None, "source": "default_es"}
    if fid:
        _form_lang_cache[fid] = {**result, "ts": now_ts}
    return result


def normalize_meta_form_id(form_id: Optional[str]) -> str:
    """Strip the sheet export prefix (`f:123`) so Graph API lookups use the raw id."""
    fid = str(form_id or "").strip()
    if fid.lower().startswith("f:"):
        fid = fid[2:].strip()
    return fid


def language_hint_from_form_name(name: Optional[str]) -> Optional[str]:
    """English/Spanish only when the form name says so. Otherwise unknown."""
    low = (name or "").lower()
    if any(tok in low for tok in ("spanish", "español", "espanol", "es_la", "es-la")):
        return "es"
    if any(tok in low for tok in ("english", "en_us", "en-us")):
        return "en"
    return None


def confident_form_language(info: Dict[str, Any], form_name: Optional[str] = None) -> Optional[str]:
    """
    en/es only when the Instant Form itself was read.
    A failed form fetch reports source=default_es and must not count as Spanish.
    """
    source = str(info.get("source") or "")
    if source == "default_es":
        return language_hint_from_form_name(form_name) or language_hint_from_form_name(
            str(info.get("form_name") or "") or None
        )
    lang = info.get("language")
    if lang in ("en", "es"):
        return lang
    return language_hint_from_form_name(form_name)


async def resolve_language_from_forms(
    forms: List[Tuple[str, int, Optional[str]]],
) -> Optional[str]:
    """
    Pick en/es from the Instant Forms linked to a campaign.

    Each item is (form_id, weight, form_name). Weight is how many leads use that form.
    Returns None when every form failed to load and the name does not say the language.
    """
    votes = {"en": 0, "es": 0}
    seen: Dict[str, Optional[str]] = {}
    for form_id, weight, form_name in forms:
        fid = normalize_meta_form_id(form_id)
        votes_for = max(int(weight or 1), 1)
        if not fid:
            hint = language_hint_from_form_name(form_name)
            if hint:
                votes[hint] += votes_for
            continue
        if fid not in seen:
            info = await fetch_meta_form_language(fid, None)
            seen[fid] = confident_form_language(info, form_name)
        lang = seen[fid]
        if lang in votes:
            votes[lang] += votes_for
    if votes["en"] > votes["es"]:
        return "en"
    if votes["es"] > votes["en"]:
        return "es"
    return None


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


async def _repeat_submission_already_logged(
    db: AsyncSession,
    lead_id: UUID,
    external_id: str,
) -> bool:
    """True when this Meta leadgen id was already written onto the lead."""
    res = await db.execute(
        select(Activity.id)
        .where(
            Activity.lead_id == lead_id,
            Activity.type == ActivityType.NOTE_ADDED,
            Activity.meta_data["external_id"].astext == external_id,
        )
        .limit(1)
    )
    return res.scalar_one_or_none() is not None


async def ingest_meta_lead_payload(
    db: AsyncSession,
    raw_lead: Dict[str, Any],
    *,
    page_id: Optional[str] = None,
    page_name: Optional[str] = None,
    page_access_token: Optional[str] = None,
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

    # Detect Instant Form language (en/es) from Meta form locale, field keys, and form copy.
    # Prefer form detection over campaign_mapping.language (mappings historically default to es).
    lang_info = await fetch_meta_form_language(
        raw_lead.get("form_id"),
        page_access_token,
        field_data=raw_lead.get("field_data"),
    )
    detected_language = lang_info.get("language") if lang_info.get("language") in ("en", "es") else None
    lead_language = detected_language or (matched_mapping.language if matched_mapping else None) or "es"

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
        "meta_form_locale": lang_info.get("locale"),
        "meta_form_language": lead_language,
        "meta_form_language_source": lang_info.get("source"),
    }
    if lang_info.get("form_name"):
        meta_data["meta_form_name"] = lang_info["form_name"]
    if contact["postal_code"]:
        meta_data["postal_code"] = contact["postal_code"]
    # Store custom form Q&As cleanly
    standard_keys = {
        "full_name", "first_name", "last_name", "phone_number", "phone", "email",
        "zip_code", "postal_code", "phone_number_verified",
        "nombre_completo", "nombre", "apellido", "número_de_teléfono", "numero_de_telefono",
        "telefono", "teléfono", "correo_electrónico", "correo_electronico", "correo",
        "código_postal", "codigo_postal",
    }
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
        if not existing_exact.language and lead_language:
            existing_exact.language = lead_language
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
            # The fallback poll re-reads the last 24h every few minutes. The lead's
            # external_id stays on the original submission, so this leadgen id would
            # otherwise be treated as new and get another note on every poll.
            if await _repeat_submission_already_logged(db, existing_lead.id, external_id):
                return {
                    "status": "duplicate_exact",
                    "lead_id": str(existing_lead.id),
                    "external_id": external_id,
                }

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
            if lead_language and (not existing_lead.language or existing_lead.language != lead_language):
                # Prefer Instant Form language on the latest submission
                existing_lead.language = lead_language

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
                        "meta_form_language": lead_language,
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
        language=lead_language,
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

        # The lead-bot switch does not apply. A new form lead still gets the first text and the WhatsApp opt-in.
        try:
            from app.services.sms_new_lead_service import send_new_lead_texts
            await send_new_lead_texts(db, new_lead.id)
        except Exception as exc:
            logger.warning("New-lead opt-in failed for Meta lead %s: %s", new_lead.id, exc)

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
        page_access_token=tok,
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
                            page_access_token=ptok,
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
