from types import SimpleNamespace
from uuid import uuid4

from app.services.ai_assistant_actions import match_mentioned_users


def _user(first: str, last: str = ""):
    return SimpleNamespace(id=uuid4(), first_name=first, last_name=last)


def test_at_first_name_matches_unique_teammate():
    kathleen = _user("Kathleen", "Heredia-Duarte")
    kerelis = _user("Kerelis", "Santos")
    matched = match_mentioned_users("Please call @Kathleen today.", [kathleen, kerelis])
    assert [person.id for person in matched] == [kathleen.id]


def test_at_first_name_does_not_swallow_the_next_word():
    kathleen = _user("Kathleen", "Heredia-Duarte")
    matched = match_mentioned_users("@Kathleen please review.", [kathleen])
    assert [person.id for person in matched] == [kathleen.id]


def test_at_full_name_matches_hyphenated_last_name():
    kathleen = _user("Kathleen", "Heredia-Duarte")
    matched = match_mentioned_users(
        "@Kathleen Heredia-Duarte please review this lead.",
        [kathleen],
    )
    assert [person.id for person in matched] == [kathleen.id]


def test_mention_phrase_without_at_still_matches():
    kerelis = _user("Kerelis", "Santos")
    matched = match_mentioned_users(
        "Mention Kerelis Santos so she can follow up.",
        [kerelis],
    )
    assert [person.id for person in matched] == [kerelis.id]


def test_unique_full_name_in_prose_matches():
    kerelis = _user("Kerelis", "Santos")
    matched = match_mentioned_users(
        "Kerelis Santos should take this lead next.",
        [kerelis],
    )
    assert [person.id for person in matched] == [kerelis.id]


def test_ambiguous_first_name_is_not_guessed():
    one = _user("Maria", "Lopez")
    two = _user("Maria", "Garcia")
    matched = match_mentioned_users("Please tell @Maria.", [one, two])
    assert matched == []


def test_unrelated_note_matches_nobody():
    matched = match_mentioned_users(
        "Customer asked about financing.",
        [_user("Kathleen", "Heredia-Duarte")],
    )
    assert matched == []
