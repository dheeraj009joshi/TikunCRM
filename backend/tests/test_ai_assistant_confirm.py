from types import SimpleNamespace

from app.services.ai_assistant_service import (
    _is_allow_message,
    _is_cancel_message,
    _looks_like_write_request,
    _pending_confirm_from_history,
)
from app.services.ai_openai_client import assistant_completion_kwargs, assistant_is_reasoning_model


def test_write_request_detection():
    assert _looks_like_write_request("Add a note to Fatima")
    assert _looks_like_write_request("Assign those leads to Kerelis")
    assert not _looks_like_write_request("How many leads converted?")


def test_allow_and_cancel_phrases():
    assert _is_allow_message("Allow")
    assert _is_allow_message("yes")
    assert _is_cancel_message("Cancel")
    assert not _is_allow_message("allow those leads to stay in Follow Up")


def test_pending_confirm_comes_from_last_assistant_block():
    messages = [
        SimpleNamespace(role="user", content="Assign Hector to Kerelis", ui_blocks=[]),
        SimpleNamespace(
            role="assistant",
            content="Review this change.",
            ui_blocks=[
                {
                    "type": "confirm_actions",
                    "actions": [
                        {
                            "tool": "assign_leads",
                            "summary": "Assign Hector to Kerelis",
                            "args": {"lead_ids": ["abc"]},
                        }
                    ],
                }
            ],
        ),
        SimpleNamespace(role="user", content="Allow", ui_blocks=[]),
    ]
    pending = _pending_confirm_from_history(messages)
    assert pending[0]["tool"] == "assign_leads"
    assert pending[0]["args"]["lead_ids"] == ["abc"]


def test_grok_uses_reasoning_effort_instead_of_temperature():
    assert assistant_is_reasoning_model("grok-4.7")
    kwargs = assistant_completion_kwargs("grok-4.7", stream=True, tools=[{"type": "function"}])
    assert kwargs["stream"] is True
    assert kwargs["tool_choice"] == "auto"
    assert "temperature" not in kwargs
    assert kwargs["reasoning_effort"] in {"low", "medium", "high", "xhigh"}
