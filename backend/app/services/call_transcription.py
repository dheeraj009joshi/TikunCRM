"""Turn a stored call recording into a named transcript.

Twilio records each party on its own channel. The parent leg is the left
channel. On an outbound call that is the salesperson. On an inbound call that
is the customer.
"""
from __future__ import annotations

import io
import logging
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


async def _deepgram_channel(wav: bytes) -> list[dict]:
    key = (settings.deepgram_api_key or "").strip()
    if not key or not wav:
        return []
    headers = {"Authorization": f"Token {key}", "Content-Type": "audio/wav"}
    async with httpx.AsyncClient(timeout=120.0) as client:
        response = await client.post(
            "https://api.deepgram.com/v1/listen",
            params={"model": "nova-2", "language": "multi", "smart_format": "true", "punctuate": "true"},
            headers=headers,
            content=wav,
        )
        if response.status_code == 400:
            response = await client.post(
                "https://api.deepgram.com/v1/listen",
                params={"model": "nova-2", "smart_format": "true", "punctuate": "true"},
                headers=headers,
                content=wav,
            )
        response.raise_for_status()
        payload = response.json()
    channels = ((payload.get("results") or {}).get("channels") or [])
    alternative = ((channels[0].get("alternatives") if channels else None) or [{}])[0]
    return list(alternative.get("words") or [])


async def _whisper_channel(wav: bytes) -> list[dict]:
    key = (settings.openai_api_key or "").strip()
    if not key or not wav:
        return []
    from openai import AsyncOpenAI

    client = AsyncOpenAI(api_key=key, timeout=120.0)
    result = await client.audio.transcriptions.create(
        model="whisper-1",
        file=("channel.wav", wav, "audio/wav"),
        response_format="verbose_json",
        timestamp_granularities=["segment"],
    )
    segments = getattr(result, "segments", None) or []
    words: list[dict] = []
    for segment in segments:
        start = float(getattr(segment, "start", 0) or 0)
        end = float(getattr(segment, "end", start) or start)
        text = str(getattr(segment, "text", "") or "").strip()
        if text:
            words.append({"start": start, "end": end, "punctuated_word": text})
    if not words:
        text = str(getattr(result, "text", "") or "").strip()
        if text:
            words.append({"start": 0, "end": 0, "punctuated_word": text})
    return words


async def _channel_words(wav: bytes) -> list[dict]:
    if not wav:
        return []
    if (settings.deepgram_api_key or "").strip():
        return await _deepgram_channel(wav)
    return await _whisper_channel(wav)


async def transcribe_stored_call(db: AsyncSession, call_id: UUID) -> None:
    """Read the saved recording and store a named transcript on the call."""
    call = await db.get(CallLog, call_id)
    if call is None or not call.recording_url or call.transcript:
        return
    if not (settings.deepgram_api_key or settings.openai_api_key):
        call.transcript_status = "skipped"
        await db.commit()
        logger.info("Call transcript skipped for %s: no speech key is configured", call_id)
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
            words = await _channel_words(source)
            label = customer_name if voicemail or direction == "inbound" else agent
            turns.extend(lines_from_words(words, label))
        else:
            for index, channel in enumerate(stereo):
                words = await _channel_words(channel)
                name = speaker_name(direction, index, agent, customer_name, False)
                turns.extend(lines_from_words(words, name))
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
