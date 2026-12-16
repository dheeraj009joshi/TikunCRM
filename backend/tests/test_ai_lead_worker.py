"""Checklist and nudge timing for the chat lead worker."""
from datetime import datetime, timezone
from decimal import Decimal

from app.services.ai_lead_worker import (
    fallback_question,
    in_quiet_hours,
    is_worked,
    media_kind,
    missing_checklist,
    next_ai_stage,
    parse_model_payload,
    parse_visit_at,
    quiet_follow_up,
    schedule_first_nudge,
    schedule_morning_nudge,
    should_write,
)


def test_the_lead_bot_stays_on_until_a_super_admin_turns_it_off():
    from app.services.ai_lead_worker import lead_bot_switch

    assert lead_bot_switch(None, True) is True
    assert lead_bot_switch(False, True) is False
    assert lead_bot_switch(True, False) is False


def test_worked_needs_zip_vehicle_down_payment_and_credit():
    fields = dict(
        postal_code=None,
        interested_in=None,
        interested_brand=None,
        down_payment=None,
        credit_score=None,
        credit_note=None,
    )
    assert missing_checklist(**fields) == ["zip", "vehicle", "down_payment", "credit"]
    fields.update(
        postal_code="90210",
        interested_brand="Toyota",
        down_payment=Decimal("1500.00"),
        credit_note="fair",
    )
    assert missing_checklist(**fields) == []
    assert is_worked(**fields) is True


def test_credit_score_counts_without_a_note():
    assert missing_checklist(
        postal_code="30301",
        interested_in="Camry",
        interested_brand=None,
        down_payment=Decimal("500"),
        credit_score=580,
        credit_note=None,
    ) == []


def test_blank_fields_can_be_filled_and_saved_fields_stay():
    assert should_write(None, "90210", False) is True
    assert should_write("90210", "10001", False) is False
    assert should_write("90210", "10001", True) is True
    assert should_write("", "Camry", False) is True


def test_model_json_drops_invented_scores_and_keeps_a_real_zip():
    raw = """
    {"handoff": false, "reply": "How much can you put down?",
     "updates": [
        {"field": "postal_code", "value": "zip 90210-1234", "replace": false},
        {"field": "credit_score", "value": "bad", "replace": false},
        {"field": "credit_note", "value": "bad credit", "replace": false},
        {"field": "down_payment", "value": "$1,500", "replace": false}
     ]}
    """
    parsed = parse_model_payload(raw)
    fields = {item["field"]: item["value"] for item in parsed["updates"]}
    assert fields["postal_code"] == "90210"
    assert "credit_score" not in fields
    assert fields["credit_note"] == "bad credit"
    assert fields["down_payment"] == Decimal("1500.00")
    assert parsed["reply"].startswith("How much")


def test_quiet_hours_and_nudge_times():
    assert in_quiet_hours(22, 21, 9) is True
    assert in_quiet_hours(10, 21, 9) is False
    assert in_quiet_hours(8, 21, 9) is True
    evening = datetime(2026, 12, 15, 1, 0, tzinfo=timezone.utc)  # 8 PM Eastern
    first = schedule_first_nudge(evening, "America/New_York")
    local = first.astimezone(__import__("zoneinfo").ZoneInfo("America/New_York"))
    assert local.hour == 9
    morning = schedule_morning_nudge(
        datetime(2026, 12, 15, 15, 0, tzinfo=timezone.utc),
        "America/New_York",
    )
    morning_local = morning.astimezone(__import__("zoneinfo").ZoneInfo("America/New_York"))
    assert morning_local.hour == 9
    assert morning_local.day == 16


def test_reply_can_book_a_visit_without_inventing_a_time():
    raw = """
    {"handoff": false, "done": true,
     "reply": "You're set for Saturday morning.",
     "follow_up": "See you Saturday.",
     "visit_at": "2026-12-19T15:00:00+00:00",
     "media_note": "Photo of a white Camry",
     "updates": []}
    """
    parsed = parse_model_payload(raw)
    assert parsed["done"] is True
    assert parsed["follow_up"] == "See you Saturday."
    assert parsed["media_note"] == "Photo of a white Camry"
    when = parse_visit_at(parsed["visit_at"], datetime(2026, 12, 15, tzinfo=timezone.utc))
    assert when is not None
    assert parse_visit_at("Saturday", datetime(2026, 12, 15, tzinfo=timezone.utc)) is None


def test_status_moves_forward_and_leaves_later_stages_alone():
    assert next_ai_stage("new", visit=False, done=False, replied=True) == "contacted"
    assert next_ai_stage("contacted", visit=True, done=True, replied=True) == "interested"
    assert next_ai_stage("follow_up", visit=False, done=True, replied=True) == "not_interested"
    assert next_ai_stage("in_showroom", visit=True, done=False, replied=True) is None
    assert next_ai_stage("converted", visit=False, done=True, replied=True) is None
    assert next_ai_stage("interested", visit=False, done=False, replied=True) is None


def test_media_kind_and_quiet_follow_up():
    assert media_kind("image/jpeg", "https://x/a.jpg") == "image"
    assert media_kind("", "https://x/note.ogg") == "audio"
    assert media_kind("video/mp4", "https://x/clip.mp4") == "video"
    assert "Camry" in quiet_follow_up("en", "Camry", None)
    assert quiet_follow_up("es", None, None).startswith("Sigo aquí")


def test_the_model_can_choose_photos_from_the_cars_it_was_given():
    import json

    raw = json.dumps({
        "reply": "Here are two others under your budget.",
        "photos": ["https://photos.example/keep.jpg", "https://photos.example/nope.jpg"],
        "updates": [],
    })
    parsed = parse_model_payload(raw)
    assert parsed["photos"] == ["https://photos.example/keep.jpg", "https://photos.example/nope.jpg"]


def test_memory_is_kept_and_invented_links_are_dropped():
    import json

    from app.services.ai_lead_worker import keep_known_links

    raw = json.dumps({
        "reply": "Map: https://goo.gl/maps/StonecrestHonda Photo: https://photos.example/tacoma.jpg",
        "updates": [{"field": "memory", "value": "Wants a cheaper Toyota truck near 30071.", "replace": True}],
    })
    parsed = parse_model_payload(raw)
    assert parsed["updates"][0]["value"].startswith("Wants a cheaper")
    cleaned = keep_known_links(parsed["reply"], {"matches": [{"photo": "https://photos.example/tacoma.jpg"}]})
    assert "goo.gl" not in cleaned
    assert "photos.example/tacoma.jpg" in cleaned


def test_a_visit_needs_a_real_time_and_store():
    from app.services.ai_lead_worker import agreed_visit

    lot = {"nearest_store_id": "store-1"}
    assert agreed_visit("Customer: Yes send me the location", lot) is False
    assert agreed_visit("Customer: 7pm", {}) is False
    assert agreed_visit("Customer: tomorrow at 5pm", lot) is True


def test_fallback_question_follows_checklist_order():
    assert fallback_question("en", ["zip", "credit"]) == "What's your ZIP code?"
    assert fallback_question("es", ["down_payment"]) == "¿Cuánto puedes dar de enganche?"
    assert fallback_question("en", []) is None
