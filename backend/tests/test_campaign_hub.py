"""Unit tests for Campaign Hub: change comparisons, BDC+Super Admin edit permissions, and invalid campaign filtering."""
import asyncio
from datetime import date, datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints.campaign_mappings import get_campaign_editor
from app.core.permissions import UserRole
from app.services.campaign_analytics_service import build_change_comparisons
from app.services.google_sheets_sync import _is_invalid_campaign_name


class TestInvalidCampaignNames:
    def test_rejects_facebook_permission_error_and_urls(self):
        assert _is_invalid_campaign_name(
            "You don't have enough permission. Please refer to this help: https://www.facebook.com/business/help/766393076839635"
        )
        assert _is_invalid_campaign_name("https://example.com/error")
        assert _is_invalid_campaign_name("#REF!")
        assert _is_invalid_campaign_name("#N/A")
        assert _is_invalid_campaign_name("")
        assert _is_invalid_campaign_name(None)

    def test_accepts_valid_campaign_names(self):
        assert not _is_invalid_campaign_name("Spanish SUV inquiries")
        assert not _is_invalid_campaign_name("Cars Leads Campaign | Toyota |Updated")
        assert not _is_invalid_campaign_name("Ford-spanish-15nov-down")


class TestCampaignEditorPermissions:
    def test_super_admin_and_bdc_allowed(self):
        checker = get_campaign_editor()
        for role in (UserRole.SUPER_ADMIN, UserRole.BDC):
            user = SimpleNamespace(role=role)
            assert asyncio.run(checker(current_user=user)) is user

    def test_other_roles_rejected_with_403(self):
        checker = get_campaign_editor()
        for role in (UserRole.DEALERSHIP_ADMIN, UserRole.DEALERSHIP_OWNER, UserRole.SALESPERSON):
            user = SimpleNamespace(role=role)
            with pytest.raises(HTTPException) as exc:
                asyncio.run(checker(current_user=user))
            assert exc.value.status_code == 403


class TestChangeComparisons:
    def test_before_and_after_spend_leads_and_cpl(self):
        # Change on Nov 27 -> Before: Nov 24-26, After: Nov 28-30
        daily_leads = {
            date(2026, 11, 24): 4,
            date(2026, 11, 25): 5,
            date(2026, 11, 26): 6,  # 15 total
            date(2026, 11, 27): 7,
            date(2026, 11, 28): 6,
            date(2026, 11, 29): 8,
            date(2026, 11, 30): 6,  # 20 total
        }
        daily_spend = {
            date(2026, 11, 24): 90.0,
            date(2026, 11, 25): 90.0,
            date(2026, 11, 26): 90.0,  # 270
            date(2026, 11, 28): 90.0,
            date(2026, 11, 29): 90.0,
            date(2026, 11, 30): 90.0,  # 270
        }
        log = SimpleNamespace(
            id=uuid4(),
            summary="Increased daily budget",
            category="budget",
            previous_value="$75",
            new_value="$90",
            effective_at=datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc),
        )
        comparisons = build_change_comparisons(daily_leads, daily_spend, [log], today=date(2026, 12, 5))
        assert len(comparisons) == 1
        c = comparisons[0]
        assert c["before"]["period_label"] == "Nov 24 – 26"
        assert c["before"]["leads"] == 15
        assert c["before"]["spend"] == 270.0
        assert c["before"]["cpl"] == 18.0
        assert c["after"]["period_label"] == "Nov 28 – 30"
        assert c["after"]["leads"] == 20
        assert c["after"]["spend"] == 270.0
        assert c["after"]["cpl"] == 13.5

    def test_estimates_spend_from_budget_when_no_manual_entries(self):
        daily_leads = {
            date(2026, 11, 24): 5,
            date(2026, 11, 25): 5,
            date(2026, 11, 26): 5,  # 15
            date(2026, 11, 28): 10,
            date(2026, 11, 29): 5,
            date(2026, 11, 30): 5,  # 20
        }
        log = SimpleNamespace(
            id=uuid4(),
            summary="Increased daily budget",
            category="budget",
            previous_value="$75",
            new_value="$90",
            effective_at=datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc),
        )
        comparisons = build_change_comparisons(daily_leads, {}, [log], today=date(2026, 12, 5))
        c = comparisons[0]
        assert c["before"]["spend_estimated"] is True
        assert c["before"]["spend"] == 225.0  # 3 * $75
        assert c["before"]["cpl"] == 15.0
        assert c["after"]["spend_estimated"] is True
        assert c["after"]["spend"] == 270.0  # 3 * $90
        assert c["after"]["cpl"] == 13.5

    def test_skips_today_changes_and_display_name_changes(self):
        today_log = SimpleNamespace(
            id=uuid4(),
            summary="Updated daily budget",
            category="budget",
            previous_value=None,
            new_value="$12",
            effective_at=datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc),
        )
        rename_log = SimpleNamespace(
            id=uuid4(),
            summary="Display name changed",
            category="display_name",
            previous_value="old",
            new_value="new",
            effective_at=datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc),
        )
        comparisons = build_change_comparisons(
            {date(2026, 11, 25): 3, date(2026, 11, 29): 4},
            {},
            [today_log, rename_log],
            default_daily_budget=12.0,
            today=date(2026, 12, 3),
        )
        assert comparisons == []
