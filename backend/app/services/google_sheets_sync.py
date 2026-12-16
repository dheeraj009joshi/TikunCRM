"""
Google Sheets Lead Sync Service

Fetches leads from Google Sheets and adds new ones to the database.
Supports dynamic sync sources configured via LeadSyncSource model.
"""
import logging
import csv
import io
import re
from datetime import datetime, timezone
from typing import Optional, List, Dict, Any, Set, Tuple, Union
from uuid import UUID

from dateutil import parser as dateutil_parser
import httpx

from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker, selectinload
from sqlalchemy import select, text

from app.models.lead import Lead, LeadSource
from app.models.customer import Customer
from app.models.lead_campaign import LeadCampaign
from app.services.campaign_version_service import ensure_current_version
from app.services.customer_service import CustomerService
from app.services.lead_stage_service import LeadStageService
from app.models.dealership import Dealership
from app.models.activity import Activity, ActivityType
from app.models.lead_sync_source import LeadSyncSource
from app.models.campaign_mapping import CampaignMapping
from app.models.campaign_extensions import CampaignChangeLog
from app.core.config import settings
from app.core.timezone import utc_now
from app.db.database import get_engine_url_and_connect_args

logger = logging.getLogger(__name__)


async def _lead_campaign_association_exists(
    session: AsyncSession,
    lead_id: UUID,
    matched_mapping: Optional[CampaignMapping],
    campaign_name: str,
) -> bool:
    """True if this lead is already linked to this campaign (one row per campaign)."""
    q = select(LeadCampaign.id).where(LeadCampaign.lead_id == lead_id)
    if matched_mapping is not None:
        q = q.where(LeadCampaign.campaign_mapping_id == matched_mapping.id)
    else:
        q = q.where(
            LeadCampaign.campaign_mapping_id.is_(None),
            LeadCampaign.campaign_name == campaign_name,
        )
    r = await session.execute(q.limit(1))
    return r.scalar_one_or_none() is not None


async def _reopen_lost_duplicate(session: AsyncSession, lead: Lead) -> bool:
    """A lead that submits again while Lost goes back to New.

    Interested and every other stage are left alone.
    """
    stage = lead.stage
    if stage is None or (stage.name or "").lower() != "lost":
        return False

    new_stage = await LeadStageService.get_stage_by_name(session, "new", lead.dealership_id)
    if new_stage is None:
        logger.warning("No New stage for lead %s; left as Lost", lead.id)
        return False

    old_label = stage.display_name or "Lost"
    lead.stage_id = new_stage.id
    lead.stage = new_stage
    lead.is_active = True
    lead.closed_at = None
    if (lead.outcome or "").lower() == "lost":
        lead.outcome = None
    lead.last_activity_at = utc_now()
    session.add(
        Activity(
            type=ActivityType.STATUS_CHANGED,
            description=(
                f"Status changed from {old_label} to {new_stage.display_name} "
                f"because this lead submitted again"
            ),
            user_id=None,
            lead_id=lead.id,
            dealership_id=lead.dealership_id,
            meta_data={
                "old_status": old_label,
                "new_status": new_stage.display_name,
                "performer_name": "System",
                "reason": "duplicate_inbound",
            },
        )
    )
    logger.info("Reopened lost lead %s to New after a new submission", lead.id)
    return True

# Legacy hardcoded configuration (for backward compatibility)
LEGACY_GOOGLE_SHEET_ID = "1_7Qdzgjj9Ye5V7ZW0_gYblqU8V9pkbjDjkahTl8O4kI"
LEGACY_GOOGLE_SHEET_GID = "0"


def get_sync_session_maker():
    """Return a session maker tuned for long-running sheet sync jobs."""
    from app.db.database import get_background_session_maker

    return get_background_session_maker()


def parse_full_name(full_name: str) -> tuple[str, Optional[str]]:
    """Parse full name into first name and last name."""
    if not full_name:
        return "Unknown", None
    
    parts = full_name.strip().split(maxsplit=1)
    first_name = parts[0] if parts else "Unknown"
    last_name = parts[1] if len(parts) > 1 else None
    
    return first_name, last_name


def clean_phone(phone: str) -> Optional[str]:
    """Clean phone number - remove prefix 'p:' if present."""
    if not phone:
        return None

    phone = phone.strip()
    if phone.startswith("p:"):
        phone = phone[2:]

    cleaned = "".join(c for c in phone if c.isdigit() or c == "+")
    return _truncate(cleaned, 20) if cleaned else None


def _truncate(value: Optional[str], max_len: int) -> Optional[str]:
    """Trim strings to fit VARCHAR columns during sheet import."""
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if len(text) <= max_len:
        return text
    return text[:max_len]


def _sheet_postal_code(row: Dict[str, str]) -> Optional[str]:
    """Zip from sheets that include one. Header names differ by form."""
    direct = _get_first_non_empty(
        row,
        "zip_code",
        "zipcode",
        "zip",
        "postal_code",
        "postal",
        "postcode",
        "post_code",
        "Zip Code",
        "ZIP Code",
        "Postal Code",
        "Post Code",
    )
    if direct:
        return _truncate(direct, 20)
    for key, value in row.items():
        normalized = re.sub(r"[^a-z]", "", (key or "").lower())
        if normalized not in {"zip", "zipcode", "postalcode", "postal", "postcode"} and "zipcode" not in normalized:
            continue
        text = (value or "").strip()
        if text:
            return _truncate(text, 20)
    return None


def _get_first_non_empty(row: Dict[str, str], *keys: str) -> Optional[str]:
    """Get first non-empty value from row for any of the given keys."""
    for k in keys:
        v = (row.get(k) or '').strip()
        if v:
            return v
    row_lower_to_key = {key.lower(): key for key in row}
    for k in keys:
        kl = k.lower()
        if kl in row_lower_to_key:
            v = (row.get(row_lower_to_key[kl]) or '').strip()
            if v:
                return v
    return None


def _parse_created_time(created_time_str: str) -> Optional[datetime]:
    """Parse created_time string to timezone-aware datetime."""
    if not (created_time_str or "").strip():
        return None
    try:
        dt = dateutil_parser.parse(created_time_str.strip())
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _extract_campaign_name(row: Dict[str, str]) -> str:
    """Extract and truncate the raw campaign name from a sheet row."""
    raw = (
        row.get("campaign_name", "")
        or row.get("Campaign", "")
        or row.get("campaign", "")
        or row.get("Lead Type", "")
        or row.get("lead_type", "")
    ).strip()
    return _truncate(raw, 255) or ""


def find_matching_campaign(
    campaign_name: str,
    mappings: List[CampaignMapping],
    include_inactive: bool = False,
) -> Optional[CampaignMapping]:
    """Find the first matching campaign mapping for a given campaign name.
    Active mappings are always checked first (in priority order). When
    include_inactive=True, inactive mappings are checked as a fallback so
    late-arriving rows stay attached to their campaign instead of creating
    duplicate mappings.
    """
    if not campaign_name or not mappings:
        return None
    
    sorted_mappings = sorted(mappings, key=lambda m: m.priority)
    
    for mapping in sorted_mappings:
        if not mapping.is_active:
            continue
        if mapping.matches(campaign_name):
            return mapping

    if include_inactive:
        for mapping in sorted_mappings:
            if mapping.is_active:
                continue
            if mapping.matches(campaign_name):
                return mapping
    
    return None


