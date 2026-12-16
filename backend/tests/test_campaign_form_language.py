"""Campaign language follows the Instant Form linked to the campaign."""
import pytest

from app.services.meta_insights_sync_service import _form_ids_from_creative
from app.services.meta_lead_ingestion_service import (
    confident_form_language,
    detect_language_from_form_payload,
    language_hint_from_form_name,
    normalize_meta_form_id,
    resolve_language_from_forms,
)


class TestFormLanguageSignals:
    def test_sheet_form_id_prefix_is_stripped(self):
        assert normalize_meta_form_id("f:12345") == "12345"
        assert normalize_meta_form_id("  99 ") == "99"

    def test_form_name_hints(self):
        assert language_hint_from_form_name("Ford English - March") == "en"
        assert language_hint_from_form_name("Toyota Español") == "es"
        assert language_hint_from_form_name("Generic credit form") is None

    def test_failed_form_fetch_is_not_a_spanish_vote(self):
        assert confident_form_language({"language": "es", "source": "default_es"}) is None

    def test_failed_fetch_can_use_an_explicit_form_name(self):
        info = {"language": "es", "source": "default_es", "form_name": None}
        assert confident_form_language(info, "SUV English leads") == "en"

    def test_english_form_fields_are_english(self):
        language, _source = detect_language_from_form_payload(
            {
                "locale": "en_US",
                "name": "Ford English",
                "questions": [
                    {"key": "full_name", "label": "Full name"},
                    {"key": "phone_number", "label": "Phone number"},
                    {"key": "email", "label": "Email"},
                ],
                "thank_you_page": {"title": "Thank you", "body": "We will contact you soon"},
            }
        )
        assert language == "en"

    def test_spanish_form_fields_stay_spanish_even_when_locale_is_en_us(self):
        language, _source = detect_language_from_form_payload(
            {
                "locale": "en_US",
                "name": "Ford Spanish",
                "questions": [
                    {"key": "nombre_completo", "label": "Nombre completo"},
                    {"key": "número_de_teléfono", "label": "Número de teléfono"},
                ],
                "thank_you_page": {"title": "Gracias", "body": "Te contactaremos pronto"},
            }
        )
        assert language == "es"

    def test_creative_lead_form_id_is_read_from_video_and_link_ads(self):
        ids = _form_ids_from_creative(
            {
                "object_story_spec": {
                    "video_data": {
                        "call_to_action": {"value": {"lead_gen_form_id": "111"}},
                    },
                    "link_data": {
                        "call_to_action": {"value": {"lead_gen_form_id": "222"}},
                    },
                },
                "asset_feed_spec": {
                    "call_to_actions": [{"value": {"lead_gen_form_id": "333"}}],
                },
            }
        )
        assert ids == ["222", "111", "333"]


@pytest.mark.asyncio
async def test_majority_of_linked_forms_picks_the_language(monkeypatch):
    async def fake_fetch(form_id, _token, field_data=None):
        if form_id == "en-form":
            return {"language": "en", "source": "locale:en_US", "form_name": "English"}
        return {"language": "es", "source": "question_keys", "form_name": "Spanish"}

    monkeypatch.setattr(
        "app.services.meta_lead_ingestion_service.fetch_meta_form_language",
        fake_fetch,
    )
    language = await resolve_language_from_forms(
        [("en-form", 8, None), ("es-form", 1, None)]
    )
    assert language == "en"


@pytest.mark.asyncio
async def test_unreadable_form_does_not_force_spanish(monkeypatch):
    async def fake_fetch(_form_id, _token, field_data=None):
        return {"language": "es", "source": "default_es"}

    monkeypatch.setattr(
        "app.services.meta_lead_ingestion_service.fetch_meta_form_language",
        fake_fetch,
    )
    assert await resolve_language_from_forms([("missing", 3, None)]) is None
