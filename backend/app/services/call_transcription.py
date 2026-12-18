"""Turn a stored call recording into a named transcript.

Twilio records each party on its own channel. The parent leg is the left
channel. On an outbound call that is the salesperson. On an inbound call that
is the customer.
"""
from __future__ import annotations

import asyncio
import io
import logging
import re
import wave
from typing import Optional
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.models.activity import Activity, ActivityType
from app.models.call_log import CallDirection, CallLog
from app.models.customer import Customer
from app.models.user import User

logger = logging.getLogger(__name__)

_SILENCE_RMS = 80


def speaker_name(direction: str, channel: int, agent: str, customer: str, voicemail: bool) -> str:
    """Left channel is the parent call. Voicemail is only the customer."""
    if voicemail:
        return customer
    if (direction or "").lower() == "inbound":
        return customer if channel == 0 else agent
    return agent if channel == 0 else customer


def lines_from_words(words: list[dict], name: str, gap: float = 0.8) -> list[tuple[float, str, str]]:
    groups: list[list[dict]] = []
    current: list[dict] = []
    last_end: Optional[float] = None
    for word in words:
        start = float(word.get("start") or 0)
        if current and last_end is not None and start - last_end > gap:
            groups.append(current)
            current = []
        current.append(word)
        last_end = float(word.get("end") or start)
    if current:
        groups.append(current)
    lines: list[tuple[float, str, str]] = []
    for group in groups:
        text = " ".join(
            str(item.get("punctuated_word") or item.get("word") or "").strip()
            for item in group
        ).strip()
        if text:
            lines.append((float(group[0].get("start") or 0), name, text))
    return lines


def split_sentences(text: str) -> list[str]:
    return [part.strip() for part in re.split(r"(?<=[.!?])\s+", (text or "").strip()) if part.strip()]