def _language_label(language: str) -> str:
    return "English" if language == "en" else "Spanish"


async def assign_detected_campaign_language(
    session: AsyncSession,
    mapping: CampaignMapping,
    language: str,
) -> bool:
    """
    Set a campaign's language from its linked Instant Form and stamp that
    language onto the leads already attached to the campaign.
    """
    if language not in ("en", "es"):
        return False
    previous = mapping.language if mapping.language in ("en", "es") else "es"
    if previous == language:
        return False
    mapping.language = language
    await session.execute(
        text(
            """
            UPDATE leads
            SET language = :lang
            WHERE campaign_mapping_id = :mid
               OR id IN (
                    SELECT lead_id FROM lead_campaigns WHERE campaign_mapping_id = :mid
               )
            """
        ),
        {"lang": language, "mid": str(mapping.id)},
    )
    session.add(
        CampaignChangeLog(
            campaign_mapping_id=mapping.id,
            category="language",
            scope="internal",
            summary=(
                f"Lead language changed from {_language_label(previous)} "
                f"to {_language_label(language)} based on the linked form"
            )[:255],
            previous_value=previous,
            new_value=language,
            reason="Detected from the Instant Form fields linked to this campaign",
            is_manual=False,
        )
    )
    logger.info(
        "Campaign %s language %s -> %s from linked form",
        mapping.id,
        previous,
        language,
    )
    return True


async def language_for_synced_lead(
    meta_data: Optional[Dict[str, Any]],
    mapping: Optional[CampaignMapping],
) -> Optional[str]:
    """Lead language follows the form on the row, then the campaign mapping."""
    from app.services.meta_lead_ingestion_service import resolve_language_from_forms

    meta = meta_data or {}
    form_id = str(meta.get("form_id") or meta.get("meta_form_id") or "").strip()
    form_name = meta.get("form_name") or meta.get("meta_form_name")
    detected = None
    if form_id or form_name:
        detected = await resolve_language_from_forms([(form_id, 1, form_name)])
    if detected in ("en", "es"):
        return detected
    if mapping and mapping.language in ("en", "es"):
        return mapping.language
    return None


def _is_invalid_campaign_name(name: Optional[str]) -> bool:
    """Reject error messages / URLs / spreadsheet errors written into the campaign column."""
    raw = (name or "").strip()
    if not raw:
        return True
    low = raw.lower()
    if any(
        bad in low
        for bad in (
            "don't have enough permission",
            "facebook.com/business/help",
            "http://",
            "https://",
        )
    ):
        return True
    if raw.upper() in ("#REF!", "#N/A", "#ERROR!", "#VALUE!", "#NAME?", "#DIV/0!", "N/A"):
        return True
    return False


async def auto_discover_campaign_mappings(
    session: AsyncSession,
    source: LeadSyncSource,
    rows: List[Dict[str, str]],
    existing_mappings: List[CampaignMapping],
) -> tuple[List[CampaignMapping], int]:
    """
    Automatically create CampaignMapping records for any distinct campaign name
    present in the sheet that does not already match an existing mapping.
    Language comes from the Instant Form linked on the sheet rows (English or
    Spanish). When the form cannot be read, language stays Spanish.
    Dealership defaults to source.default_dealership_id or Carvamonos.
    """
    from app.core.access_scope import get_carvaminos_dealership_id

    # Collect unique campaign names, their Meta campaign IDs (if present), and earliest created_time
    campaign_earliest: Dict[str, Optional[datetime]] = {}
    campaign_meta_ids: Dict[str, str] = {}
    # form key -> (weight, form_id, form_name) per campaign name
    campaign_forms: Dict[str, Dict[str, Tuple[int, str, Optional[str]]]] = {}
    for row in rows:
        cname = _extract_campaign_name(row)
        if not cname:
            continue
        raw_cid = str(row.get("campaign_id") or "").strip()
        if raw_cid.lower().startswith("c:"):
            raw_cid = raw_cid[2:].strip()
        if raw_cid and cname not in campaign_meta_ids:
            campaign_meta_ids[cname] = raw_cid
        form_id = str(row.get("form_id") or "").strip()
        form_name = str(row.get("form_name") or "").strip() or None
        if form_id or form_name:
            bucket = campaign_forms.setdefault(cname, {})
            key = form_id or f"name:{(form_name or '').lower()}"
            prev = bucket.get(key)
            if prev:
                bucket[key] = (prev[0] + 1, form_id, form_name)
            else:
                bucket[key] = (1, form_id, form_name)
        created_dt = _parse_created_time(row.get("created_time", ""))
        if cname not in campaign_earliest:
            campaign_earliest[cname] = created_dt
        elif created_dt is not None:
            prev = campaign_earliest[cname]
            if prev is None or created_dt < prev:
                campaign_earliest[cname] = created_dt

    async def _language_for_campaign(cname: str) -> Optional[str]:
        from app.services.meta_lead_ingestion_service import resolve_language_from_forms
        from app.services.meta_insights_sync_service import language_for_meta_campaign

        forms = [
            (form_id, weight, form_name)
            for weight, form_id, form_name in (campaign_forms.get(cname) or {}).values()
        ]
        detected = await resolve_language_from_forms(forms) if forms else None
        if detected:
            return detected
        meta_cid = campaign_meta_ids.get(cname)
        if meta_cid:
            return await language_for_meta_campaign(meta_cid)
        return None

    if not campaign_earliest:
        return existing_mappings, 0

    default_dealership_id = source.default_dealership_id
    if default_dealership_id is None:
        default_dealership_id = await get_carvaminos_dealership_id(session)

    def _norm_camp(val: Optional[str]) -> str:
        return (val or "").strip().strip("-_ ").lower()

    existing_patterns_lower = {
        (m.match_pattern or "").strip().lower() for m in existing_mappings
    }
    existing_norm_names = set()
    existing_meta_cids: Dict[str, CampaignMapping] = {}
    for m in existing_mappings:
        if m.match_pattern:
            existing_norm_names.add(_norm_camp(m.match_pattern))
        if m.display_name:
            existing_norm_names.add(_norm_camp(m.display_name))
        if getattr(m, "meta_campaign_id", None):
            existing_meta_cids[str(m.meta_campaign_id).strip()] = m

    all_mappings = list(existing_mappings)
    auto_created = 0

    for cname, earliest_dt in campaign_earliest.items():
        if _is_invalid_campaign_name(cname):
            continue
        # 1. Match by Meta campaign_id first (handles renamed Meta campaigns without duplicating)
        row_meta_cid = campaign_meta_ids.get(cname)
        if row_meta_cid and row_meta_cid in existing_meta_cids:
            matched_meta = existing_meta_cids[row_meta_cid]
            if matched_meta.started_at is None and earliest_dt is not None:
                matched_meta.started_at = earliest_dt
            if matched_meta.is_auto_mapped and (matched_meta.language or "es") == "es":
                detected = await _language_for_campaign(cname)
                if detected:
                    await assign_detected_campaign_language(session, matched_meta, detected)
            continue

        # 2. Match by existing pattern / display name (including trailing hyphen/space normalization)
        matched = find_matching_campaign(cname, all_mappings, include_inactive=True)
        if matched is not None:
            if matched.started_at is None and earliest_dt is not None:
                matched.started_at = earliest_dt
            if matched.is_auto_mapped and (matched.language or "es") == "es":
                detected = await _language_for_campaign(cname)
                if detected:
                    await assign_detected_campaign_language(session, matched, detected)
            continue

        if cname.lower() in existing_patterns_lower or _norm_camp(cname) in existing_norm_names:
            continue

        detected = await _language_for_campaign(cname)
        new_mapping = CampaignMapping(
            sync_source_id=source.id,
            match_pattern=cname,
            match_type="exact",
            display_name=cname,
            language=detected or "es",
            dealership_id=default_dealership_id,
            priority=100,
            is_active=True,
            is_auto_mapped=True,
            started_at=earliest_dt or utc_now(),
        )
        if row_meta_cid:
            new_mapping.meta_campaign_id = row_meta_cid
        session.add(new_mapping)
        await session.flush()
        await ensure_current_version(session, new_mapping)
        if detected and detected != "es":
            # Record why this campaign is English instead of the historical Spanish default.
            new_mapping.language = "es"
            await assign_detected_campaign_language(session, new_mapping, detected)
        all_mappings.append(new_mapping)
        existing_patterns_lower.add(cname.lower())
        existing_norm_names.add(_norm_camp(cname))
        auto_created += 1

    if auto_created:
        logger.info(
            "Auto-mapped %d new campaign(s) for sync source '%s'",
            auto_created,
            source.name,
        )

    return all_mappings, auto_created


