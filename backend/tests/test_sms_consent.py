from datetime import datetime, timezone

from app.models.customer import Customer
from app.services import sms_consent_service as c
from app.services.sms_broadcast_service import estimate_campaign_cost, in_send_window, preview
from zoneinfo import ZoneInfo


def _customer(**kw) -> Customer:
    cust = Customer(first_name="Ana", phone="+14045550100")
    cust.sms_opted_out = False
    cust.sms_inquiry_consent = None
    cust.sms_promo_consent = None
    for k, v in kw.items():
        setattr(cust, k, v)
    return cust


def test_a_missing_opt_in_switch_stays_on():
    from app.services.sms_new_lead_service import stored_switch_on

    assert stored_switch_on(None) is True
    assert stored_switch_on(True) is True
    assert stored_switch_on(False) is False


def test_english_stop_is_left_to_twilio():
    cust = _customer(sms_promo_consent=True)
    kind, reply = c.apply_inbound_keyword(cust, "STOP", "STOP")
    assert kind == c.KEYWORD_OPT_OUT and reply is None
    assert cust.sms_opted_out is True


def test_spanish_stop_gets_crm_reply():
    cust = _customer()
    kind, reply = c.apply_inbound_keyword(cust, "  Parar. ", None)
    assert kind == c.KEYWORD_OPT_OUT
    assert cust.sms_opted_out is True
    assert "START" in reply


def test_sentence_with_stop_is_not_a_keyword():
    cust = _customer()
    assert c.apply_inbound_keyword(cust, "stop by tomorrow?", None) == (None, None)
    assert cust.sms_opted_out is False


def test_yes_reply_does_not_resubscribe_active_customer():
    cust = _customer(sms_promo_consent=False)
    assert c.apply_inbound_keyword(cust, "Yes", None) == (None, None)
    assert cust.sms_promo_consent is False


def test_start_resubscribes_after_opt_out():
    cust = _customer(sms_opted_out=True)
    kind, reply = c.apply_inbound_keyword(cust, "START", "START")
    assert kind == c.KEYWORD_OPT_IN and reply is None
    assert cust.sms_opted_out is False and cust.sms_promo_consent is True


def test_spanish_start_sends_confirmation():
    cust = _customer(sms_opted_out=True)
    _, reply = c.apply_inbound_keyword(cust, "comenzar", None)
    assert reply == c.promo_confirmation_message()


def test_send_rules():
    opted_out = _customer(sms_opted_out=True, sms_promo_consent=True, sms_inquiry_consent=True)
    assert c.send_block_reason(opted_out, c.CATEGORY_CONVERSATION)
    assert c.send_block_reason(opted_out, c.CATEGORY_COMPLIANCE) is None

    promo_ok = _customer(sms_promo_consent=True, sms_inquiry_consent=True)
    assert c.send_block_reason(promo_ok, c.CATEGORY_PROMOTIONAL, promo_enabled=False)
    assert c.send_block_reason(promo_ok, c.CATEGORY_PROMOTIONAL, promo_enabled=True) is None

    inquiry_only = _customer(sms_inquiry_consent=True, sms_promo_consent=False)
    assert c.send_block_reason(inquiry_only, c.CATEGORY_PROMOTIONAL, promo_enabled=True)
    assert c.send_block_reason(inquiry_only, c.CATEGORY_AUTO_FIRST) is None

    unknown = _customer()
    assert c.send_block_reason(unknown, c.CATEGORY_AUTO_FIRST)
    assert c.send_block_reason(unknown, c.CATEGORY_CONVERSATION) is None


def test_form_consent_columns():
    assert c.consent_from_columns({}) == (True, True, "lead_form")
    cols = {"acepto_mensajes_sms": "true", "acepto_ofertas_promocionales": ""}
    assert c.consent_from_columns(cols) == (True, False, "lead_form_checkbox")