def speech_spans(data: bytes, window_ms: int = 200) -> list[tuple[float, float]]:
    """Times when this channel is louder than silence."""
    import audioop

    try:
        with wave.open(io.BytesIO(data), "rb") as source:
            width = source.getsampwidth()
            rate = source.getframerate() or 1
            frames = source.readframes(source.getnframes())
    except wave.Error:
        return []
    window = max(1, int(rate * window_ms / 1000))
    step = window * width
    spans: list[tuple[float, float]] = []
    start: Optional[float] = None
    for offset in range(0, len(frames), step):
        chunk = frames[offset:offset + step]
        if len(chunk) < width:
            break
        second = (offset // width) / rate
        if audioop.rms(chunk, width) >= _SILENCE_RMS:
            if start is None:
                start = second
        elif start is not None:
            spans.append((start, second))
            start = None
    if start is not None:
        spans.append((start, (len(frames) // width) / rate))
    return spans


def turns_for_text(text: str, name: str, spans: list[tuple[float, float]]) -> list[tuple[float, str, str]]:
    """Place each sentence on this speaker's own speech, so the two sides can be merged."""
    sentences = split_sentences(text)
    if not sentences:
        return []
    if not spans:
        return [(float(index), name, sentence) for index, sentence in enumerate(sentences)]
    total_chars = sum(len(sentence) for sentence in sentences) or 1
    speech_seconds = sum(max(0.0, end - start) for start, end in spans) or 0.001
    cursor = 0.0
    turns: list[tuple[float, str, str]] = []
    for sentence in sentences:
        turns.append((_speech_offset_to_time(cursor, spans), name, sentence))
        cursor += len(sentence) / total_chars * speech_seconds
    return turns


def _speech_offset_to_time(offset: float, spans: list[tuple[float, float]]) -> float:
    remaining = offset
    for start, end in spans:
        length = max(0.0, end - start)
        if remaining <= length:
            return start + remaining
        remaining -= length
    return spans[-1][0]


def format_transcript(turns: list[tuple[float, str, str]]) -> str:
    ordered = sorted(
        ((start, name, text.strip()) for start, name, text in turns if text and text.strip()),
        key=lambda item: item[0],
    )
    lines: list[str] = []
    for _, name, text in ordered:
        prefix = f"{name}: "
        if lines and lines[-1].startswith(prefix):
            lines[-1] = f"{lines[-1]} {text}"
        else:
            lines.append(f"{prefix}{text}")
    return "\n".join(lines)


def split_stereo(data: bytes) -> Optional[tuple[bytes, bytes]]:
    """Return left and right mono WAVs. None when the file is already mono."""
    try:
        with wave.open(io.BytesIO(data), "rb") as source:
            channels = source.getnchannels()
            if channels < 2:
                return None
            width = source.getsampwidth()
            rate = source.getframerate()
            frames = source.readframes(source.getnframes())
    except wave.Error:
        return None
    import audioop

    left = audioop.tomono(frames, width, 1, 0)
    right = audioop.tomono(frames, width, 0, 1)
    if audioop.rms(left, width) < _SILENCE_RMS:
        left = b""
    if audioop.rms(right, width) < _SILENCE_RMS:
        right = b""

    def pack(mono: bytes) -> bytes:
        if not mono:
            return b""
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as target:
            target.setnchannels(1)
            target.setsampwidth(width)
            target.setframerate(rate)
            target.writeframes(mono)
        return buffer.getvalue()

    return pack(left), pack(right)


def _display_name(first: Optional[str], fallback: str) -> str:
    name = (first or "").strip()
    return name or fallback


async def _load_audio(db: AsyncSession, call: CallLog) -> bytes:
    url = (call.recording_url or "").strip()
    if not url:
        return b""
    auth = None
    if "api.twilio.com" in url:
        from app.services.dealership_twilio_config_service import get_effective_twilio_config

        effective = await get_effective_twilio_config(db, call.dealership_id)
        auth = (effective.account_sid, effective.auth_token)
    async with httpx.AsyncClient(timeout=60.0) as client:
        response = await client.get(url, auth=auth, follow_redirects=True)
        response.raise_for_status()
        return response.content


def _segment_value(segment, name: str, default=""):
    if isinstance(segment, dict):
        return segment.get(name, default)
    return getattr(segment, name, default)


def _azure_transcription_client():
    from openai import AsyncAzureOpenAI, AsyncOpenAI

    endpoint = (
        settings.azure_openai_transcription_endpoint or settings.azure_openai_endpoint or ""
    ).strip().rstrip("/")
    api_key = (settings.azure_openai_transcription_api_key or settings.azure_openai_api_key or "").strip()
    if endpoint.endswith("/openai/v1") or ".services.ai.azure.com" in endpoint:
        if not endpoint.endswith("/openai/v1"):
            endpoint = f"{endpoint}/openai/v1"
        return AsyncOpenAI(api_key=api_key, base_url=endpoint, timeout=120.0)
    api_version = (
        settings.azure_openai_transcription_api_version or settings.azure_openai_api_version or "2025-03-01-preview"
    ).strip()
    return AsyncAzureOpenAI(
        api_key=api_key,
        azure_endpoint=endpoint,
        api_version=api_version,
        timeout=120.0,
    )


async def _transcribe_channel(wav: bytes) -> str:
    deployment = (settings.azure_openai_transcription_deployment or "").strip()
    api_key = (settings.azure_openai_transcription_api_key or settings.azure_openai_api_key or "").strip()
    if not deployment or not wav or not api_key:
        return ""
    client = _azure_transcription_client()
    delay = 2.0
    for attempt in range(6):
        try:
            result = await client.audio.transcriptions.create(
                model=deployment,
                file=("channel.wav", wav, "audio/wav"),
                response_format="json",
            )
            return str(_segment_value(result, "text", "") or "").strip()
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            message = str(exc).lower()
            limited = status == 429 or "rate limit" in message or "ratelimit" in message
            if not limited or attempt == 5:
                raise
            logger.warning("Transcription rate limited, retrying in %.0fs", delay)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)
    return ""


async def _channel_turns(wav: bytes, name: str) -> list[tuple[float, str, str]]:
    if not wav:
        return []
    text = await _transcribe_channel(wav)
    return turns_for_text(text, name, speech_spans(wav))


async def transcribe_stored_call(db: AsyncSession, call_id: UUID) -> None:
    """Read the saved recording and store a named transcript on the call."""
    call = await db.get(CallLog, call_id)
    if call is None or not call.recording_url or call.transcript:
        return
    if not (
        (settings.azure_openai_transcription_api_key or settings.azure_openai_api_key or "").strip()
        and (settings.azure_openai_transcription_endpoint or settings.azure_openai_endpoint or "").strip()
        and (settings.azure_openai_transcription_deployment or "").strip()
    ):
        call.transcript_status = "skipped"
        await db.commit()
        logger.info("Call transcript skipped for %s: Azure gpt-transcribe deployment is not configured", call_id)
        return
    call.transcript_status = "pending"
    await db.commit()
    try:
        audio = await _load_audio(db, call)
        if not audio:
            call.transcript_status = "failed"
            await db.commit()
            return
        agent_user = None
        if call.answered_by or call.user_id:
            agent_user = await db.get(User, call.answered_by or call.user_id)
        customer = await db.get(Customer, call.customer_id) if call.customer_id else None
        agent = _display_name(agent_user.first_name if agent_user else None, "Agent")
        customer_name = _display_name(customer.first_name if customer else None, "Customer")
        voicemail = (call.outcome or "") == "voicemail"
        direction = call.direction.value if isinstance(call.direction, CallDirection) else str(call.direction)
        stereo = split_stereo(audio)
        turns: list[tuple[float, str, str]] = []
        if stereo is None or voicemail or not any(stereo):
            source = audio if stereo is None else (stereo[0] or stereo[1] or audio)
            label = customer_name if voicemail or direction == "inbound" else agent
            turns.extend(await _channel_turns(source, label))
        else:
            for index, channel in enumerate(stereo):
                name = speaker_name(direction, index, agent, customer_name, False)
                turns.extend(await _channel_turns(channel, name))
        text = format_transcript(turns)
        call.transcript = text or None
        call.transcript_status = "completed" if text else "failed"
        await _copy_transcript_to_activity(db, call)
        await db.commit()
    except Exception:
        logger.exception("Call transcript failed for %s", call_id)
        call.transcript_status = "failed"
        await db.commit()


async def _copy_transcript_to_activity(db: AsyncSession, call: CallLog) -> None:
    if not call.transcript:
        return
    activity = (
        await db.execute(
            select(Activity)
            .where(
                Activity.type == ActivityType.CALL_LOGGED,
                Activity.meta_data["call_log_id"].astext == str(call.id),
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if activity is None:
        return
    meta = dict(activity.meta_data or {})
    meta["transcript"] = call.transcript
    activity.meta_data = meta
    flag_modified(activity, "meta_data")