def parse_sheet_row(
    row: Dict[str, str],
    headers: List[str],
    sync_source: Optional[LeadSyncSource] = None,
    campaign_mappings: Optional[List[CampaignMapping]] = None,
) -> Optional[Dict[str, Any]]:
    """Parse a single row from the Google Sheet into lead data."""
    try:
        full_name = row.get('full_name', '').strip()
        if not full_name:
            return None
        
        phone = row.get('phone_number', '')
        phone = clean_phone(phone)
        if not phone:
            return None
        
        first_name, last_name = parse_full_name(full_name)
        first_name = _truncate(first_name, 100) or "Unknown"
        last_name = _truncate(last_name, 100)

        lead_id_col = row.get("lead_id_col", "").strip()
        if lead_id_col.startswith("l:"):
            sheet_lead_id = lead_id_col
            external_id = _truncate(lead_id_col, 255)
        else:
            sheet_lead_id = None
            external_id = _truncate(f"sheet:{phone}", 255)
        
        notes_parts = []
        if row.get('notes'):
            notes_parts.append(f"Notes: {row['notes']}")
        if row.get('Second Follow Up'):
            notes_parts.append(f"2nd Follow Up: {row['Second Follow Up']}")
        if row.get('3rd Follow Up'):
            notes_parts.append(f"3rd Follow Up: {row['3rd Follow Up']}")
        if row.get('4th Follow Up'):
            notes_parts.append(f"4th Follow Up: {row['4th Follow Up']}")
        if row.get('appt'):
            notes_parts.append(f"Appt: {row['appt']}")
        notes = ' | '.join(notes_parts) if notes_parts else None
        
        location = row.get('location', '').strip()
        origin = row.get('origin', '').strip()
        sheet_status = row.get('lead_status', 'CREATED').strip()
        platform = row.get('platform', '').strip()
        
        campaign_name_raw = (
            row.get("campaign_name", "")
            or row.get("Campaign", "")
            or row.get("campaign", "")
            or row.get("Lead Type", "")
            or row.get("lead_type", "")
        ).strip()
        campaign_name = _truncate(campaign_name_raw, 255) or ""
        campaign_id = row.get('campaign_id', '').strip()
        ad_name = row.get('ad_name', '').strip()
        ad_id = row.get('ad_id', '').strip()
        adset_name = row.get('adset_name', '').strip()
        adset_id = row.get('adset_id', '').strip()
        form_name = row.get('form_name', '').strip()
        form_id = row.get('form_id', '').strip()
        is_organic = row.get('is_organic', '').strip()
        created_time = row.get('created_time', '').strip()
        
        # Find matching campaign mapping
        matched_mapping = None
        source_display = None
        target_dealership_id = None
        
        if campaign_mappings:
            matched_mapping = find_matching_campaign(campaign_name, campaign_mappings, include_inactive=True)
            if matched_mapping:
                source_display = matched_mapping.display_name
                target_dealership_id = matched_mapping.dealership_id
        
        # Fall back to sync source default dealership
        if not target_dealership_id and sync_source:
            target_dealership_id = sync_source.default_dealership_id
            if not source_display and sync_source.default_campaign_display:
                source_display = sync_source.default_campaign_display
        
        meta_data = {
            "sheet_lead_id": sheet_lead_id,
            "platform": platform,
            "campaign_name": campaign_name_raw or campaign_name,
            "campaign_id": campaign_id,
            'ad_name': ad_name,
            'ad_id': ad_id,
            'adset_name': adset_name,
            'adset_id': adset_id,
            'form_name': form_name,
            'form_id': form_id,
            'is_organic': is_organic,
            'location': location,
            'origin': origin,
            'sheet_status': sheet_status,
            'created_time': created_time,
        }
        
        if source_display:
            meta_data['source_display'] = source_display
        
        # Parse financial columns
        downpayment = _get_first_non_empty(
            row, 'downpayment', 'down_payment', 'Down Payment', 'Down payment', 'down payment'
        )
        loan_amount = _get_first_non_empty(
            row, 'loan_amount', 'Loan Amount', 'Loan amount', 'loan amount'
        )
        vehicle_price = _get_first_non_empty(
            row, 'vehicle_price', 'Vehicle Price', 'Vehicle price', 'vehicle price', 'price'
        )
        if downpayment:
            meta_data['downpayment'] = downpayment
        if loan_amount:
            meta_data['loan_amount'] = loan_amount
        if vehicle_price:
            meta_data['vehicle_price'] = vehicle_price

        postal_code = _sheet_postal_code(row)
        if postal_code:
            meta_data["postal_code"] = postal_code

        from app.services.sms_consent_service import extract_consent_columns
        consent_columns = extract_consent_columns(row)
        if consent_columns:
            meta_data["sms_consent_columns"] = consent_columns
        
        # Parse created_time for all leads (not just FB/IG) to preserve actual lead date
        created_at = None
        if created_time:
            parsed = _parse_created_time(created_time)
            if parsed:
                created_at = parsed
        
        return {
            'external_id': external_id,
            'first_name': first_name,
            'last_name': last_name,
            'phone': phone,
            'source': LeadSource.GOOGLE_SHEETS,
            'notes': notes,
            'meta_data': meta_data,
            "created_at": created_at,
            "campaign_name_raw": campaign_name,
            "matched_mapping": matched_mapping,
            'target_dealership_id': target_dealership_id,
            "postal_code": postal_code,
        }
        
    except Exception as e:
        logger.error(f"Error parsing sheet row: {e}")
        return None


