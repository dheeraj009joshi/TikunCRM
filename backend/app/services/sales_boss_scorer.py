"""Rule + LLM scoring for Sales Boss reviews."""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Dict, List, Optional

from app.services.sales_boss_playbook import DEFAULT_SCORECARD

logger = logging.getLogger(__name__)

VOICEMAIL_MARKERS = (
    "leave a message",
    "after the tone",
    "buzón",
    "buzon",
    "deje su mensaje",
    "voicemail",
    "mailbox",
    "not available",
)
VISIT_MARKERS = (
    "come in",
    "visit",
    "appointment",
    "stop by",
    "pasar",
    "visita",
    "cita",
    "venir",
    "venga",
    "vienes",
    "puedes venir",
)
TIME_MARKERS = (
    "tomorrow",
    "today",
    "saturday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "sunday",
    "am",
    "pm",
    "mañana",
    "manana",
    "hoy",
    "sábado",
    "sabado",
    "lunes",
    "martes",
    "miércoles",
    "miercoles",
    "jueves",
    "viernes",
    "a las",
    "at ",
)
STORE_MARKERS = (
    "morrow",
    "duluth",
    "stonecrest",
    "jonesboro",
    "toyota",
    "honda",
    "ford",
    "satellite",
)
ADDRESS_MARKERS = (
    "6865",
    "3230",
    "jonesboro road",
    "satellite blvd",
    "address",
    "dirección",
    "direccion",
    "maps.app",
)
DOC_MARKERS = (
    "license",
    "licencia",
    "id",
    "tax id",
    "itin",
    "ssn",
    "down payment",
    "pago inicial",
    "enganche",
    "pasaporte",
    "passport",
)
INVENTORY_MARKERS = (
    "catalog",
    "catálogo",
    "catalogo",
    "inventory",
    "inventario",
    "te mando fotos",
    "i'll send pictures",
    "I'll send pictures",
)
CALLBACK_MARKERS = (
    "i'll call",
    "ill call",
    "call you tomorrow",
    "te llamo",
    "llámame",
    "llamame",
    "mañana te llamo",
)
CONFIRM_MARKERS = (
    "confirm",
    "confirmar",
    "see you",
    "nos vemos",
    "te espero",
    "reminder",
)
OBJECTION_PATTERNS = {
    "credit_fear": (
        "crédito",
        "credito",
        "credit",
        "qué requisitos",
        "que requisitos",
        "requisitos piden",
        "no tengo crédito",
        "mal crédito",
    ),
    "down_payment": (
        "down payment",
        "pago inicial",
        "enganche",
        "no tengo para",
        "cuánto de down",
        "cuanto de down",
        "2000",
        "2,000",
    ),
    "work_time": (
        "trabajo",
        "work",
        "horario",
        "no puedo salir",
        "después del trabajo",
        "despues del trabajo",
    ),
    "license_plates": (
        "licencia",
        "license",
        "placas",
        "plates",
        "permiso",
    ),
    "cobuyer": (
        "co-buyer",
        "cobuyer",
        "co comprador",
        "co-comprador",
        "mi esposa",
        "mi esposo",
        "spouse",
    ),
    "distance": (
        "lejos",
        "far",
        "distance",
        "queda lejos",
        "too far",
    ),
    "identity_spam": (
        "quién habla",
        "quien habla",
        "who is this",
        "spam",
        "estafa",
        "scam",
    ),
    "already_bought": (
        "ya compré",
        "ya compre",
        "already bought",
        "already purchased",
        "ya tengo carro",
    ),
    "callback_stall": CALLBACK_MARKERS,
}


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower()).strip()


def _has_any(text: str, markers: tuple[str, ...]) -> bool:
    return any(marker in text for marker in markers)


def detect_language(text: str, lead_language: Optional[str] = None) -> str:
    if lead_language in {"es", "en"}:
        return lead_language
    spanish_hits = sum(1 for word in ("qué", "que", "para", "mañana", "cita", "licencia", "visita") if word in _norm(text))
    return "es" if spanish_hits >= 2 else "en"


