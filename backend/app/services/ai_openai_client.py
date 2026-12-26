"""Azure OpenAI / Foundry client for Tikun AI.

Uses the same endpoint rules as the lead worker:
- Foundry /openai/v1 or *.services.ai.azure.com -> AsyncOpenAI with base_url
- older Azure OpenAI resources -> AsyncAzureOpenAI

Chat Completions is the working tool-calling path in this repo.
Falls back to OPENAI_API_KEY only when Azure is not configured.
"""
from __future__ import annotations

from typing import Any, Tuple

from app.core.config import settings


def azure_assistant_ready() -> bool:
    return bool(
        settings.azure_openai_endpoint
        and settings.azure_openai_api_key
        and settings.azure_openai_deployment
    )


def assistant_ready() -> bool:
    return bool(settings.ai_assistant_enabled and (azure_assistant_ready() or settings.openai_api_key))


def assistant_model_name() -> str:
    if azure_assistant_ready():
        return settings.azure_openai_deployment
    return settings.ai_assistant_model or "gpt-4o"


def assistant_provider() -> str:
    if azure_assistant_ready():
        return "azure"
    if settings.openai_api_key:
        return "openai"
    return "none"


def build_assistant_client() -> Tuple[Any, str]:
    """Return (async client, model/deployment name)."""
    if azure_assistant_ready():
        from openai import AsyncAzureOpenAI, AsyncOpenAI

        endpoint = (settings.azure_openai_endpoint or "").strip().rstrip("/")
        if endpoint.endswith("/openai/v1") or ".services.ai.azure.com" in endpoint:
            if not endpoint.endswith("/openai/v1"):
                endpoint = f"{endpoint}/openai/v1"
            client = AsyncOpenAI(
                api_key=settings.azure_openai_api_key,
                base_url=endpoint,
                timeout=60.0,
            )
        else:
            client = AsyncAzureOpenAI(
                api_key=settings.azure_openai_api_key,
                azure_endpoint=endpoint,
                api_version=settings.azure_openai_api_version,
                timeout=60.0,
            )
        return client, settings.azure_openai_deployment

    if settings.openai_api_key:
        from openai import AsyncOpenAI

        return (
            AsyncOpenAI(api_key=settings.openai_api_key, timeout=60.0),
            settings.ai_assistant_model or "gpt-4o",
        )

    raise RuntimeError(
        "Tikun AI is not configured. Set AZURE_OPENAI_ENDPOINT, "
        "AZURE_OPENAI_API_KEY, and AZURE_OPENAI_DEPLOYMENT."
    )