async def fetch_sheet_data_from_url(export_url: str) -> tuple[List[Dict[str, str]], List[str]]:
    """Fetch data from a Google Sheet URL."""
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(export_url, follow_redirects=True)
            response.raise_for_status()
            
            content = response.text
            reader = csv.reader(io.StringIO(content))
            
            headers = next(reader, [])
            if not headers:
                logger.warning("No headers found in Google Sheet")
                return [], []
            
            rows = []
            for row_values in reader:
                if not row_values:
                    continue
                    
                row_dict = {}
                for i, value in enumerate(row_values):
                    if i == 0:
                        row_dict['lead_id_col'] = value.strip() if value else ''
                    elif i < len(headers):
                        header = headers[i]
                        if header and header not in row_dict:
                            row_dict[header] = value.strip() if value else ''
                
                rows.append(row_dict)
            
            logger.info(f"Fetched {len(rows)} rows from Google Sheet with {len(headers)} columns")
            return rows, headers
            
    except httpx.HTTPError as e:
        logger.error(f"HTTP error fetching Google Sheet: {e}")
        return [], []
    except Exception as e:
        logger.error(f"Error fetching Google Sheet: {e}")
        return [], []


async def fetch_sheet_data() -> tuple[List[Dict[str, str]], List[str]]:
    """Legacy function for backward compatibility."""
    export_url = f"https://docs.google.com/spreadsheets/d/{LEGACY_GOOGLE_SHEET_ID}/export?format=csv&gid={LEGACY_GOOGLE_SHEET_GID}"
    return await fetch_sheet_data_from_url(export_url)


async def fetch_sheet_data_raw(sheet_id: str, sheet_gid: str = "0") -> List[Dict[str, str]]:
    """
    Fetch raw data from a Google Sheet by sheet ID and GID.
    Used for previewing sheets before creating a sync source.
    Returns list of row dictionaries.
    """
    export_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={sheet_gid}"
    rows, headers = await fetch_sheet_data_from_url(export_url)
    return rows


async def get_existing_external_ids(session: AsyncSession) -> Set[str]:
    """Get all existing external_ids in one query."""
    result = await session.execute(
        select(Lead.external_id).where(Lead.external_id.isnot(None))
    )
    return {row[0] for row in result.fetchall()}


async def _fill_missing_postal_codes(
    session: AsyncSession,
    pairs: List[Tuple[UUID, str]],
) -> None:
    """Write a sheet zip onto the customer only when that field is still empty."""
    by_customer: Dict[UUID, str] = {}
    for customer_id, postal in pairs:
        if customer_id and postal and customer_id not in by_customer:
            by_customer[customer_id] = postal
    if not by_customer:
        return
    result = await session.execute(select(Customer).where(Customer.id.in_(list(by_customer))))
    for customer in result.scalars().all():
        if not customer.postal_code:
            customer.postal_code = by_customer[customer.id]


async def get_existing_leads_by_external_id(
    session: AsyncSession, external_ids: Set[str]
) -> Dict[str, Lead]:
    """Get existing leads by external_id."""
    if not external_ids:
        return {}
    result = await session.execute(
        select(Lead).where(Lead.external_id.in_(external_ids))
    )
    leads = result.scalars().all()
    return {lead.external_id: lead for lead in leads}


async def load_leads_by_phone_dealership_pairs(
    session: AsyncSession,
    pairs: List[Tuple[str, Optional[UUID]]],
) -> Dict[Tuple[str, Optional[UUID]], Lead]:
    """
    For each (phone, dealership_id), return one existing lead (newest first).
    Multi-campaign / duplicate detection is scoped to the same dealership only:
    same phone at another dealership is a separate lead, not a duplicate.
    """
    if not pairs:
        return {}
    unique_pairs = list({(p, d) for p, d in pairs})
    by_dealership: Dict[Optional[UUID], Set[str]] = {}
    for phone, did in unique_pairs:
        by_dealership.setdefault(did, set()).add(phone)

    result: Dict[Tuple[str, Optional[UUID]], Lead] = {}
    for dealership_id, phones in by_dealership.items():
        if not phones:
            continue
        stmt = (
            select(Lead, Customer.phone)
            .join(Customer, Lead.customer_id == Customer.id)
            .where(Customer.phone.in_(phones))
        )
        if dealership_id is not None:
            stmt = stmt.where(Lead.dealership_id == dealership_id)
        else:
            stmt = stmt.where(Lead.dealership_id.is_(None))
        stmt = stmt.order_by(Lead.created_at.desc())
        rows = await session.execute(stmt)
        for lead, p in rows.all():
            key = (p, dealership_id)
            if key not in result:
                result[key] = lead
    return result


