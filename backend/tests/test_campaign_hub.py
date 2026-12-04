"""Unit tests for Campaign Hub: change comparisons, BDC+Super Admin edit permissions, and invalid campaign filtering."""
import asyncio
from datetime import date, datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints.campaign_mappings import get_campaign_editor
from app.core.permissions import UserRole
from app.services.campaign_analytics_service import (
    apply_publication_deltas,
    build_change_comparisons,
    compute_campaign_window_spend,
    compute_publication_windows,
    resolve_campaign_active_bounds,
)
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


class TestDailyBudgetAndSpendCalculation:
    def test_calculates_spend_and_cpl_from_daily_budget_without_manual_entries(self):
        info = compute_campaign_window_spend(
            window_start=date(2026, 11, 1),
            window_end=date(2026, 11, 10),
            campaign_start=date(2026, 11, 1),
            campaign_end=date(2026, 12, 5),
            budget_type="daily",
            budget_amount=50.0,
            manual_spend_by_date={},
            budget_change_logs=[],
            today=date(2026, 12, 5),
        )
        assert info["active_days"] == 10
        assert info["total_spend"] == 500.0
        assert info["spend_estimated"] is True
        assert info["daily_budget"] == 50.0
        assert round(info["total_spend"] / 25, 2) == 20.0

    def test_respects_historical_budget_changes_and_manual_overrides(self):
        # Nov 1-5 at $50/day ($250), Nov 6-10 at $100/day, with manual $80 override on Nov 8
        logs = [
            SimpleNamespace(
                category="budget",
                summary="Increased daily budget",
                previous_value="$50",
                new_value="$100",
                effective_at=datetime(2026, 11, 6, 10, 0, tzinfo=timezone.utc),
                created_at=datetime(2026, 11, 6, 10, 0, tzinfo=timezone.utc),
            ),
            # Logged spend audit row should NOT distort daily rate timeline
            SimpleNamespace(
                category="budget",
                summary="Logged spend of USD 80 for 2026-11-08",
                previous_value=None,
                new_value=None,
                effective_at=datetime(2026, 11, 8, 12, 0, tzinfo=timezone.utc),
                created_at=datetime(2026, 11, 8, 12, 0, tzinfo=timezone.utc),
            ),
        ]
        info = compute_campaign_window_spend(
            window_start=date(2026, 11, 1),
            window_end=date(2026, 11, 10),
            campaign_start=date(2026, 11, 1),
            campaign_end=date(2026, 12, 5),
            budget_type="daily",
            budget_amount=100.0,
            manual_spend_by_date={date(2026, 11, 8): 80.0},
            budget_change_logs=logs,
            today=date(2026, 12, 5),
        )
        # 5*50 (250) + 4*100 (400) + 1*80 (80) = 730
        assert info["total_spend"] == 730.0
        assert info["actual_spend"] == 80.0
        assert info["estimated_spend"] == 650.0
        assert info["spend_estimated"] is True
        assert info["daily_budget"] == 75.0  # avg of 5d*$50 and 5d*$100

    def test_first_time_budget_entry_applies_across_active_days(self):
        logs = [
            SimpleNamespace(
                category="budget",
                summary="Updated daily budget",
                previous_value=None,
                new_value="$40",
                effective_at=datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc),
                created_at=datetime(2026, 12, 5, 10, 0, tzinfo=timezone.utc),
            ),
        ]
        info = compute_campaign_window_spend(
            window_start=date(2026, 12, 1),
            window_end=date(2026, 12, 5),
            campaign_start=date(2026, 12, 1),
            campaign_end=date(2026, 12, 5),
            budget_type="daily",
            budget_amount=40.0,
            manual_spend_by_date={},
            budget_change_logs=logs,
            today=date(2026, 12, 5),
        )
        assert info["total_spend"] == 200.0
        assert info["daily_budget"] == 40.0

    def test_clamps_to_campaign_start_and_inactive_end(self):
        c_start, c_end = resolve_campaign_active_bounds(
            started_at=datetime(2026, 11, 10, 0, 0, tzinfo=timezone.utc),
            ended_at=None,
            is_active=False,
            first_lead_at=datetime(2026, 11, 10, 5, 0, tzinfo=timezone.utc),
            last_lead_at=datetime(2026, 11, 14, 12, 0, tzinfo=timezone.utc),
            today=date(2026, 12, 5),
        )
        assert c_start == date(2026, 11, 10)
        assert c_end == date(2026, 11, 14)

        info = compute_campaign_window_spend(
            window_start=date(2026, 11, 1),
            window_end=date(2026, 12, 5),
            campaign_start=c_start,
            campaign_end=c_end,
            budget_type="daily",
            budget_amount=30.0,
            manual_spend_by_date={},
            budget_change_logs=[],
            today=date(2026, 12, 5),
        )
        assert info["active_days"] == 5
        assert info["total_spend"] == 150.0

    def test_lifetime_budget_prorated_over_sub_window(self):
        info = compute_campaign_window_spend(
            window_start=date(2026, 11, 1),
            window_end=date(2026, 11, 10),
            campaign_start=date(2026, 11, 1),
            campaign_end=date(2026, 11, 20),
            budget_type="lifetime",
            budget_amount=1000.0,
            manual_spend_by_date={},
            budget_change_logs=[],
            today=date(2026, 12, 5),
        )
        assert info["daily_budget"] == 50.0
        assert info["total_spend"] == 500.0
        assert info["spend_estimated"] is True