def test_promotional_body_gets_brand_and_stop():
    body = c.prepare_promotional_body("Hola {nombre}, 10% de descuento este fin de semana.")
    assert body.startswith(f"{c.brand()}:") and "STOP" in body
    assert c.personalize(body, "Luis").startswith(f"{c.brand()}: Hola Luis,")
    assert c.personalize(body, None).startswith(f"{c.brand()}: Hola,")


def test_only_brand_links_allowed():
    assert c.disallowed_link_hosts("Vea carvamonos.com/ofertas y https://www.carvamonos.com") == []
    assert c.disallowed_link_hosts("Clic bit.ly/abc") == ["bit.ly"]


def test_segments():
    assert c.segment_count("a" * 160) == 1
    assert c.segment_count("a" * 161) == 2
    assert c.segment_count("á" * 70) == 1
    assert c.segment_count("ó" * 71) == 2


def test_promo_send_window():
    ny = ZoneInfo("America/New_York")
    assert in_send_window(ny, datetime(2026, 11, 27, 14, 0, tzinfo=timezone.utc))
    assert not in_send_window(ny, datetime(2026, 11, 28, 2, 0, tzinfo=timezone.utc))


def test_campaign_cost_estimation():
    sms_cost = estimate_campaign_cost(segments=2, audience=100, is_mms=False)
    assert sms_cost["total_segments"] == 200
    assert sms_cost["estimated_cost_usd"] == round(200 * sms_cost["unit_cost_usd"], 4)

    mms_cost = estimate_campaign_cost(segments=3, audience=100, is_mms=True)
    assert mms_cost["total_segments"] == 100
    assert mms_cost["estimated_cost_usd"] == round(100 * mms_cost["unit_cost_usd"], 4)

    zero_cost = estimate_campaign_cost(segments=2, audience=0, is_mms=False)
    assert zero_cost["total_segments"] == 0
    assert zero_cost["estimated_cost_usd"] == 0.0


def test_preview_includes_encoding_and_unit_cost():
    gsm_prev = preview("Oferta de fin de semana en SUVs.")
    assert gsm_prev["encoding"] == "GSM-7"
    assert gsm_prev["is_mms"] is False
    assert gsm_prev["unit_cost_usd"] > 0

    uni_prev = preview("Oferta especial 🚗")
    assert uni_prev["encoding"] == "Unicode"
    assert uni_prev["is_mms"] is False

    mms_prev = preview("Oferta especial", media_urls=["https://example.com/car.jpg"])
    assert mms_prev["encoding"] == "MMS"
    assert mms_prev["is_mms"] is True
    assert mms_prev["segments"] == 1


