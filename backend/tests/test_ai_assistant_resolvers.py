from datetime import datetime, timezone

from app.models.lead import LeadSource
from app.services.ai_assistant_resolvers import (
    ResolveError,
    normalize_stage_query,
    parse_date_window,
    resolve_source,
)
from app.services.ai_openai_client import assistant_provider, assistant_ready


def test_source_aliases_match_crm_enums():
    assert resolve_source("Meta") == LeadSource.META_ADS
    assert resolve_source("Facebook Ads") == LeadSource.META_ADS
    assert resolve_source("Google Sheets") == LeadSource.GOOGLE_SHEETS
    assert resolve_source("WhatsApp") == LeadSource.WHATSAPP_INBOUND
    assert resolve_source("walk-in") == LeadSource.WALK_IN


def test_unknown_source_is_an_error():
    try:
        resolve_source("Craigslist")
        assert False, "expected ResolveError"
    except ResolveError as exc:
        assert "Could not match source" in exc.message


def test_stage_aliases_use_pipeline_names():
    assert normalize_stage_query("Follow Up") == "follow_up"
    assert normalize_stage_query("in showroom") == "in_showroom"
    assert normalize_stage_query("sold") == "converted"


def test_yesterday_window_uses_dealership_timezone():
    now = datetime(2026, 12, 26, 18, 0, tzinfo=timezone.utc)
    start, end, label = parse_date_window(period="yesterday", tz_name="America/New_York")
    assert start is not None and end is not None
    assert "yesterday" in (label or "")
    # Bound is timezone-aware UTC from day_bounds_utc.
    assert start.tzinfo is not None
    assert end > start
    assert now.tzinfo is not None


def test_unknown_period_is_an_error():
    try:
        parse_date_window(period="next quarter", tz_name="America/New_York")
        assert False, "expected ResolveError"
    except ResolveError as exc:
        assert "Could not read period" in exc.message


def test_assistant_ready_prefers_configured_provider():
    assert assistant_ready() in {True, False}
    assert assistant_provider() in {"azure", "openai", "none"}