def is_voicemail(transcript: str, duration_seconds: int, outcome: Optional[str] = None) -> bool:
    blob = _norm(transcript)
    if (outcome or "").lower() == "voicemail":
        return True
    if duration_seconds and duration_seconds < 45:
        return True
    return _has_any(blob, VOICEMAIL_MARKERS) and duration_seconds < 90


def named_stores(transcript: str) -> List[str]:
    blob = _norm(transcript)
    found = []
    if "morrow" in blob or "6865" in blob:
        found.append("morrow")
    if "duluth" in blob or "3230" in blob or "satellite" in blob:
        found.append("duluth")
    if "stonecrest" in blob:
        found.append("stonecrest")
    if "jonesboro toyota" in blob or ("toyota" in blob and "jonesboro" in blob and "morrow" not in blob and "6865" not in blob):
        found.append("jonesboro")
    return found


def detect_hidden_objections(transcript: str) -> List[str]:
    blob = _norm(transcript)
    hits = []
    for key, markers in OBJECTION_PATTERNS.items():
        if _has_any(blob, markers):
            hits.append(key)
    return hits


def rule_score_call(
    *,
    transcript: str,
    duration_seconds: int,
    outcome: Optional[str],
    has_appointment: bool,
    appointment_confirmed: bool,
    appointment_location: Optional[str],
    lead_language: Optional[str],
    scorecard: Optional[List[dict]] = None,
) -> Dict[str, Any]:
    language = detect_language(transcript, lead_language)
    if is_voicemail(transcript, duration_seconds, outcome):
        return {
            "skipped": True,
            "skip_reason": "voicemail_or_short",
            "language": language,
            "score": 0,
            "misses": [],
            "scorecard_results": [],
            "hidden_objections": [],
            "facts": {"duration_seconds": duration_seconds},
        }

    blob = _norm(transcript)
    stores = named_stores(transcript)
    objections = detect_hidden_objections(transcript)
    checks = {
        "asked_visit": _has_any(blob, VISIT_MARKERS),
        "locked_day_time": _has_any(blob, TIME_MARKERS) and bool(re.search(r"\b\d{1,2}(:\d{2})?\b", blob) or "a las" in blob or " at " in blob),
        "named_one_store": len(stores) == 1 or (len(stores) == 0 and _has_any(blob, ADDRESS_MARKERS)),
        "saved_crm_appointment": has_appointment,
        "qualified_docs": _has_any(blob, DOC_MARKERS),
        "handled_hidden_objection": (not objections) or _has_any(blob, DOC_MARKERS) or _has_any(blob, VISIT_MARKERS),
        "confirmed_visit": appointment_confirmed or _has_any(blob, CONFIRM_MARKERS) or bool(appointment_location),
        "check_in_ready": _has_any(blob, DOC_MARKERS) and (_has_any(blob, ADDRESS_MARKERS) or bool(appointment_location)),
    }
    if len(stores) > 1:
        checks["named_one_store"] = False

    card = scorecard or DEFAULT_SCORECARD
    results = []
    misses = []
    for item in card:
        passed = bool(checks.get(item["id"]))
        row = {
            "id": item["id"],
            "label": item.get("label"),
            "label_es": item.get("label_es"),
            "level": item.get("level"),
            "passed": passed,
        }
        results.append(row)
        if not passed:
            misses.append(
                {
                    "id": item["id"],
                    "level": item.get("level"),
                    "title": item.get("label"),
                    "title_es": item.get("label_es"),
                    "detail": _miss_detail(item["id"], stores, objections, has_appointment),
                }
            )

    if _has_any(blob, INVENTORY_MARKERS) and not has_appointment:
        misses.append(
            {
                "id": "inventory_instead_of_visit",
                "level": "set",
                "title": "Sent inventory instead of locking a visit",
                "title_es": "Mandó inventario en vez de cerrar la visita",
                "detail": "The call moved to pictures or catalog without a saved appointment.",
            }
        )
    if _has_any(blob, CALLBACK_MARKERS) and not has_appointment:
        misses.append(
            {
                "id": "callback_stall",
                "level": "set",
                "title": "Left a callback stall",
                "title_es": "Dejó un 'te llamo' sin cita",
                "detail": "The customer or agent deferred the next step without a day and hour.",
            }
        )

    passed_count = sum(1 for row in results if row["passed"])
    score = round(100.0 * passed_count / max(len(results), 1), 1)
    next_en, next_es = _default_next_line(misses, language)
    return {
        "skipped": False,
        "skip_reason": None,
        "language": language,
        "score": score,
        "misses": misses,
        "scorecard_results": results,
        "hidden_objections": objections,
        "next_line_en": next_en,
        "next_line_es": next_es,
        "summary": _summary(score, misses, objections, language),
        "facts": {
            "duration_seconds": duration_seconds,
            "has_appointment": has_appointment,
            "appointment_confirmed": appointment_confirmed,
            "stores_named": stores,
            "appointment_location": appointment_location,
        },
    }


