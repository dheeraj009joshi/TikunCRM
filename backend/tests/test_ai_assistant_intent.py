from app.services.ai_assistant_intent import parse_question
from app.services.ai_crm_stats import looks_like_crm_stat
from app.services.crm_content_search_service import should_auto_retrieve_crm_content


QUESTION = (
    "ok now check the leads notes and tell me the numbr of "
    "leads who were intrested but brought somewhere else"
)


def test_typo_count_from_notes_is_not_a_raw_note_search():
    intent = parse_question(QUESTION)
    assert intent["intent"] == "count_from_notes"
    assert intent["wants_count"] is True
    assert intent["were_interested"] is True
    assert intent["note_topic"] == "bought_elsewhere"
    assert looks_like_crm_stat(QUESTION) is True
    assert should_auto_retrieve_crm_content(QUESTION) is False


def test_license_without_stip_means_has_license():
    intent = parse_question(
        "how many leads are interested which has downpayment more than 3000 and have licence"
    )
    assert intent["intent"] == "count_leads"
    assert intent["down_min"] == 3000
    assert intent["has_license"] is True
    assert intent["has_dl_stip"] is None


def test_dl_still_means_stip():
    intent = parse_question("interested leads with DL and 2000 down")
    assert intent["has_dl_stip"] is True
    assert intent["has_license"] is None