async def get_lead_by_phone(session: AsyncSession, phone: str) -> Optional[Lead]:
    """Get the first lead associated with a phone number."""
    result = await session.execute(
        select(Lead)
        .join(Customer, Lead.customer_id == Customer.id)
        .where(Customer.phone == phone)
        .order_by(Lead.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


def _empty_sync_result(error: Optional[str] = None) -> Dict[str, Any]:
    return {
        "sheet_total_rows": 0,
        "sheet_valid_leads": 0,
        "new_added": 0,
        "new_leads": 0,
        "leads_updated": 0,
        "updated_leads": 0,
        "duplicates_skipped": 0,
        "skipped_leads": 0,
        "skipped_invalid": 0,
        "error": error,
        "errors": [error] if error else [],
    }


def _format_sync_error(exc: Exception) -> str:
    """Store a concise, user-facing sync error message."""
    msg = str(exc).strip()
    lower = msg.lower()
    if "command timeout" in lower or "query canceled" in lower or "timeout" in lower:
        return (
            "Sync timed out while writing to the database. "
            "Large sheets need more time — retry after the server update, or reduce batch size."
        )
    if "stringdatarighttruncation" in lower or "value too long" in lower:
        return (
            "A value from the sheet was too long for the database "
            "(name, phone, campaign, or lead ID). Values are now auto-trimmed — please sync again."
        )
    if len(msg) > 500:
        return msg[:500] + "…"
    return msg


async def sync_leads_from_source(source: Union[LeadSyncSource, UUID]) -> Dict[str, Any]:
    """
    Sync leads from a specific LeadSyncSource.
    Returns stats about the sync operation.
    """
    source_id = source if isinstance(source, UUID) else source.id
    sync_session_maker = get_sync_session_maker()

    try:
        async with sync_session_maker() as session:
            bootstrap = await session.get(LeadSyncSource, source_id)
            if not bootstrap:
                return _empty_sync_result("Sync source not found")
            export_url = bootstrap.export_url
            source_name = bootstrap.name

        logger.info(f"Starting sync for source: {source_name} (id: {source_id})")

        rows, headers = await fetch_sheet_data_from_url(export_url)

        if not rows:
            logger.info(f"No data fetched from source {source_name}")
            async with sync_session_maker() as session:
                db_source = await session.get(LeadSyncSource, source_id)
                if db_source:
                    db_source.last_synced_at = utc_now()
                    db_source.last_sync_lead_count = 0
                    db_source.last_sync_error = "No data from sheet"
                    await session.commit()
            return _empty_sync_result("No data from sheet")

        sheet_total_rows = len(rows)

        async with sync_session_maker() as session:
            try:
                source = await session.get(LeadSyncSource, source_id)
                if not source:
                    return _empty_sync_result("Sync source not found")
                
                # Get all campaign mappings for this source (active + inactive so late rows stay attached)
                mappings_result = await session.execute(
                    select(CampaignMapping).where(
                        CampaignMapping.sync_source_id == source.id,
                    ).order_by(CampaignMapping.priority)
                )
                campaign_mappings = list(mappings_result.scalars().all())

                # Auto-map any new campaign names found in the sheet. Language comes from the linked form.
                campaign_mappings, _auto_created_campaigns = await auto_discover_campaign_mappings(
                    session, source, rows, campaign_mappings
                )
                
                # Parse all rows
                parsed_leads = []
                skipped_invalid = 0
                
                for row in rows:
                    lead_data = parse_sheet_row(row, headers, source, campaign_mappings)
                    if lead_data:
                        parsed_leads.append(lead_data)
                    else:
                        skipped_invalid += 1
                
                sheet_valid_leads = len(parsed_leads)
                if not parsed_leads:
                    logger.info(f"No valid leads to process from source {source.name}")
                    source.last_synced_at = utc_now()
                    source.last_sync_lead_count = 0
                    source.last_sync_error = None
                    await session.commit()
                    return {
                        "sheet_total_rows": sheet_total_rows,
                        "sheet_valid_leads": 0,
                        "new_added": 0,
                        "new_leads": 0,
                        "leads_updated": 0,
                        "updated_leads": 0,
                        "duplicates_skipped": 0,
                        "skipped_leads": 0,
                        "skipped_invalid": skipped_invalid,
                        "error": None,
                        "errors": [],
                    }
                
                # Check for duplicates
                sheet_external_ids = {ld["external_id"] for ld in parsed_leads}
                existing_leads_map = await get_existing_leads_by_external_id(session, sheet_external_ids)

                # Phone → lead lookup scoped by dealership (same phone elsewhere = new lead, not duplicate)
                phone_dealership_pairs: List[Tuple[str, Optional[UUID]]] = []
                for ld in parsed_leads:
                    ph = ld.get("phone")
                    if not ph:
                        continue
                    tdid = ld.get("target_dealership_id") or source.default_dealership_id
                    phone_dealership_pairs.append((ph, tdid))
                phone_deal_lead_map = await load_leads_by_phone_dealership_pairs(
                    session, phone_dealership_pairs
                )

                tracked_external_ids: Set[str] = set()
                tracked_phone_dealership: Set[Tuple[str, Optional[UUID]]] = set()
                linked_this_run: Set[Tuple[UUID, Optional[UUID], str]] = set()

                new_leads_data: List[Dict[str, Any]] = []
                postal_fills: List[Tuple[UUID, str]] = []
                updated_count = 0
                duplicate_count = 0
                multi_campaign_leads: List[Tuple[Lead, Dict[str, Any]]] = []  # Track leads for notification
                version_ids: Dict[UUID, UUID] = {}

                async def _version_id_for(mapping) -> Optional[UUID]:
                    if mapping is None:
                        return None
                    cached = version_ids.get(mapping.id)
                    if cached:
                        return cached
                    version = await ensure_current_version(session, mapping)
                    version_ids[mapping.id] = version.id
                    return version.id
                
                for lead_data in parsed_leads:
                    ext_id = lead_data["external_id"]
                    phone = lead_data.get("phone")
                    target_dealership_id = lead_data.get("target_dealership_id") or source.default_dealership_id

                    if ext_id in existing_leads_map:
                        # Keep existing lead data untouched; only fill missing references/postal
                        lead = existing_leads_map[ext_id]
                        if not lead.created_at and lead_data.get("created_at"):
                            lead.created_at = lead_data["created_at"]
                        existing_meta = dict(lead.meta_data or {})
                        incoming_meta = lead_data.get("meta_data") or {}
                        for k, v in incoming_meta.items():
                            if k not in existing_meta or existing_meta[k] in (None, ""):
                                existing_meta[k] = v
                        lead.meta_data = existing_meta
                        if not lead.sync_source_id:
                            lead.sync_source_id = source.id
                        if not lead.source_campaign_raw and lead_data.get("campaign_name_raw") and not _is_invalid_campaign_name(lead_data.get("campaign_name_raw")):
                            lead.source_campaign_raw = lead_data["campaign_name_raw"]
                        matched_mapping = lead_data.get("matched_mapping")
                        if matched_mapping and not lead.campaign_mapping_id:
                            lead.campaign_mapping_id = matched_mapping.id
                            if not lead.campaign_version_id:
                                lead.campaign_version_id = await _version_id_for(matched_mapping)
                            matched_mapping.leads_matched += 1
                        if not lead.language:
                            lead.language = await language_for_synced_lead(
                                lead_data.get("meta_data"), matched_mapping
                            )
                        if lead_data.get("postal_code") and lead.customer_id:
                            postal_fills.append((lead.customer_id, lead_data["postal_code"]))
                        updated_count += 1
                    elif ext_id in tracked_external_ids or (
                        phone and (phone, target_dealership_id) in tracked_phone_dealership
                    ):
                        duplicate_count += 1
                    elif phone and (existing_lead := phone_deal_lead_map.get((phone, target_dealership_id))):
                        # Multi-campaign: same dealership, same phone — another campaign row
                        raw_cname = lead_data.get("campaign_name_raw")
                        if _is_invalid_campaign_name(raw_cname):
                            duplicate_count += 1
                            continue
                        campaign_name = raw_cname or "Unknown Campaign"
                        matched_mapping = lead_data.get("matched_mapping")
                        link_key = (
                            existing_lead.id,
                            matched_mapping.id if matched_mapping else None,
                            campaign_name,
                        )

                        if link_key in linked_this_run:
                            duplicate_count += 1
                            continue

                        already_linked = await _lead_campaign_association_exists(
                            session,
                            existing_lead.id,
                            matched_mapping,
                            campaign_name,
                        )
                        if not already_linked:
                            row_created_at = lead_data.get("created_at")
                            now_ts = utc_now()
                            effective_added_at = row_created_at or now_ts
                            lead_campaign = LeadCampaign(
                                lead_id=existing_lead.id,
                                campaign_mapping_id=matched_mapping.id if matched_mapping else None,
                                campaign_version_id=await _version_id_for(matched_mapping),
                                campaign_name=campaign_name,
                                sync_source_id=source.id,
                                added_at=effective_added_at,
                            )
                            session.add(lead_campaign)

                            # Only treat as a fresh repeat submission if the sheet row's own
                            # timestamp is recent (not a historical backfill/re-sync after
                            # editing or removing campaign mappings).
                            is_recent_submission = (
                                row_created_at is None
                                or (now_ts - row_created_at).total_seconds() <= 7 * 86400
                            )
                            if is_recent_submission:
                                existing_lead.is_starred = True
                                if (
                                    existing_lead.last_inbound_at is None
                                    or effective_added_at > existing_lead.last_inbound_at
                                ):
                                    existing_lead.last_inbound_at = effective_added_at
                                await _reopen_lost_duplicate(session, existing_lead)
                                multi_campaign_leads.append((existing_lead, lead_data))
                            if lead_data.get("postal_code") and existing_lead.customer_id:
                                postal_fills.append((existing_lead.customer_id, lead_data["postal_code"]))

                            if matched_mapping:
                                matched_mapping.leads_matched += 1

                            linked_this_run.add(link_key)

                            logger.info(
                                f"Multi-campaign lead: {existing_lead.id} now also in campaign '{campaign_name}' "
                                f"(added_at={effective_added_at.isoformat()}, recent={is_recent_submission})"
                            )
                        else:
                            row_created_at = lead_data.get("created_at")
                            if row_created_at is None or (utc_now() - row_created_at).total_seconds() <= 7 * 86400:
                                existing_lead.is_starred = True

                        duplicate_count += 1
                    else:
                        new_leads_data.append(lead_data)
                        if ext_id:
                            tracked_external_ids.add(ext_id)
                        if phone:
                            tracked_phone_dealership.add((phone, target_dealership_id))
                
                # Create new leads
                created_leads = []
                if new_leads_data:
                    for lead_data in new_leads_data:
                        target_dealership_id = lead_data.get("target_dealership_id") or source.default_dealership_id
                        
                        default_stage = await LeadStageService.get_default_stage(session, target_dealership_id)
                        
                        customer, _ = await CustomerService.find_or_create(
                            session,
                            phone=lead_data['phone'],
                            email=None,
                            first_name=lead_data['first_name'],
                            last_name=lead_data['last_name'],
                            source="google_sheets",
                            postal_code=lead_data.get("postal_code"),
                        )
                        
                        matched_mapping = lead_data.get("matched_mapping")
                        
                        lead_kwargs: Dict[str, Any] = {
                            "customer_id": customer.id,
                            "stage_id": default_stage.id,
                            "source": lead_data["source"],
                            "notes": lead_data["notes"],
                            "meta_data": lead_data["meta_data"],
                            "external_id": lead_data["external_id"],
                            "dealership_id": target_dealership_id,
                            "assigned_to": None,
                            "created_by": None,
                            "sync_source_id": source.id,
                            "campaign_mapping_id": matched_mapping.id if matched_mapping else None,
                            "campaign_version_id": await _version_id_for(matched_mapping),
                            "source_campaign_raw": lead_data.get("campaign_name_raw"),
                            "language": await language_for_synced_lead(
                                lead_data.get("meta_data"), matched_mapping
                            ),
                        }
                        
                        if lead_data.get("created_at"):
                            lead_kwargs["created_at"] = lead_data["created_at"]
                        
                        new_lead = Lead(**lead_kwargs)
                        session.add(new_lead)
                        created_leads.append(new_lead)
                        
                        # Update mapping stats
                        if matched_mapping:
                            matched_mapping.leads_matched += 1
                    
                    await session.flush()
                    
                    # Create activities
                    for lead in created_leads:
                        activity = Activity(
                            type=ActivityType.LEAD_CREATED,
                            description=f"Lead created from {source.display_name} sync",
                            user_id=None,
                            lead_id=lead.id,
                            dealership_id=lead.dealership_id,
                            meta_data={
                                "source": "google_sheets",
                                "sync_source_id": str(source.id),
                                "sync_source_name": source.name,
                                "external_id": lead.external_id,
                            }
                        )
                        session.add(activity)
                
                await _fill_missing_postal_codes(session, postal_fills)

                # Update sync source stats
                source.last_synced_at = utc_now()
                source.last_sync_lead_count = len(created_leads)
                source.total_leads_synced += len(created_leads)
                source.last_sync_error = None

                await session.commit()
                
                # Emit notifications for new leads
                if created_leads:
                    for lead in created_leads:
                        try:
                            from app.services.notification_service import (
                                emit_lead_created,
                                notify_lead_assigned_to_dealership_background,
                            )
                            source_display = (lead.meta_data or {}).get("source_display") or source.display_name
                            await emit_lead_created(
                                str(lead.id),
                                str(lead.dealership_id) if lead.dealership_id else None,
                                {
                                    "first_name": lead.first_name,
                                    "last_name": lead.last_name,
                                    "phone": lead.phone,
                                    "source": source_display,
                                }
                            )
                            
                            if lead.dealership_id:
                                lead_name = lead.full_name or "New Lead"
                                await notify_lead_assigned_to_dealership_background(
                                    lead_id=lead.id,
                                    lead_name=lead_name,
                                    dealership_id=lead.dealership_id,
                                    source=source_display,
                                )
                        except Exception as e:
                            logger.warning(f"Failed to emit notification for lead {lead.id}: {e}")
                        
                        # Enqueue AI outbound call
                        try:
                            from app.services.ai_outbound_service import maybe_enqueue_ai_outbound
                            await maybe_enqueue_ai_outbound(session, lead.id)
                        except Exception as e:
                            logger.error(f"Failed to enqueue AI outbound for sheet lead {lead.id}: {e}")
                        
                        try:
                            from app.services.sms_new_lead_service import send_new_lead_texts
                            await send_new_lead_texts(session, lead.id)
                        except Exception as e:
                            logger.error(f"Failed to send new-lead text for sheet lead {lead.id}: {e}")
                        
                        # WhatsApp auto-send for campaigns with auto_send enabled
                        try:
                            matched_mapping = next(
                                (ld.get("matched_mapping") for ld in parsed_leads if ld.get("external_id") == lead.external_id),
                                None
                            )
                            if matched_mapping and matched_mapping.whatsapp_auto_send:
                                from app.tasks.whatsapp_tasks import send_campaign_whatsapp_for_lead
                                await send_campaign_whatsapp_for_lead(session, lead.id, matched_mapping)
                        except Exception as e:
                            logger.warning(f"Failed to auto-send WhatsApp for lead {lead.id}: {e}")
                    
                    try:
                        from app.services.notification_service import emit_badges_refresh
                        await emit_badges_refresh(unassigned=True)
                    except Exception as e:
                        logger.warning(f"Failed to emit badges refresh: {e}")
                
                # Send notifications for multi-campaign leads
                if multi_campaign_leads:
                    try:
                        from app.services.notification_service import notify_lead_multi_campaign_background
                        for existing_lead, lead_data in multi_campaign_leads:
                            campaign_name = lead_data.get("campaign_name_raw") or "Unknown Campaign"
                            matched_mapping = lead_data.get("matched_mapping")
                            source_display = matched_mapping.display_name if matched_mapping else campaign_name
                            
                            await notify_lead_multi_campaign_background(
                                lead_id=existing_lead.id,
                                lead_name=existing_lead.full_name,
                                new_campaign_name=source_display,
                                dealership_id=existing_lead.dealership_id,
                                assigned_to=existing_lead.assigned_to,
                            )
                    except Exception as e:
                        logger.warning(f"Failed to send multi-campaign notifications: {e}")
                
                result = {
                    "sheet_total_rows": sheet_total_rows,
                    "sheet_valid_leads": sheet_valid_leads,
                    "new_added": len(created_leads),
                    "new_leads": len(created_leads),
                    "leads_updated": updated_count,
                    "updated_leads": updated_count,
                    "duplicates_skipped": duplicate_count,
                    "skipped_leads": duplicate_count,
                    "skipped_invalid": skipped_invalid,
                    "multi_campaign_linked": len(multi_campaign_leads),
                    "error": None,
                    "errors": [],
                }
                
                logger.info(
                    f"Sync complete for {source.name}: "
                    f"{len(created_leads)} new, {updated_count} updated, "
                    f"{len(multi_campaign_leads)} multi-campaign, "
                    f"{duplicate_count} duplicates, {skipped_invalid} invalid"
                )
                
                return result
                
            except Exception as e:
                await session.rollback()
                logger.error(f"Sync failed for source {source_id}: {e}")

                async with sync_session_maker() as error_session:
                    source_update = await error_session.get(LeadSyncSource, source_id)
                    if source_update:
                        source_update.last_sync_error = _format_sync_error(e)
                        await error_session.commit()

                raise

    except Exception as e:
        logger.error(f"Sync failed for source {source_id}: {e}")
        return _empty_sync_result(_format_sync_error(e))


async def fetch_sheet_preview(source: LeadSyncSource, limit: int = 10) -> Dict[str, Any]:
    """Fetch preview data from a sync source sheet."""
    try:
        rows, headers = await fetch_sheet_data_from_url(source.export_url)
        
        if not rows:
            return {
                "total_rows": 0,
                "sample_rows": [],
                "unique_campaigns": [],
                "unmapped_campaigns": [],
            }
        
        # Get campaign mappings
        sync_session_maker = get_sync_session_maker()
        async with sync_session_maker() as session:
            mappings_result = await session.execute(
                select(CampaignMapping).where(
                    CampaignMapping.sync_source_id == source.id,
                    CampaignMapping.is_active == True
                )
            )
            campaign_mappings = list(mappings_result.scalars().all())
        
        # Extract unique campaigns
        campaigns = set()
        for row in rows:
            campaign_name = (
                row.get('campaign_name', '') or row.get('Campaign', '') or 
                row.get('campaign', '') or row.get('Lead Type', '') or row.get('lead_type', '')
            ).strip()
            if campaign_name:
                campaigns.add(campaign_name)
        
        # Find unmapped campaigns
        unmapped = []
        for campaign in campaigns:
            mapping = find_matching_campaign(campaign, campaign_mappings)
            if not mapping:
                unmapped.append(campaign)
        
        # Build sample rows
        sample_rows = []
        for i, row in enumerate(rows[:limit]):
            full_name = row.get('full_name', '').strip()
            phone = clean_phone(row.get('phone_number', ''))
            email = row.get('email', '').strip()
            campaign_name = (
                row.get('campaign_name', '') or row.get('Campaign', '') or 
                row.get('campaign', '') or row.get('Lead Type', '') or row.get('lead_type', '')
            ).strip()
            
            matched_mapping = find_matching_campaign(campaign_name, campaign_mappings)
            
            sample_rows.append({
                "row_number": i + 2,  # Account for header row
                "full_name": full_name or None,
                "phone": phone,
                "email": email or None,
                "campaign_name": campaign_name or None,
                "matched_mapping": matched_mapping.display_name if matched_mapping else None,
                "target_dealership": None,  # Would need to fetch dealership name
            })
        
        return {
            "total_rows": len(rows),
            "sample_rows": sample_rows,
            "unique_campaigns": sorted(list(campaigns)),
            "unmapped_campaigns": sorted(unmapped),
        }
    
    except Exception as e:
        logger.error(f"Preview failed for source {source.name}: {e}")
        raise


async def sync_google_sheet_leads() -> Dict[str, Any]:
    """
    Main sync function - syncs from all active sources.
    Returns combined stats.
    """
    logger.info("Starting Google Sheet lead sync (all sources)...")
    
    sync_session_maker = get_sync_session_maker()
    
    try:
        async with sync_session_maker() as session:
            result = await session.execute(
                select(LeadSyncSource).where(LeadSyncSource.is_active == True)
            )
            sources = [
                (row.id, row.name)
                for row in result.scalars().all()
            ]

        if not sources:
            logger.info("No active sync sources configured - skipping sync")
            return {
                "sheet_total_rows": 0,
                "sheet_valid_leads": 0,
                "new_added": 0,
                "leads_updated": 0,
                "duplicates_skipped": 0,
                "skipped_invalid": 0,
                "sources_synced": 0,
                "errors": [],
            }

        total_stats = {
            "sheet_total_rows": 0,
            "sheet_valid_leads": 0,
            "new_added": 0,
            "leads_updated": 0,
            "duplicates_skipped": 0,
            "skipped_invalid": 0,
            "sources_synced": 0,
            "errors": [],
        }

        for source_id, source_name in sources:
            try:
                stats = await sync_leads_from_source(source_id)
                total_stats["sheet_total_rows"] += stats.get("sheet_total_rows", 0)
                total_stats["sheet_valid_leads"] += stats.get("sheet_valid_leads", 0)
                total_stats["new_added"] += stats.get("new_added", 0)
                total_stats["leads_updated"] += stats.get("leads_updated", 0)
                total_stats["duplicates_skipped"] += stats.get("duplicates_skipped", 0)
                total_stats["skipped_invalid"] += stats.get("skipped_invalid", 0)
                total_stats["sources_synced"] += 1

                if stats.get("error"):
                    total_stats["errors"].append(f"{source_name}: {stats['error']}")

            except Exception as e:
                logger.error(f"Failed to sync source {source_name}: {e}")
                total_stats["errors"].append(f"{source_name}: {str(e)}")
        
        logger.info(f"Sync complete: {total_stats['sources_synced']} sources, {total_stats['new_added']} new leads")
        
        return total_stats
    
    except Exception as e:
        logger.error(f"Google Sheet sync failed: {e}")
        return _empty_sync_result(str(e))


async def _legacy_sync_google_sheet_leads() -> Dict[str, Any]:
    """
    Legacy sync function for backward compatibility.
    Used when no LeadSyncSource is configured.
    """
    logger.info("Running legacy Google Sheet sync...")
    
    try:
        rows, headers = await fetch_sheet_data()
        
        if not rows:
            return _empty_sync_result("No data from sheet")
        
        sheet_total_rows = len(rows)
        
        parsed_leads = []
        skipped_invalid = 0
        
        for row in rows:
            lead_data = parse_sheet_row(row, headers, None, None)
            if lead_data:
                parsed_leads.append(lead_data)
            else:
                skipped_invalid += 1
        
        sheet_valid_leads = len(parsed_leads)
        if not parsed_leads:
            return {
                "sheet_total_rows": sheet_total_rows,
                "sheet_valid_leads": 0,
                "new_added": 0,
                "leads_updated": 0,
                "duplicates_skipped": 0,
                "skipped_invalid": skipped_invalid,
                "error": None,
            }
        
        sync_session_maker = get_sync_session_maker()
        
        new_leads_count = 0
        updated_count = 0
        duplicate_count = 0
        
        async with sync_session_maker() as session:
            try:
                # Look up Toyota South Atlanta dealership
                toyota_south_result = await session.execute(
                    select(Dealership).where(
                        Dealership.name.ilike("%Toyota South Atlanta%")
                    )
                )
                toyota_south = toyota_south_result.scalar_one_or_none()
                target_dealership_id = toyota_south.id if toyota_south else None
                
                sheet_external_ids = {ld["external_id"] for ld in parsed_leads}
                existing_leads_map = await get_existing_leads_by_external_id(session, sheet_external_ids)

                legacy_pairs: List[Tuple[str, Optional[UUID]]] = []
                for ld in parsed_leads:
                    ph = ld.get("phone")
                    if ph:
                        legacy_pairs.append((ph, target_dealership_id))
                phone_deal_lead_map_legacy = await load_leads_by_phone_dealership_pairs(
                    session, legacy_pairs
                )

                tracked_external_ids: Set[str] = set()
                tracked_phone_dealership_legacy: Set[Tuple[str, Optional[UUID]]] = set()

                new_leads: List[Dict[str, Any]] = []
                postal_fills: List[Tuple[UUID, str]] = []
                for lead_data in parsed_leads:
                    ext_id = lead_data["external_id"]
                    phone = lead_data.get("phone")

                    if ext_id in existing_leads_map:
                        lead = existing_leads_map[ext_id]
                        if lead_data.get("created_at"):
                            lead.created_at = lead_data["created_at"]
                        existing_display = (lead.meta_data or {}).get("source_display")
                        merged_meta = {**(lead.meta_data or {}), **lead_data["meta_data"]}
                        if existing_display:
                            merged_meta["source_display"] = existing_display
                        lead.meta_data = merged_meta
                        if lead_data.get("postal_code") and lead.customer_id:
                            postal_fills.append((lead.customer_id, lead_data["postal_code"]))
                        updated_count += 1
                    elif ext_id in tracked_external_ids or (
                        phone and (phone, target_dealership_id) in tracked_phone_dealership_legacy
                    ):
                        duplicate_count += 1
                    elif phone and phone_deal_lead_map_legacy.get((phone, target_dealership_id)):
                        duplicate_count += 1
                    else:
                        new_leads.append(lead_data)
                        if ext_id:
                            tracked_external_ids.add(ext_id)
                        if phone:
                            tracked_phone_dealership_legacy.add((phone, target_dealership_id))
                
                created_leads = []
                if new_leads:
                    default_stage = await LeadStageService.get_default_stage(session, target_dealership_id)
                    
                    for lead_data in new_leads:
                        customer, _ = await CustomerService.find_or_create(
                            session,
                            phone=lead_data['phone'],
                            email=None,
                            first_name=lead_data['first_name'],
                            last_name=lead_data['last_name'],
                            source="google_sheets",
                            postal_code=lead_data.get("postal_code"),
                        )
                        
                        lead_kwargs: Dict[str, Any] = {
                            "customer_id": customer.id,
                            "stage_id": default_stage.id,
                            "source": lead_data["source"],
                            "notes": lead_data["notes"],
                            "meta_data": lead_data["meta_data"],
                            "external_id": lead_data["external_id"],
                            "dealership_id": target_dealership_id,
                            "assigned_to": None,
                            "created_by": None,
                        }
                        if lead_data.get("created_at"):
                            lead_kwargs["created_at"] = lead_data["created_at"]
                        
                        new_lead = Lead(**lead_kwargs)
                        session.add(new_lead)
                        created_leads.append(new_lead)
                    
                    await session.flush()
                    
                    for lead in created_leads:
                        activity = Activity(
                            type=ActivityType.LEAD_CREATED,
                            description="Lead created from Google Sheets import",
                            user_id=None,
                            lead_id=lead.id,
                            dealership_id=lead.dealership_id,
                            meta_data={
                                "source": "google_sheets",
                                "external_id": lead.external_id,
                            }
                        )
                        session.add(activity)
                    
                    new_leads_count = len(new_leads)

                await _fill_missing_postal_codes(session, postal_fills)
                await session.commit()
                
                # Emit notifications
                if created_leads:
                    for lead in created_leads:
                        try:
                            from app.services.notification_service import (
                                emit_lead_created,
                                notify_lead_assigned_to_dealership_background,
                            )
                            source_display = (lead.meta_data or {}).get("source_display") or "google_sheets"
                            await emit_lead_created(
                                str(lead.id),
                                str(lead.dealership_id) if lead.dealership_id else None,
                                {
                                    "first_name": lead.first_name,
                                    "last_name": lead.last_name,
                                    "phone": lead.phone,
                                    "source": source_display,
                                }
                            )
                            
                            if lead.dealership_id:
                                lead_name = lead.full_name or "New Lead"
                                await notify_lead_assigned_to_dealership_background(
                                    lead_id=lead.id,
                                    lead_name=lead_name,
                                    dealership_id=lead.dealership_id,
                                    source=source_display,
                                )
                        except Exception as e:
                            logger.warning(f"Failed to emit notification for lead {lead.id}: {e}")
                        
                        # Enqueue AI outbound call
                        try:
                            from app.services.ai_outbound_service import maybe_enqueue_ai_outbound
                            await maybe_enqueue_ai_outbound(session, lead.id)
                        except Exception as e:
                            logger.error(f"Failed to enqueue AI outbound for sheet lead {lead.id}: {e}")
                        
                        try:
                            from app.services.sms_new_lead_service import send_new_lead_texts
                            await send_new_lead_texts(session, lead.id)
                        except Exception as e:
                            logger.error(f"Failed to send new-lead text for sheet lead {lead.id}: {e}")
                    
                    if new_leads_count > 0:
                        try:
                            from app.services.notification_service import emit_badges_refresh
                            await emit_badges_refresh(unassigned=True)
                        except Exception as e:
                            logger.warning(f"Failed to emit badges refresh: {e}")
                
            except Exception as e:
                await session.rollback()
                raise
        
        return {
            "sheet_total_rows": sheet_total_rows,
            "sheet_valid_leads": sheet_valid_leads,
            "new_added": new_leads_count,
            "leads_updated": updated_count,
            "duplicates_skipped": duplicate_count,
            "skipped_invalid": skipped_invalid,
            "error": None,
        }
    
    except Exception as e:
        logger.error(f"Legacy Google Sheet sync failed: {e}")
        return _empty_sync_result(str(e))


async def send_new_lead_notifications(session: AsyncSession, leads: List[Lead], dealership_id: str):
    """Send notifications for new leads to all dealership team members."""
    try:
        from app.services.notification_service import NotificationService
        
        notification_service = NotificationService(session)
        
        for lead in leads:
            try:
                lead_name = lead.full_name or "New Lead"
                lead_source = (lead.meta_data or {}).get("source_display") or "google_sheets"
                await notification_service.notify_new_lead_to_dealership(
                    dealership_id=dealership_id,
                    lead_name=lead_name,
                    lead_id=lead.id,
                    lead_source=lead_source
                )
            except Exception as e:
                logger.error(f"Failed to send notifications for lead {lead.id}: {e}")
        
    except Exception as e:
        logger.error(f"Failed to send new lead notifications: {e}")