class TestPublicationWindowsAndDeltas:
    def test_non_overlapping_windows_and_deltas_match_reference(self):
        # Pub 1: Dec 3 -> Dec 4 (1 day spend: Dec 3), Pub 2: Dec 4 -> Ongoing (Dec 4)
        pub1 = SimpleNamespace(
            publication_number=1,
            published_at=datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc),
            ended_at=None,
        )
        pub2 = SimpleNamespace(
            publication_number=2,
            published_at=datetime(2026, 12, 4, 12, 0, tzinfo=timezone.utc),
            ended_at=None,
        )
        windows = compute_publication_windows(
            [pub1, pub2],
            now=datetime(2026, 12, 4, 23, 0, tzinfo=timezone.utc),
        )
        assert len(windows) == 2
        # Pub 1 spend covers Dec 3 only; Pub 2 spend covers Dec 4 only (no double counting!)
        assert windows[0][3] == date(2026, 12, 3)
        assert windows[0][4] == date(2026, 12, 3)
        assert windows[0][2] == pub2.published_at
        assert windows[1][3] == date(2026, 12, 4)
        assert windows[1][4] == date(2026, 12, 4)
        assert windows[1][2] is None  # Ongoing

        metrics = [
            {
                "leads": 3,
                "daily_budget": 10.0,
                "spend": 10.0,
                "cpl": 3.33,
                "worked_pct": 100.0,
                "interested_pct": 0.0,
                "stips_pct": 0.0,
                "partner_sent_pct": 0.0,
                "appt_set_pct": 0.0,
                "show_rate_pct": 0.0,
                "no_show_pct": 0.0,
                "converted_pct": 0.0,
                "lost_pct": 0.0,
            },
            {
                "leads": 2,
                "daily_budget": 10.0,
                "spend": 10.0,
                "cpl": 5.0,
                "worked_pct": 100.0,
                "interested_pct": 100.0,
                "stips_pct": 0.0,
                "partner_sent_pct": 50.0,
                "appt_set_pct": 50.0,
                "show_rate_pct": 0.0,
                "no_show_pct": 0.0,
                "converted_pct": 0.0,
                "lost_pct": 0.0,
            },
        ]
        apply_publication_deltas(metrics, [1, 2])
        assert metrics[0]["is_baseline"] is True
        assert metrics[1]["is_baseline"] is False
        assert metrics[1]["vs_publication_number"] == 1
        assert metrics[1]["leads_delta"] == -1
        assert metrics[1]["daily_budget_delta"] == 0.0
        assert metrics[1]["spend_delta"] == 0.0
        assert metrics[1]["cpl_delta"] == 1.67
        assert metrics[1]["interested_pct_delta"] == 100.0
        assert metrics[1]["partner_sent_pct_delta"] == 50.0
        assert metrics[1]["appt_set_pct_delta"] == 50.0


