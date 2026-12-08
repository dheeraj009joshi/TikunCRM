"""First-time pipeline milestones.

interested_at is set the first time a lead reaches an interested-family stage
(or is sold) and is never cleared when the stage moves on.
"""
from datetime import datetime
from typing import Optional

from app.core.timezone import utc_now
from app.models.lead import Lead

# Same family the cohort report treats as "interested", plus a sale.
INTERESTED_STAGE_KEYS = {
    "interested",
    "in_showroom",
    "negotiation",
    "qualified",
    "converted",
    "sold",
}


def _stage_key(stage_name: Optional[str]) -> str:
    if not stage_name:
        return ""
    return str(stage_name).strip().lower().replace(" ", "_").replace("'", "")


def mark_interested_if_reached(
    lead: Lead,
    stage_name: Optional[str],
    *,
    when: Optional[datetime] = None,
) -> None:
    """Record the first time this lead was interested. Later stage changes do not clear it."""
    if lead.interested_at is not None:
        return
    key = _stage_key(stage_name)
    outcome = (lead.outcome or "").strip().lower()
    if key not in INTERESTED_STAGE_KEYS and outcome != "converted":
        return
    stamp = when or utc_now()
    if stamp.tzinfo is None:
        from datetime import timezone
        stamp = stamp.replace(tzinfo=timezone.utc)
    lead.interested_at = stamp