def test_opt_out_marks_active_lead_as_lost_and_skips_converted(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from app.services.sms_conversation_service import SMSConversationService
    from app.services.lead_stage_service import LeadStageService
    from app.services import follow_up_schedule_service
    from app.services.activity import ActivityService

    lost_stage = SimpleNamespace(id=uuid4(), name="lost", display_name="Lost", is_terminal=True)
    contacted_stage = SimpleNamespace(id=uuid4(), name="contacted", display_name="Contacted", is_terminal=False)
    converted_stage = SimpleNamespace(id=uuid4(), name="converted", display_name="Converted", is_terminal=True)

    db = AsyncMock()
    svc = SMSConversationService(db)

    get_stage_mock = AsyncMock(return_value=lost_stage)
    cancel_fu_mock = AsyncMock(return_value=2)
    log_status_mock = AsyncMock()

    monkeypatch.setattr(LeadStageService, "get_stage_by_name", get_stage_mock)
    monkeypatch.setattr(follow_up_schedule_service, "cancel_pending_follow_ups_for_lead", cancel_fu_mock)
    monkeypatch.setattr(ActivityService, "log_lead_status_change", log_status_mock)

    active_lead = SimpleNamespace(
        id=uuid4(),
        dealership_id=uuid4(),
        stage_id=contacted_stage.id,
        stage=contacted_stage,
        is_active=True,
        outcome=None,
        closed_at=None,
        last_activity_at=None,
    )
    changed = asyncio.run(svc._mark_lead_lost_on_opt_out(active_lead, "STOP"))
    assert changed is True
    assert active_lead.stage_id == lost_stage.id
    assert active_lead.is_active is False
    assert active_lead.outcome == "lost"
    assert active_lead.closed_at is not None
    cancel_fu_mock.assert_awaited_once_with(db, active_lead.id)
    log_status_mock.assert_awaited_once()

    # Already converted lead must NOT be overwritten to lost
    converted_lead = SimpleNamespace(
        id=uuid4(),
        dealership_id=uuid4(),
        stage_id=converted_stage.id,
        stage=converted_stage,
        is_active=False,
        outcome="converted",
        closed_at=datetime.now(timezone.utc),
        last_activity_at=None,
    )
    changed_converted = asyncio.run(svc._mark_lead_lost_on_opt_out(converted_lead, "STOP"))
    assert changed_converted is False
    assert converted_lead.outcome == "converted"
    assert converted_lead.stage_id == converted_stage.id


def test_pending_reply_excludes_stop_and_opted_out():
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock
    from uuid import uuid4

    from app.models.sms_log import MessageDirection, SMSStatus
    from app.services.sms_conversation_service import SMSConversationService

    now = datetime.now(timezone.utc)
    rows = [
        # Normal inbound -> needs_reply True
        (
            SimpleNamespace(
                id=uuid4(), lead_id=uuid4(), customer_id=uuid4(),
                body="Interested in the Civic", direction=MessageDirection.INBOUND,
                created_at=now, status=SMSStatus.RECEIVED, category=None,
                media_urls=[], meta_data={},
            ),
            "Ana", "Lopez", "+14045550101", False, 1,
        ),
        # Inbound STOP -> needs_reply False
        (
            SimpleNamespace(
                id=uuid4(), lead_id=uuid4(), customer_id=uuid4(),
                body="STOP", direction=MessageDirection.INBOUND,
                created_at=now, status=SMSStatus.RECEIVED, category="keyword_opt_out",
                media_urls=[], meta_data={},
            ),
            "Luis", "Perez", "+14045550102", True, 1,
        ),
        # Legacy STOP without category/flag -> needs_reply False
        (
            SimpleNamespace(
                id=uuid4(), lead_id=uuid4(), customer_id=uuid4(),
                body="stop", direction=MessageDirection.INBOUND,
                created_at=now, status=SMSStatus.RECEIVED, category=None,
                media_urls=[], meta_data={},
            ),
            "Maria", "Diaz", "+14045550103", False, 1,
        ),
        # Outbound -> needs_reply False
        (
            SimpleNamespace(
                id=uuid4(), lead_id=uuid4(), customer_id=uuid4(),
                body="Hello!", direction=MessageDirection.OUTBOUND,
                created_at=now, status=SMSStatus.DELIVERED, category="conversation",
                media_urls=[], meta_data={},
            ),
            "Carlos", "Ruiz", "+14045550104", False, 0,
        ),
    ]

    result_mock = MagicMock()
    result_mock.all.return_value = rows
    db = AsyncMock()
    db.execute = AsyncMock(return_value=result_mock)

    svc = SMSConversationService(db)
    conversations = asyncio.run(svc.get_conversations_list(view="all"))

    assert [conv["needs_reply"] for conv in conversations] == [True, False, False, False]
    assert [conv["opted_out"] for conv in conversations] == [False, True, False, False]

    # Verify SQL filter for pending_reply excludes keyword_opt_out and opted-out customers
    cond_sql = str(svc._pending_reply_condition().compile(compile_kwargs={"literal_binds": True}))
    assert "keyword_opt_out" in cond_sql
    assert "sms_opted_out" in cond_sql
    assert "STOP" in cond_sql