def _miss_detail(check_id: str, stores: List[str], objections: List[str], has_appointment: bool) -> str:
    details = {
        "asked_visit": "The conversation never asked the customer to come in.",
        "locked_day_time": "No clear day and hour were locked.",
        "named_one_store": "The agent mixed stores or never named one store and address."
        if len(stores) != 1
        else "Store name was unclear.",
        "saved_crm_appointment": "No CRM appointment is saved on this lead.",
        "qualified_docs": "License, ID, or down payment were not qualified.",
        "handled_hidden_objection": "A hidden objection came up and was not handled: " + ", ".join(objections),
        "confirmed_visit": "The visit was not confirmed.",
        "check_in_ready": "Documents and store address were not both locked for check-in.",
    }
    if check_id == "saved_crm_appointment" and has_appointment:
        return "Appointment exists."
    return details.get(check_id, "This step was missed.")


def _default_next_line(misses: List[dict], language: str) -> tuple[str, str]:
    ids = {m.get("id") for m in misses}
    if "saved_crm_appointment" in ids or "locked_day_time" in ids or "asked_visit" in ids:
        return (
            "Tomorrow at 4 or Saturday at 11? I will text the address of one store and save the appointment now.",
            "¿Mañana a las 4 o el sábado a las 11? Te mando la dirección de una sola tienda y guardo la cita ahora.",
        )
    if "named_one_store" in ids:
        return (
            "The visit is at Toyota Morrow, 6865 Jonesboro Road. I am sending the pin now.",
            "La visita es en Toyota Morrow, 6865 Jonesboro Road. Te mando el pin ahora.",
        )
    if "handled_hidden_objection" in ids or "qualified_docs" in ids:
        return (
            "Bring license, ID, and the down payment. Does tomorrow at 11 work?",
            "Trae licencia, ID y el pago inicial. ¿Te queda mejor mañana a las 11?",
        )
    if language == "es":
        return (
            "Confirm the visit, send the one store address, and ask them to bring documents.",
            "Confirma la visita, manda la dirección de una sola tienda y pide que traigan los documentos.",
        )
    return (
        "Confirm the visit, send the one store address, and ask them to bring documents.",
        "Confirma la visita, manda la dirección de una sola tienda y pide que traigan los documentos.",
    )


def _summary(score: float, misses: List[dict], objections: List[str], language: str) -> str:
    miss_titles = [m.get("title") for m in misses[:3] if m.get("title")]
    objection_bit = f" Hidden objections: {', '.join(objections)}." if objections else ""
    if not miss_titles:
        return f"Score {score:.0f}. The call covered the set and check-in standard.{objection_bit}"
    return f"Score {score:.0f}. Missed: {'; '.join(miss_titles)}.{objection_bit}"


