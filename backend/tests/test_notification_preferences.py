from app.services.notification_preferences import (
    default_preferences,
    normalize_preferences,
    type_enabled,
)


def test_missing_preferences_default_to_enabled():
    prefs = normalize_preferences(None)
    assert prefs["SALES_COACHING"] is True
    assert prefs["email_enabled"] is True
    assert type_enabled(prefs, "SALES_COACHING") is True


def test_user_can_disable_sales_boss_only():
    prefs = normalize_preferences({"SALES_COACHING": False, "LEAD_ASSIGNED": True})
    assert prefs["SALES_COACHING"] is False
    assert prefs["LEAD_ASSIGNED"] is True
    assert prefs["SMS_RECEIVED"] is True


def test_unknown_keys_are_ignored():
    prefs = normalize_preferences({"NOT_A_TYPE": False, "SALES_COACHING": False})
    assert "NOT_A_TYPE" not in prefs
    assert prefs["SALES_COACHING"] is False
    assert default_preferences()["INCOMING_CALL"] is True
