from app.services.sales_boss_scorer import (
    detect_hidden_objections,
    detect_language,
    is_voicemail,
    rule_score_call,
)


def test_voicemail_and_short_calls_are_skipped():
    assert is_voicemail("Please leave a message after the tone", 20)
    result = rule_score_call(
        transcript="Hola",
        duration_seconds=12,
        outcome=None,
        has_appointment=False,
        appointment_confirmed=False,
        appointment_location=None,
        lead_language="es",
    )
    assert result["skipped"] is True


def test_spanish_credit_fear_and_unlocked_visit_are_misses():
    transcript = (
        "Agent: Hola, vi su solicitud. "
        "Customer: Qué requisitos piden? No sé si califico. "
        "Agent: Te mando el catálogo y me llamas mañana."
    )
    objections = detect_hidden_objections(transcript)
    assert "credit_fear" in objections
    result = rule_score_call(
        transcript=transcript,
        duration_seconds=180,
        outcome="interested",
        has_appointment=False,
        appointment_confirmed=False,
        appointment_location=None,
        lead_language="es",
    )
    assert result["skipped"] is False
    miss_ids = {row["id"] for row in result["misses"]}
    assert "saved_crm_appointment" in miss_ids
    assert "inventory_instead_of_visit" in miss_ids or "callback_stall" in miss_ids
    assert result["language"] == "es"
    assert result["next_line_es"]


def test_locked_visit_scores_higher():
    transcript = (
        "Agent: Can you come in tomorrow at 4 to Toyota Morrow, 6865 Jonesboro Road? "
        "Bring your license, ID, and down payment. I saved the appointment. "
        "Customer: Yes, see you tomorrow."
    )
    result = rule_score_call(
        transcript=transcript,
        duration_seconds=200,
        outcome="interested",
        has_appointment=True,
        appointment_confirmed=True,
        appointment_location="6865 Jonesboro Road",
        lead_language="en",
    )
    assert result["skipped"] is False
    assert result["score"] >= 70
    assert detect_language(transcript, "en") == "en"