def normalize_miss(item: Any) -> Optional[Dict[str, Any]]:
    if isinstance(item, dict):
        title = str(item.get("title") or item.get("detail") or "").strip()
        detail = str(item.get("detail") or "").strip()
        if not title:
            return None
        if detail and detail.lower() == title.lower():
            detail = ""
        elif detail and detail.lower().startswith(title.lower()):
            detail = detail[len(title) :].lstrip(" :-.")
        return {
            "id": str(item.get("id") or "llm"),
            "level": str(item.get("level") or "set"),
            "title": title[:180],
            "title_es": str(item.get("title_es") or "")[:180] or None,
            "detail": detail[:400],
        }
    text = str(item or "").strip()
    if not text:
        return None
    if ": " in text:
        title, detail = text.split(": ", 1)
        if title and detail and title.lower() != detail.lower():
            return {"id": "llm", "level": "set", "title": title[:180], "detail": detail[:400]}
    return {"id": "llm", "level": "set", "title": text[:180], "detail": ""}


def extract_json_object(text: str) -> Optional[dict]:
    if not text:
        return None
    raw = text.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?", "", raw).strip()
        raw = re.sub(r"```$", "", raw).strip()
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except json.JSONDecodeError:
        match = re.search(r"\{[\s\S]*\}", raw)
        if not match:
            return None
        try:
            data = json.loads(match.group(0))
            return data if isinstance(data, dict) else None
        except json.JSONDecodeError:
            return None


async def llm_complete(system_prompt: str, user_prompt: str) -> Optional[str]:
    from app.services.ai_openai_client import (
        assistant_completion_kwargs,
        assistant_ready,
        build_assistant_client,
    )

    if not assistant_ready():
        return None
    try:
        client, model_name = build_assistant_client()
        kwargs = assistant_completion_kwargs(model_name, stream=False)
        kwargs["messages"] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        response = await client.chat.completions.create(**kwargs)
        choice = (response.choices or [None])[0]
        if not choice or not choice.message:
            return None
        return (choice.message.content or "").strip() or None
    except Exception:
        logger.exception("Sales Boss LLM call failed")
        return None


async def enrich_with_llm(
    *,
    playbook_instructions: str,
    examples: List[dict],
    transcript: str,
    rule_result: Dict[str, Any],
    lead_name: str,
    agent_name: str,
) -> Dict[str, Any]:
    system_prompt = (
        playbook_instructions
        + "\n\nApproved examples:\n"
        + json.dumps(examples[:6], ensure_ascii=False)
        + "\n\nReturn only JSON with keys: summary, misses, hidden_objections, next_line_en, next_line_es, score."
        + " summary is 1-2 plain sentences a manager can read."
        + " misses is a list of objects with a short title and a different one-sentence detail."
        + " Do not repeat the same sentence in title and detail."
        + " next_line_es is the exact Spanish line the agent should have said."
        + " next_line_en is the English version of that line."
    )
    user_prompt = (
        f"Lead: {lead_name}\nAgent: {agent_name}\nLanguage: {rule_result.get('language')}\n"
        f"Rule scorecard: {json.dumps(rule_result.get('scorecard_results'), ensure_ascii=False)}\n"
        f"Rule misses: {json.dumps(rule_result.get('misses'), ensure_ascii=False)}\n"
        f"Transcript:\n{transcript[:12000]}"
    )
    content = await llm_complete(system_prompt, user_prompt)
    parsed = extract_json_object(content or "")
    if not parsed:
        return rule_result
    merged = dict(rule_result)
    if parsed.get("summary"):
        merged["summary"] = str(parsed["summary"])[:2000]
    if parsed.get("next_line_en"):
        merged["next_line_en"] = str(parsed["next_line_en"])[:1000]
    if parsed.get("next_line_es"):
        merged["next_line_es"] = str(parsed["next_line_es"])[:1000]
    if isinstance(parsed.get("hidden_objections"), list) and parsed["hidden_objections"]:
        merged["hidden_objections"] = [str(x) for x in parsed["hidden_objections"][:8]]
    if isinstance(parsed.get("misses"), list) and parsed["misses"]:
        llm_misses = [normalize_miss(item) for item in parsed["misses"][:8]]
        llm_misses = [item for item in llm_misses if item]
        if llm_misses:
            merged["misses"] = llm_misses
    if isinstance(parsed.get("score"), (int, float)):
        merged["score"] = float(parsed["score"])
    return merged
