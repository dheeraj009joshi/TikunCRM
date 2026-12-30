"""Azure OpenAI / Foundry client for Tikun AI.

Uses the same endpoint rules as the lead worker:
- Foundry /openai/v1 or *.services.ai.azure.com -> AsyncOpenAI with base_url
- older Azure OpenAI resources -> AsyncAzureOpenAI

The copilot uses AZURE_OPENAI_ASSISTANT_DEPLOYMENT and AI_ASSISTANT_MODEL.
Keep those two values the same. The lead worker stays on AZURE_OPENAI_DEPLOYMENT.

Chat Completions is the working tool-calling path in this repo.
Falls back to OPENAI_API_KEY only when Azure is not configured.
"""
from __future__ import annotations

from typing import Any, Dict, Tuple

from app.core.config import settings


def assistant_deployment_name() -> str:
    """Copilot model. One name everywhere: assistant deployment, then assistant model."""
    dedicated = (settings.azure_openai_assistant_deployment or "").strip()
    if dedicated:
        return dedicated
    fallback = (settings.ai_assistant_model or "").strip()
    if fallback:
        return fallback
    return (settings.azure_openai_deployment or "").strip()


def azure_assistant_ready() -> bool:
    return bool(
        settings.azure_openai_endpoint
        and settings.azure_openai_api_key
        and assistant_deployment_name()
    )


def assistant_ready() -> bool:
    return bool(settings.ai_assistant_enabled and (azure_assistant_ready() or settings.openai_api_key))


def assistant_model_name() -> str:
    return assistant_deployment_name() or "grok-4.7"


def assistant_provider() -> str:
    if azure_assistant_ready():
        return "azure"
    if settings.openai_api_key:
        return "openai"
    return "none"


def assistant_is_reasoning_model(model_name: str | None = None) -> bool:
    name = (model_name or assistant_model_name()).lower()
    return any(token in name for token in ("grok", "o1", "o3", "gpt-5", "reason"))


def assistant_completion_kwargs(
    model_name: str,
    *,
    stream: bool = False,
    tools: list | None = None,
) -> Dict[str, Any]:
    kwargs: Dict[str, Any] = {"model": model_name, "stream": stream}
    if tools is not None:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = "auto"
    if assistant_is_reasoning_model(model_name):
        effort = (settings.ai_assistant_reasoning_effort or "").strip().lower()
        if effort in {"low", "medium", "high", "xhigh"}:
            kwargs["reasoning_effort"] = effort
    else:
        kwargs["temperature"] = 0.1
    return kwargs


def build_assistant_client() -> Tuple[Any, str]:
    """Return (async client, model/deployment name)."""
    timeout = float(settings.ai_assistant_timeout_seconds or 180)
    if azure_assistant_ready():
        from openai import AsyncAzureOpenAI, AsyncOpenAI

        endpoint = (settings.azure_openai_endpoint or "").strip().rstrip("/")
        model_name = assistant_deployment_name()
        if endpoint.endswith("/openai/v1") or ".services.ai.azure.com" in endpoint:
            if not endpoint.endswith("/openai/v1"):
                endpoint = f"{endpoint}/openai/v1"
            client = AsyncOpenAI(
                api_key=settings.azure_openai_api_key,
                base_url=endpoint,
                timeout=timeout,
            )
        else:
            client = AsyncAzureOpenAI(
                api_key=settings.azure_openai_api_key,
                azure_endpoint=endpoint,
                api_version=settings.azure_openai_api_version,
                timeout=timeout,
            )
        return client, model_name

    if settings.openai_api_key:
        from openai import AsyncOpenAI

        return (
            AsyncOpenAI(api_key=settings.openai_api_key, timeout=timeout),
            assistant_model_name(),
        )

    raise RuntimeError(
        "Tikun AI is not configured. Set AZURE_OPENAI_ENDPOINT, "
        "AZURE_OPENAI_API_KEY, and AZURE_OPENAI_ASSISTANT_DEPLOYMENT "
        "or AZURE_OPENAI_DEPLOYMENT."
    )
