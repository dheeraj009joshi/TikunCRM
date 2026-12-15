"""
Estimated WhatsApp send cost.

Meta charges on delivery, by category and by the recipient's country.
Twilio adds $0.005 per message ($0.001 if the message fails).
Rates below are Meta's October 2026 card for the markets this CRM messages,
plus Meta's published "Other" fallback. The figure shown to an agent is an
estimate, not the invoice.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.whatsapp_log import WhatsAppDirection, WhatsAppLog, WhatsAppStatus

TWILIO_FEE = Decimal("0.005")
TWILIO_FAILED_FEE = Decimal("0.001")
SERVICE_FREE_TIER = 1000

# (marketing, utility, authentication, service) in USD
_NA = (Decimal("0.0250"), Decimal("0.0034"), Decimal("0.0034"), Decimal("0.0034"))
_MX = (Decimal("0.0305"), Decimal("0.0085"), Decimal("0.0085"), Decimal("0.0085"))
_IN = (Decimal("0.0118"), Decimal("0.0014"), Decimal("0.0014"), Decimal("0.0014"))
_GB = (Decimal("0.0635"), Decimal("0.0220"), Decimal("0.0220"), Decimal("0.0220"))
_OTHER = (Decimal("0.0604"), Decimal("0.0077"), Decimal("0.0077"), Decimal("0.0077"))

_BY_REGION = {
    "US": _NA,
    "CA": _NA,
    "PR": _NA,
    "VI": _NA,
    "MX": _MX,
    "IN": _IN,
    "GB": _GB,
}


@dataclass
class WhatsAppQuote:
    category: str
    within_window: bool
    meta_usd: Decimal
    twilio_usd: Decimal
    total_usd: Decimal
    label: str

    @property
    def total_float(self) -> float:
        return float(self.total_usd)


def country_for_phone(phone: str) -> str:
    raw = (phone or "").strip()
    if not raw:
        return "US"
    try:
        import phonenumbers

        parsed = phonenumbers.parse(raw, "US")
        region = phonenumbers.region_code_for_number(parsed)
        return region or "US"
    except Exception:
        digits = "".join(c for c in raw if c.isdigit())
        if digits.startswith("52"):
            return "MX"
        if digits.startswith("91"):
            return "IN"
        if digits.startswith("44"):
            return "GB"
        if digits.startswith("1") or len(digits) == 10:
            return "US"
        return "ZZ"


def _rates(region: str) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    return _BY_REGION.get(region, _OTHER)


async def service_messages_this_month(db: AsyncSession, from_number: Optional[str] = None) -> int:
    now = utc_now()
    start = datetime(now.year, now.month, 1, tzinfo=now.tzinfo)
    query = select(func.count()).select_from(WhatsAppLog).where(
        WhatsAppLog.direction == WhatsAppDirection.OUTBOUND,
        WhatsAppLog.pricing_category == "service",
        WhatsAppLog.created_at >= start,
        WhatsAppLog.status.in_(
            [WhatsAppStatus.SENT, WhatsAppStatus.DELIVERED, WhatsAppStatus.READ]
        ),
    )
    if from_number:
        query = query.where(WhatsAppLog.from_number == from_number)
    result = await db.execute(query)
    return int(result.scalar() or 0)


async def quote_outbound(
    db: AsyncSession,
    to_phone: str,
    category: str,
    within_window: bool,
    from_number: Optional[str] = None,
) -> WhatsAppQuote:
    """
    category: service | utility | marketing | authentication
    Utility templates are free of Meta's fee inside an open customer-service window.
    The first 1,000 service messages per month on a sender are free of Meta's fee.
    Twilio's per-message fee always applies.
    """
    kind = (category or "service").strip().lower()
    if kind not in {"service", "utility", "marketing", "authentication"}:
        kind = "utility"
    marketing, utility, authentication, service = _rates(country_for_phone(to_phone))
    meta = {
        "marketing": marketing,
        "utility": utility,
        "authentication": authentication,
        "service": service,
    }[kind]

    note = ""
    if kind == "utility" and within_window:
        meta = Decimal("0")
        note = "Utility template inside the 24-hour window. Meta fee waived."
    elif kind == "service":
        used = await service_messages_this_month(db, from_number)
        if used < SERVICE_FREE_TIER:
            meta = Decimal("0")
            note = f"Service message. {SERVICE_FREE_TIER - used} of {SERVICE_FREE_TIER} free Meta messages left this month."
        else:
            note = "Service message. Monthly free tier is used up."
    elif kind == "marketing":
        note = "Marketing template. Meta charges this rate even inside the 24-hour window."
    elif kind == "utility":
        note = "Utility template outside the 24-hour window."
    else:
        note = "Authentication template."

    total = meta + TWILIO_FEE
    region = country_for_phone(to_phone)
    label = f"Est. ${total:.4f} · {kind} · {region}"
    if note:
        label = f"{label}. {note}"
    return WhatsAppQuote(
        category=kind,
        within_window=within_window,
        meta_usd=meta,
        twilio_usd=TWILIO_FEE,
        total_usd=total,
        label=label,
    )
