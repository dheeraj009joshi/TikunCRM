"""Parse everyday Copilot questions into CRM intent, including common typos."""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional


_COUNT_RE = re.compile(
    r"\b("
    r"how many|how much|number of|numbr of|nunber of|nubmer of|"
    r"count of|tell me the number|tell me the numbr|"
    r"percent|percentage|conversion rate|average|avg"
    r")\b",
    re.I,
)

_NOTE_RE = re.compile(
    r"\b("
    r"notes?|said|mention(?:ed)?|wrote|written|timeline|"
    r"bought|brought|purchased|elsewhere"
    r")\b",
    re.I,
)

_BOUGHT_ELSEWHERE_RE = re.compile(
    r"\b("
    r"(?:bought|brought|purchased|buy|went)\s+(?:it\s+)?(?:somewhere|elsewhere)|"
    r"(?:bought|brought|purchased)\s+(?:from|at)\s+(?:another|a different)|"
    r"somewhere else|another dealer|other dealer|competitor"
    r")\b",
    re.I,
)

_INTERESTED_RE = re.compile(r"\b(interested|intrested|intrestd)\b", re.I)
_LICENSE_RE = re.compile(r"\b(licen[cs]e|dl|driver'?s?\s+licen[cs]e)\b", re.I)
_STIP_LICENSE_RE = re.compile(r"\b(dl stip|driver.?license stip|stip)\b", re.I)
_DOWN_RE = re.compile(
    r"(?:down\s*payments?|downpayment|down)\s*(?:of\s+|is\s+)?"
    r"(?:more than|over|above|greater than|>|at least|>=)?\s*\$?\s*(\d{3,6})",
    re.I,
)
_DOWN_MORE_RE = re.compile(
    r"\$?\s*(\d{3,6})\s*(?:\+|or more)?\s*(?:down|downpayment|down payment)",
    re.I,
)


def looks_like_count_question(text: str) -> bool:
    return bool(_COUNT_RE.search(text or ""))


def looks_like_note_question(text: str) -> bool:
    return bool(_NOTE_RE.search(text or "") or _BOUGHT_ELSEWHERE_RE.search(text or ""))


def parse_question(text: str) -> Dict[str, Any]:
    raw = (text or "").strip()
    lower = raw.lower()
    bought_elsewhere = bool(_BOUGHT_ELSEWHERE_RE.search(raw))
    interested = bool(_INTERESTED_RE.search(raw))
    wants_count = looks_like_count_question(raw)
    wants_notes = looks_like_note_question(raw) or bought_elsewhere

    down_min = None
    down_match = _DOWN_RE.search(raw) or _DOWN_MORE_RE.search(raw)
    if down_match:
        down_min = float(down_match.group(1))

    has_license = None
    has_dl_stip = None
    if _LICENSE_RE.search(raw):
        if _STIP_LICENSE_RE.search(raw) or re.search(r"\bdl\b", lower):
            has_dl_stip = True
        else:
            has_license = True

    note_topic = None
    phrases: List[str] = []
    if bought_elsewhere:
        note_topic = "bought_elsewhere"
        phrases = [
            "bought somewhere else",
            "bought elsewhere",
            "purchased elsewhere",
            "purchased somewhere else",
            "brought somewhere else",
            "somewhere else",
            "another dealer",
            "other dealer",
        ]

    intent = "chat"
    if wants_count and (wants_notes or bought_elsewhere):
        intent = "count_from_notes"
    elif wants_count:
        intent = "count_leads"
    elif wants_notes:
        intent = "search_notes"
    elif any(word in lower for word in ("show", "find", "list", "who")):
        intent = "list_leads"

    return {
        "raw": raw,
        "intent": intent,
        "wants_count": wants_count,
        "wants_notes": wants_notes,
        "were_interested": interested,
        "note_topic": note_topic,
        "note_phrases": phrases,
        "down_min": down_min,
        "has_license": has_license,
        "has_dl_stip": has_dl_stip,
        "search_query": _search_query(raw, phrases),
    }


def _search_query(raw: str, phrases: List[str]) -> str:
    if phrases:
        return phrases[0]
    cleaned = re.sub(
        r"\b(ok|now|check|the|leads?|notes?|and|tell|me|number|numbr|of|who|were|was|with|have|has|which)\b",
        " ",
        raw,
        flags=re.I,
    )
    cleaned = " ".join(cleaned.split())
    return cleaned or raw


def format_intent_for_prompt(intent: Dict[str, Any]) -> str:
    bits = [
        f"intent={intent.get('intent')}",
        f"count_question={bool(intent.get('wants_count'))}",
    ]
    if intent.get("were_interested"):
        bits.append("were_interested=true (use interested_at / interested history, not only current Interested stage)")
    if intent.get("note_topic"):
        bits.append(f"note_topic={intent['note_topic']}")
    if intent.get("down_min") is not None:
        bits.append(f"down_min={intent['down_min']}")
    if intent.get("has_license") is True:
        bits.append("has_license=true (customer driver license on file, not a DL stip)")
    if intent.get("has_dl_stip") is True:
        bits.append("has_dl_stip=true")
    if intent.get("search_query"):
        bits.append(f"note_search_query={intent['search_query']}")
    return "Parsed question: " + "; ".join(bits)


def metrics_from_tool(name: str, result: Dict[str, Any]) -> Dict[str, Any]:
    metrics: Dict[str, Any] = {"tool": name}
    if result.get("error"):
        metrics["error"] = result["error"]
        return metrics
    if name == "crm_stats":
        metrics.update(
            {
                "count": result.get("count"),
                "percentage": result.get("percentage"),
                "numerator": result.get("numerator"),
                "denominator": result.get("denominator"),
                "answer": result.get("answer"),
                "groups": result.get("groups"),
            }
        )
    elif name == "search_leads":
        metrics.update(
            {
                "unique_lead_count": result.get("total"),
                "returned": result.get("returned"),
            }
        )
    elif name in {"search_crm_content", "analyze_lead_notes"}:
        metrics.update(
            {
                "unique_lead_count": result.get("unique_lead_count"),
                "activity_hit_count": result.get("total_count", result.get("total")),
                "page_lead_count": len(result.get("grouped_leads") or result.get("leads") or []),
                "page_hit_count": result.get("total"),
                "truncated": bool(result.get("has_more")),
            }
        )
    elif name == "search_appointments":
        metrics["appointment_count"] = result.get("total")
        metrics["by_status"] = result.get("by_status")
    elif name == "search_follow_ups":
        metrics["follow_up_count"] = result.get("total")
    elif name == "campaign_performance":
        metrics["campaign_count"] = len(result.get("campaigns") or [])
    return {k: v for k, v in metrics.items() if v is not None}
