import io
import wave

from app.services.call_transcription import (
    format_transcript,
    lines_from_words,
    speaker_name,
    split_stereo,
    turns_for_text,
)


def test_outbound_left_channel_is_the_salesperson():
    assert speaker_name("outbound", 0, "Karelese", "Ana", False) == "Karelese"
    assert speaker_name("outbound", 1, "Karelese", "Ana", False) == "Ana"
    assert speaker_name("inbound", 0, "Karelese", "Ana", False) == "Ana"
    assert speaker_name("inbound", 1, "Karelese", "Ana", True) == "Ana"


def test_words_become_named_lines_in_time_order():
    agent = lines_from_words(
        [{"start": 0.2, "end": 0.6, "punctuated_word": "Hola"}, {"start": 2.0, "end": 2.4, "punctuated_word": "Si"}],
        "Karelese",
        gap=0.8,
    )
    customer = lines_from_words([{"start": 1.0, "end": 1.3, "punctuated_word": "Si,"}], "Ana")
    assert format_transcript(agent + customer) == "Karelese: Hola\nAna: Si,\nKarelese: Si"


def test_sentences_follow_when_each_person_spoke():
    agent = turns_for_text("Hola. Si.", "Karelese", [(0.0, 0.4), (2.0, 2.5)])
    customer = turns_for_text("Si,", "Ana", [(1.0, 1.4)])
    assert format_transcript(agent + customer) == "Karelese: Hola.\nAna: Si,\nKarelese: Si."


def test_a_stereo_file_splits_into_two_channels():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as target:
        target.setnchannels(2)
        target.setsampwidth(2)
        target.setframerate(8000)
        left = (8000).to_bytes(2, "little", signed=True)
        right = (0).to_bytes(2, "little", signed=True)
        target.writeframes((left + right) * 800)
    channels = split_stereo(buffer.getvalue())
    assert channels is not None
    assert channels[0]
    assert channels[1] == b""
