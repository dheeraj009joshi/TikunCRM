"""Pull partner inventory and pick the cars and store a chat can mention.

The chat never browses a dealer site for the whole lot. A job saves every
vehicle. A reply looks those rows up. One listing is rechecked only when the
customer asks about that exact car.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher
from html.parser import HTMLParser
from typing import Any, Optional
from urllib.parse import urljoin, urlparse
from uuid import UUID

import httpx
from sqlalchemy import String, and_, case, cast, func, or_, select
from sqlalchemy.orm import defer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import utc_now
from app.models.partner_inventory import PartnerInventorySource, PartnerInventoryUrl
from app.models.partner_store import PartnerStore
from app.models.partner_vehicle import (
    VEHICLE_AVAILABLE,
    VEHICLE_SOLD,
    PartnerInventorySync,
    PartnerVehicle,
)

logger = logging.getLogger(__name__)

MAX_PAGES = 20
MAX_VEHICLES = 2500
_FETCH_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; CarvamonosInventory/1.0)",
    "Accept": "text/html,application/json,application/xml,text/csv;q=0.9,*/*;q=0.8",
}

_MAKES = {
    "toyota": "Toyota",
    "ford": "Ford",
    "honda": "Honda",
    "chevrolet": "Chevrolet",
    "chevy": "Chevrolet",
    "nissan": "Nissan",
    "hyundai": "Hyundai",
    "kia": "Kia",
    "jeep": "Jeep",
    "ram": "Ram",
    "gmc": "GMC",
    "bmw": "BMW",
    "mercedes": "Mercedes-Benz",
    "mercedes-benz": "Mercedes-Benz",
    "audi": "Audi",
    "volkswagen": "Volkswagen",
    "vw": "Volkswagen",
    "subaru": "Subaru",
    "mazda": "Mazda",
    "lexus": "Lexus",
    "acura": "Acura",
    "dodge": "Dodge",
    "chrysler": "Chrysler",
    "buick": "Buick",
    "cadillac": "Cadillac",
    "lincoln": "Lincoln",
    "volvo": "Volvo",
    "tesla": "Tesla",
    "mitsubishi": "Mitsubishi",
    "infiniti": "Infiniti",
}
_MODELS = (
    "tundra", "tacoma", "camry", "corolla", "rav4", "highlander", "4runner", "prius",
    "f-150", "f150", "f-250", "f250", "escape", "explorer", "bronco", "mustang", "edge",
    "silverado", "equinox", "tahoe", "suburban", "traverse", "colorado", "malibu", "camaro",
    "sierra", "canyon", "yukon", "terrain", "acadia",
    "civic", "accord", "cr-v", "crv", "pilot", "odyssey", "ridgeline",
    "altima", "sentra", "rogue", "pathfinder", "frontier", "titan", "murano",
    "elantra", "sonata", "tucson", "santa fe", "palisade",
    "sportage", "sorento", "telluride", "forte", "soul",
    "wrangler", "gladiator", "cherokee", "grand cherokee", "compass",
    "1500", "2500", "model 3", "model y", "outback", "forester", "crosstrek", "impreza",
    "cx-5", "cx-50", "cx-9", "mazda3", "rx",
)
_BODY_WORDS = {
    "pickup": "truck",
    "pick-up": "truck",
    "truck": "truck",
    "suv": "suv",
    "crossover": "suv",
    "sedan": "sedan",
    "minivan": "van",
    "van": "van",
    "coupe": "coupe",
    "wagon": "wagon",
    "hatchback": "hatchback",
}
_TRUCK_HINTS = (
    "pickup", "pick-up", "truck", "crew cab", "extended cab", "regular cab", "double cab",
    "quad cab", "supercrew", "supercab", "f-150", "f150", "silverado", "sierra", "tundra",
    "tacoma", "ram 1500", "colorado", "ranger", "frontier", "ridgeline", "gladiator",
)
_SUV_HINTS = ("suv", "sport utility", "crossover", "utility")
_STORE_WORDS = (
    "store", "stores", "location", "address", "where are you", "nearest", "closest",
    "which store", "tienda", "sucursal", "donde", "dónde", "ubicacion", "ubicación",
)
_INVENTORY_WORDS = (
    "inventory", "what do you have", "what cars", "which car", "picture", "pictures",
    "photo", "photos", "pic", "truck", "suv", "sedan", "van", "vehicle", "vehicul",
    "carro", "camioneta", "foto",
)
_SOLD_PAGE = (
    "no longer available",
    "has been sold",
    "this vehicle is sold",
    "vehicle has sold",
    "sold vehicle",
    "inventory item not found",
    "vehicle not found",
    "page not found",
)
_SKIP_DETAIL = {
    "vin", "stock", "stocknumber", "stock_number", "year", "modelyear", "make", "manufacturer",
    "model", "modelname", "trim", "series", "bodystyle", "body", "bodytype", "condition",
    "type", "price", "internetprice", "saleprice", "askingprice", "mileage", "miles",
    "odometer", "exteriorcolor", "interiorcolor", "images", "photos", "photourls", "link", "url",
}


def empty_lot() -> dict[str, Any]:
    return {
        "ask_zip": False,
        "nearest_store": None,
        "other_stores": [],
        "matches": [],
        "sold": [],
        "checked": None,
        "nearest_store_id": None,
        "note": "No saved inventory was loaded. Do not name a car or a store.",
    }


def clean_zip(value: Any) -> Optional[str]:
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) >= 5:
        return digits[:5]
    return None


def extract_zip(text: str) -> Optional[str]:
    match = re.search(r"\b(\d{5})(?:-\d{4})?\b", text or "")
    return match.group(1) if match else None


def within_budget(rows: list[dict[str, Any]], cap: Optional[int]) -> list[dict[str, Any]]:
    """Cars at or under the amount they named. A missing price stays in the list."""
    if not cap:
        return rows
    kept: list[dict[str, Any]] = []
    for row in rows:
        price = row.get("price")
        if isinstance(price, (int, float, Decimal)) and float(price) > cap:
            continue
        kept.append(row)
    return kept


def budget_ceiling(value: Optional[str]) -> Optional[int]:
    raw = (value or "").lower().replace(",", "")
    if not raw.strip():
        return None
    thousands = [int(item) * 1000 for item in re.findall(r"(\d+)\s*k\b", raw)]
    plain = [int(item) for item in re.findall(r"\b(\d{4,7})\b", raw)]
    nums = thousands + plain
    if not nums:
        return None
    return max(nums)


def classify_body(*parts: Any) -> Optional[str]:
    text = " ".join(str(part or "") for part in parts).lower()
    if any(hint in text for hint in _TRUCK_HINTS):
        return "truck"
    if any(hint in text for hint in _SUV_HINTS):
        return "suv"
    for word, body in _BODY_WORDS.items():
        if re.search(rf"\b{re.escape(word)}\b", text):
            return body
    return None


_HOLD_LINE = re.compile(
    r"^(hi|hello|hey|hola|yo|sup|nope|nah|no|no thanks|no thank you|"
    r"who are you|who is this|who am i talking to|what is this|ok|okay|thanks|thank you)"
    r"[!.?\s]*$",
    re.IGNORECASE,
)


def _spoken_text(transcript: str) -> str:
    """Customer lines only. A saved form interest is not something they just said."""
    spoken: list[str] = []
    for line in (transcript or "").splitlines():
        stripped = line.strip()
        lower = stripped.lower()
        if lower.startswith("customer:"):
            spoken.append(stripped.split(":", 1)[1].strip())
        elif lower.startswith("dealership:"):
            continue
        elif stripped:
            spoken.append(stripped)
    return "\n".join(spoken)


def _recent_from_lines(lines: list[str], pick) -> Any:
    """The latest customer line that contains the fact. An older line does not override it."""
    for line in reversed(lines):
        found = pick(line.lower())
        if found:
            return found
    return None


def customer_intent(brand: Optional[str], interested_in: Optional[str], transcript: str) -> dict[str, Any]:
    """What the customer just asked. The form's saved car is not a request."""
    del brand, interested_in
    spoken = _spoken_text(transcript)
    latest = spoken.splitlines()[-1].strip() if spoken.strip() else ""
    holding = bool(_HOLD_LINE.match(latest))
    lines = [line.strip() for line in spoken.splitlines() if line.strip() and not _HOLD_LINE.match(line.strip())]
    text = "\n".join(lines).lower()

    def make_in(line: str) -> Optional[str]:
        for token, label in _MAKES.items():
            if re.search(rf"\b{re.escape(token)}\b", line):
                return label
        return None

    found_make = _recent_from_lines(lines, make_in)
    model = _recent_from_lines(lines, _closest_model)
    body = _recent_from_lines(lines, classify_body)
    asks_store = bool(text) and any(word in text for word in _STORE_WORDS)
    asks_inventory = bool(text) and (
        bool(model or body or found_make) or any(word in text for word in _INVENTORY_WORDS)
    )
    return {
        "make": found_make,
        "model": model,
        "body": body,
        "asks_store": asks_store,
        "asks_inventory": asks_inventory,
        "holding": holding,
    }


def latest_customer_line(transcript: str) -> str:
    spoken = _spoken_text(transcript)
    if not spoken.strip():
        return ""
    return spoken.splitlines()[-1].strip()


def customer_turn(transcript: str) -> dict[str, bool]:
    """What this last text is asking for, so a greeting is not treated as a car request."""
    latest = latest_customer_line(transcript).lower()
    return {
        "hello": bool(re.match(r"^(hi|hello|hey|hola|yo|sup)[!.?\s]*$", latest)),
        "identity": bool(re.search(r"who are you|who is this|who am i|what is this|^\?+$", latest)),
        "why_brand": "why" in latest and any(re.search(rf"\b{re.escape(token)}\b", latest) for token in _MAKES),
        "pictures": bool(re.search(
            r"\b(pic|pics|picture|pictures|photo|photos|image|images|foto|fotos|resend)\b",
            latest,
        )) or (
            ("receiv" in latest or "didn't get" in latest or "didnt get" in latest)
            and any(word in latest for word in ("not ", "don't", "dont", "didn't", "didnt", "no "))
        ),
        "cheaper": any(phrase in latest for phrase in (
            "too high", "more high", "more heigh", "higher", "heigher", "heign",
            "expensive", "cheaper", "want low", "price is high", "price is heigh",
            "price is heign", "is high", "is heigh", "is heign",
        )),
        "location": bool(re.search(r"\b(where|located|location|address|directions|map)\b", latest)),
    }


_ECONOMY_MODELS = ("Corolla", "Civic", "Prius", "Sentra", "Elantra")


def shopper_request(transcript: str) -> dict[str, Any]:
    """Budget, new or used, and whether they asked for a few cars or photos."""
    latest = latest_customer_line(transcript).lower()
    spoken = _spoken_text(transcript).lower()
    condition = None
    for source in (latest, spoken):
        if re.search(r"\b(cpo|certified)\b", source):
            condition = "cpo"
            break
        if re.search(r"\b(used|pre-owned|preowned|usado)\b", source):
            condition = "used"
            break
        if re.search(r"\b(brand new|nuevo|new)\b", source):
            condition = "new"
            break
    wants_options = bool(re.search(
        r"\b(options|option|choices|a few|few cars|some cars|what do you have|show me|list)\b",
        latest,
    ))
    pictures = customer_turn(transcript)["pictures"] or wants_options
    return {
        "condition": condition,
        "budget": budget_ceiling(latest) or budget_ceiling(spoken),
        "wants_options": wants_options,
        "pictures": pictures,
    }


def wants_economy(transcript: str) -> bool:
    """A need like reliable or gas saver, not a named car."""
    text = _spoken_text(transcript).lower()
    return any(phrase in text for phrase in ("gas saver", "on gas", "saves gas", "fuel", "mpg", "reliable"))


def stated_place(transcript: str) -> Optional[str]:
    """A city they just gave, such as Austell. A sentence is not a city."""
    latest = latest_customer_line(transcript).strip()
    if not latest or extract_zip(latest) or customer_turn(transcript)["location"]:
        return None
    if not re.fullmatch(r"[A-Za-z][A-Za-z .'-]{3,40}", latest):
        return None
    if any(word in latest.lower().split() for word in ("yes", "yeah", "reliable", "hello", "thanks", "thank")):
        return None
    return latest.title()


def _thread_turns(transcript: str) -> list[tuple[str, str]]:
    turns: list[tuple[str, str]] = []
    for line in (transcript or "").splitlines():
        stripped = line.strip()
        lower = stripped.lower()
        if lower.startswith("customer:"):
            text = stripped.split(":", 1)[1].strip()
            who = "customer"
        elif lower.startswith("dealership:"):
            text = stripped.split(":", 1)[1].strip()
            who = "us"
        else:
            continue
        if text:
            turns.append((who, text))
    return turns


def conversation_brief(transcript: str) -> dict[str, Any]:
    """What their latest text is answering, and what the thread already settled."""
    turns = _thread_turns(transcript)
    last = ""
    answering = ""
    last_index = -1
    for index in range(len(turns) - 1, -1, -1):
        if turns[index][0] == "customer":
            last = turns[index][1]
            last_index = index
            break
    for index in range(last_index - 1, -1, -1):
        if turns[index][0] == "us":
            answering = turns[index][1]
            break
    already = []
    for index, (who, text) in enumerate(turns):
        if who != "customer" or index == last_index:
            continue
        short = " ".join(text.split())[:160]
        if short and short not in already:
            already.append(short)
    cars = discussed_models(transcript)
    how = f"Their latest message is: {last or '(nothing yet)'}."
    if answering:
        how += f" It answers our last question: {answering[:240]}"
        how += " Acknowledge that answer in the first line. Do not ask that question again."
    if already:
        how += " They already told us: " + "; ".join(already[-6:]) + "."
        how += " Do not ask for any of that again."
    if cars:
        how += " Cars already mentioned in the thread: " + ", ".join(cars) + "."
    how += " Decide the next text from the whole thread."
    return {
        "last_message": last,
        "answering": answering[:300] or None,
        "already_said": already[-6:],
        "cars_in_play": cars,
        "how_to_answer": how,
    }


def discussed_models(transcript: str) -> list[str]:
    """Models on the latest line that named one. An older pitch does not come back."""
    for line in reversed((transcript or "").splitlines()):
        found: list[str] = []
        low = line.lower()
        for name in sorted(_MODELS, key=len, reverse=True):
            label = _pretty_model(name)
            if re.search(rf"\b{re.escape(name)}s?\b", low) and label not in found:
                found.append(label)
        if found:
            return found[:3]
    return []


def _store_mentioned(transcript: str, stores: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    low = (transcript or "").lower()
    found = None
    last_at = -1
    for store in stores:
        name = (store.get("name") or "").lower()
        if len(name) < 4:
            continue
        at = low.rfind(name)
        if at >= 0 and at >= last_at:
            last_at = at
            found = store
    return found


def reply_matches_lot(reply: Optional[str], lot: dict[str, Any]) -> bool:
    """A car named in the text has to be one of the cars we looked up."""
    if not reply:
        return False
    low = reply.lower()
    allowed = " ".join(
        f"{car.get('make') or ''} {car.get('model') or ''} {car.get('store') or ''}"
        for car in (lot.get("matches") or []) + (lot.get("sold") or [])
    ).lower()
    store = lot.get("nearest_store") or {}
    allowed = f"{allowed} {store.get('name') or ''}".lower()
    for name in _MODELS:
        if re.search(rf"\b{re.escape(name)}\b", low) and name not in allowed:
            return False
    return True


def direct_customer_reply(transcript: str, lot: dict[str, Any], language: Optional[str] = None) -> Optional[str]:
    """Answers that have to come from the record, not from the model."""
    spanish = (language or "").lower().startswith("es")
    if customer_turn(transcript)["location"]:
        store = lot.get("nearest_store") or {}
        if not store.get("name"):
            return "¿De cuál tienda quieres la dirección?" if spanish else "Which store do you mean? I'll send the address."
        city = ", ".join(part for part in (store.get("city"), store.get("state"), store.get("postal_code")) if part)
        if store.get("address") and city:
            text = f"{store['name']} is at {store['address']}, {city}."
        else:
            text = f"{store['name']} is at {store.get('address') or city}."
        if store.get("map"):
            text += f" Map: {store['map']}"
        return text
    if lot.get("ask_area"):
        if spanish:
            return "Buscas algo confiable que gaste poca gasolina. ¿En qué zona estás? Reviso lo que sí tenemos más cerca."
        return "You want something reliable that saves gas. Which area are you in? I'll check the closest cars we actually have."
    return None


def photos_to_send(transcript: str, reply: Optional[str], lot: dict[str, Any], chosen: list[str]) -> list[str]:
    """Pictures to attach. The model often says it sent them and leaves the list empty."""
    cars = [car for car in (lot.get("matches") or []) if isinstance(car.get("photo"), str) and str(car["photo"]).startswith("https://")]
    allowed = {car["photo"] for car in cars}
    picked = [url for url in chosen if url in allowed]
    if picked:
        return picked[:3]
    asked = customer_turn(transcript)["pictures"]
    claims = bool(re.search(r"\b(photo|photos|picture|pictures|image|images)\b", (reply or "").lower()))
    if not asked and not claims:
        return []
    low = (reply or "").lower()
    named = [
        car["photo"] for car in cars
        if (car.get("model") and str(car["model"]).lower() in low)
        or (car.get("year") and str(car["year"]) in low)
    ]
    return (named or [car["photo"] for car in cars])[:3]


def cars_near_reply(lot: dict[str, Any], language: Optional[str] = None) -> Optional[str]:
    """One or two real cars, at the store that has them, with the drive time when we know it."""
    del language
    matches = lot.get("matches") or []
    if not matches:
        return None
    limit = 4 if lot.get("wants_options") else 2
    bits: list[str] = []
    for car in matches[:limit]:
        name = " ".join(str(car.get(key)) for key in ("condition", "year", "make", "model", "trim") if car.get(key))
        price = car.get("price")
        money = f" for ${float(price):,.0f}" if isinstance(price, (int, float)) else ""
        bits.append(f"a {name}{money} at {car.get('store')}".strip())
    sentence = "We have " + " and ".join(bits) + "."
    place = (lot.get("place") or {}).get("name")
    nearest = lot.get("nearest_store") or {}
    same_store = {car.get("store") for car in matches[:limit]} == {nearest.get("name")}
    if place and nearest.get("minutes") and same_store:
        sentence = f"From {place}, {nearest['name']} is about {nearest['minutes']} minutes. {sentence}"
    elif place:
        sentence = f"Near {place}. {sentence}"
    return sentence


def quoted_prices(transcript: str) -> list[int]:
    amounts: list[int] = []
    for line in (transcript or "").splitlines():
        if not line.lower().startswith("dealership:"):
            continue
        amounts.extend(int(item.replace(",", "")) for item in re.findall(r"\$([0-9][0-9,]*)", line))
    return amounts


def prefer_lower_prices(matches: list[dict[str, Any]], transcript: str) -> tuple[list[dict[str, Any]], bool]:
    """When they say the price is high, keep only cars below the last quote."""
    priced = [row for row in matches if isinstance(row.get("price"), (int, float, Decimal))]
    priced.sort(key=lambda row: float(row["price"]))
    if not customer_turn(transcript)["cheaper"]:
        return priced or matches, False
    quotes = quoted_prices(transcript)
    if not quotes:
        return priced[:2], False
    ceiling = min(quotes)
    lower = [row for row in priced if float(row["price"]) < ceiling - 1]
    if lower:
        return lower[:2], False
    return priced[:1], True


def _closest_model(text: str) -> Optional[str]:
    tokens = re.findall(r"[a-z0-9][a-z0-9\-]{1,}", text.lower())
    joined = " ".join(tokens)
    for name in sorted(_MODELS, key=len, reverse=True):
        if name in joined:
            return _pretty_model(name)
    for token in tokens:
        if token in _MAKES or token in _BODY_WORDS or len(token) < 4:
            continue
        best = None
        best_score = 0.0
        for name in _MODELS:
            score = SequenceMatcher(None, token, name.replace("-", "")).ratio()
            if score > best_score:
                best, best_score = name, score
        if best and best_score >= 0.8:
            return _pretty_model(best)
    return None


def _model_from_interest(interested_in: str, make: Optional[str]) -> Optional[str]:
    words = [word for word in re.findall(r"[A-Za-z0-9][A-Za-z0-9\-]{1,}", interested_in) if word.lower() not in _MAKES]
    if make:
        words = [word for word in words if word.lower() != make.lower()]
    if not words:
        return None
    return " ".join(words[:3])[:80]


def _pretty_model(name: str) -> str:
    special = {"f150": "F-150", "f-150": "F-150", "f250": "F-250", "f-250": "F-250", "crv": "CR-V", "cr-v": "CR-V", "rav4": "RAV4"}
    return special.get(name, name.upper() if name.isupper() else name.title())


def store_rank(customer_zip: Optional[str], store_zip: Optional[str]) -> tuple[int, int]:
    """Closer ZIP areas sort first. Same ZIP, then the same first three digits."""
    left = clean_zip(customer_zip)
    right = clean_zip(store_zip)
    if not left or not right:
        return (3, 0)
    if left == right:
        return (0, 0)
    gap = abs(int(left) - int(right))
    if left[:3] == right[:3]:
        return (1, gap)
    return (2, gap)


def rank_stores(customer_zip: Optional[str], stores: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(stores, key=lambda store: (*store_rank(customer_zip, store.get("postal_code")), store.get("name") or ""))


def keys_to_mark_sold(existing_keys: set[str], seen_keys: set[str], pull_ok: bool) -> set[str]:
    """A failed pull must not mark the lot sold."""
    if not pull_ok:
        return set()
    return existing_keys - seen_keys


def choose_vehicles(
    rows: list[dict[str, Any]],
    *,
    make: Optional[str],
    model: Optional[str],
    body: Optional[str],
    store_order: list[str],
    budget: Optional[int],
) -> dict[str, list[dict[str, Any]]]:
    """Exact car first. If it is gone, or we never had it, offer the same kind of vehicle."""
    order = {store_id: index for index, store_id in enumerate(store_order)}

    def ranked(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        def key(row: dict[str, Any]) -> tuple:
            over = 1 if row.get("over_budget") else 0
            price = row.get("price") if isinstance(row.get("price"), (int, float, Decimal)) else 10**12
            return (over, order.get(str(row.get("store_id")), 99), float(price))
        return sorted(items, key=key)

    prepared = [_flag_budget(row, budget) for row in rows]
    available = [row for row in prepared if row.get("status") != VEHICLE_SOLD]
    sold = [row for row in prepared if row.get("status") == VEHICLE_SOLD]

    def same_car(row: dict[str, Any]) -> bool:
        if make and (row.get("make") or "").lower() != make.lower():
            return False
        if model and model.lower() not in f"{row.get('model') or ''} {row.get('trim') or ''}".lower():
            return False
        return bool(make or model)

    exact_available = [row for row in available if same_car(row)] if (make or model) else []
    exact_sold = [row for row in sold if same_car(row)] if (make or model) else []
    if exact_available:
        return {"matches": ranked(exact_available)[:8], "sold": []}

    alternatives: list[dict[str, Any]] = []
    if body:
        alternatives = [row for row in available if row.get("body_style") == body]
    if not alternatives and make:
        alternatives = [row for row in available if (row.get("make") or "").lower() == make.lower()]
    if not alternatives and not (make or model or body):
        alternatives = available
    return {"matches": ranked(alternatives)[:8], "sold": ranked(exact_sold)[:1]}


def _flag_budget(row: dict[str, Any], budget: Optional[int]) -> dict[str, Any]:
    priced = dict(row)
    price = priced.get("price")
    try:
        amount = float(price) if price is not None else None
    except (TypeError, ValueError):
        amount = None
    priced["over_budget"] = bool(budget and amount and amount > budget * 1.15)
    return priced


def lot_fallback_reply(lot: dict[str, Any], language: Optional[str]) -> Optional[str]:
    spanish = (language or "").lower().startswith("es")
    if lot.get("ask_zip"):
        return "¿Cuál es tu código postal? Así te digo la tienda más cercana." if spanish else "What's your ZIP code? I'll point you to the closest store."
    sold = lot.get("sold") or []
    matches = lot.get("matches") or []
    if sold and matches:
        gone = sold[0]
        other = matches[0]
        if spanish:
            return _clip(f"Ese {gone.get('year') or ''} {gone.get('make') or ''} {gone.get('model') or ''} se acaba de vender. Tenemos un {other.get('year') or ''} {other.get('make') or ''} {other.get('model') or ''} en {other.get('store')}.")
        return _clip(f"That {gone.get('year') or ''} {gone.get('make') or ''} {gone.get('model') or ''} just sold. We have a {other.get('year') or ''} {other.get('make') or ''} {other.get('model') or ''} at {other.get('store')}.")
    if matches:
        car = matches[0]
        price = car.get("price")
        money = f" for ${float(price):,.0f}" if price not in (None, "") else ""
        if spanish:
            return _clip(f"Tenemos un {car.get('year') or ''} {car.get('make') or ''} {car.get('model') or ''} en {car.get('store')}. ¿Quieres verlo?")
        return _clip(f"We have a {car.get('year') or ''} {car.get('make') or ''} {car.get('model') or ''}{money} at {car.get('store')}. Want to come see it?")
    store = lot.get("nearest_store") or {}
    if store.get("name"):
        others = ", ".join(item.get("name") for item in (lot.get("other_stores") or [])[:2] if item.get("name"))
        if spanish:
            text = f"Somos Carvamonos. Te podemos recibir en {store['name']} en {store.get('city') or 'tu zona'}."
        else:
            text = f"This is Carvamonos. We can meet you at {store['name']} in {store.get('city') or 'your area'}."
        if others:
            text += f" We also work with {others}." if not spanish else f" También trabajamos con {others}."
        return _clip(text)
    return None


def _clip(text: str) -> str:
    text = " ".join(text.split())
    return text[:280]


def parse_feed(body: str, content_type: str = "") -> tuple[list[dict[str, Any]], bool]:
    """Return vehicles and whether the document was a real feed.

    HTML with no cars is not a real empty lot. A JSON list, even empty, is.
    """
    text = (body or "").strip()
    kind = (content_type or "").lower()
    if not text:
        return [], False
    if "json" in kind or text[0] in "{[":
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = None
        if data is not None:
            return _vehicles_from_json(data), True
    if "csv" in kind or _looks_like_csv(text):
        return _vehicles_from_csv(text), True
    looks_html = "html" in kind or "<html" in text[:800].lower() or "<script" in text[:4000].lower()
    if looks_html:
        rows = _vehicles_from_html(text)
        return rows, bool(rows)
    if "xml" in kind or text.startswith("<"):
        rows = _vehicles_from_xml(text)
        if rows or _xml_inventory_root(text):
            return rows, True
    return [], False


def next_page_from_html(html: str, current_url: str) -> Optional[str]:
    match = re.search(r'<a[^>]+rel=["\']next["\'][^>]*href=["\']([^"\']+)', html or "", re.I)
    if not match:
        match = re.search(r'<link[^>]+rel=["\']next["\'][^>]*href=["\']([^"\']+)', html or "", re.I)
    if not match:
        return None
    nxt = urljoin(current_url, match.group(1))
    if urlparse(nxt).netloc != urlparse(current_url).netloc:
        return None
    return nxt


def listing_says_sold(status_code: int, body: str, vin: Optional[str]) -> Optional[bool]:
    """True when the page still has the car, False when it is gone, None when unsure."""
    if status_code in {404, 410}:
        return False
    if status_code >= 400:
        return None
    text = (body or "").lower()
    if any(phrase in text for phrase in _SOLD_PAGE):
        return False
    if vin and vin.lower() in text:
        return True
    return None


def _vehicles_from_json(data: Any) -> list[dict[str, Any]]:
    rows = _json_vehicle_lists(data)
    vehicles: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        parsed = normalize_vehicle(row)
        if parsed:
            vehicles.append(parsed)
        if len(vehicles) >= MAX_VEHICLES:
            break
    return vehicles


def _json_vehicle_lists(data: Any) -> list[Any]:
    if isinstance(data, list):
        return data
    if not isinstance(data, dict):
        return []
    for key in ("inventory", "vehicles", "results", "listings", "items", "records", "data"):
        value = data.get(key)
        if isinstance(value, list):
            return value
        if isinstance(value, dict):
            nested = _json_vehicle_lists(value)
            if nested:
                return nested
    if data.get("@type") in {"Vehicle", "Car", "Product"} or data.get("vin"):
        return [data]
    graph = data.get("@graph")
    if isinstance(graph, list):
        return [item for item in graph if isinstance(item, dict)]
    return []


def _looks_like_csv(text: str) -> bool:
    first = text.splitlines()[0].lower() if text else ""
    return "," in first and any(word in first for word in ("vin", "stock", "make", "model"))


def _vehicles_from_csv(text: str) -> list[dict[str, Any]]:
    import csv
    from io import StringIO

    reader = csv.DictReader(StringIO(text))
    vehicles = []
    for row in reader:
        parsed = normalize_vehicle(dict(row))
        if parsed:
            vehicles.append(parsed)
        if len(vehicles) >= MAX_VEHICLES:
            break
    return vehicles


def _xml_inventory_root(text: str) -> bool:
    head = text[:300].lower()
    return any(word in head for word in ("inventory", "vehicle", "listing"))


def _vehicles_from_xml(text: str) -> list[dict[str, Any]]:
    try:
        import xml.etree.ElementTree as ET

        root = ET.fromstring(text)
    except Exception:
        return []
    vehicles = []
    for node in root.iter():
        tag = node.tag.split("}")[-1].lower()
        if tag not in {"vehicle", "listing", "car", "item"}:
            continue
        raw = {child.tag.split("}")[-1]: (child.text or "").strip() for child in list(node)}
        parsed = normalize_vehicle(raw)
        if parsed:
            vehicles.append(parsed)
        if len(vehicles) >= MAX_VEHICLES:
            break
    return vehicles


class _JsonLdCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.blocks: list[str] = []
        self._capture = False
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        if tag.lower() != "script":
            return
        kind = ""
        for key, value in attrs:
            if key.lower() == "type":
                kind = (value or "").lower()
        self._capture = "ld+json" in kind
        self._buf = []

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "script" and self._capture:
            self.blocks.append("".join(self._buf))
        self._capture = False

    def handle_data(self, data: str) -> None:
        if self._capture:
            self._buf.append(data)


def _vehicles_from_html(html: str) -> list[dict[str, Any]]:
    parser = _JsonLdCollector()
    try:
        parser.feed(html)
    except Exception:
        parser.blocks = []
    vehicles: list[dict[str, Any]] = []
    seen: set[str] = set()
    for block in parser.blocks:
        try:
            data = json.loads(block)
        except json.JSONDecodeError:
            continue
        for parsed in _vehicles_from_json(data):
            key = parsed["vehicle_key"]
            if key in seen:
                continue
            seen.add(key)
            vehicles.append(parsed)
    if vehicles:
        return vehicles[:MAX_VEHICLES]
    for blob in _script_json_blobs(html):
        for parsed in _vehicles_from_json(blob):
            key = parsed["vehicle_key"]
            if key in seen:
                continue
            seen.add(key)
            vehicles.append(parsed)
            if len(vehicles) >= MAX_VEHICLES:
                return vehicles
    return vehicles


def _script_json_blobs(html: str) -> list[Any]:
    blobs: list[Any] = []
    for match in re.finditer(r"<script[^>]*>(.*?)</script>", html, re.I | re.S):
        script = match.group(1)
        if '"vin"' not in script.lower() and '"stocknumber"' not in script.lower():
            continue
        start = script.find("{")
        while start != -1 and len(blobs) < 5:
            try:
                data, end = json.JSONDecoder().raw_decode(script[start:])
            except json.JSONDecodeError:
                start = script.find("{", start + 1)
                continue
            if _json_vehicle_lists(data):
                blobs.append(data)
            start = script.find("{", start + max(end, 1))
    return blobs


def normalize_vehicle(
    raw: dict[str, Any],
    default_condition: Optional[str] = None,
    site_url: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    if isinstance(raw.get("document"), dict):
        raw = raw["document"]
    dealer = raw.get("dealer") if isinstance(raw.get("dealer"), dict) else {}
    flags = raw.get("flags") if isinstance(raw.get("flags"), dict) else {}
    folded = {_fold_key(key): value for key, value in raw.items() if not str(key).startswith("@")}
    vin = _clean_vin(_pick(folded, "vin", "vinnumber", "vehicleidentificationnumber", "id"))
    stock = _clean_text(_pick(folded, "stocknumber", "stock", "stockno", "stocknum"), 40)
    year = _clean_year(_pick(folded, "year", "yr", "modelyear", "vehiclemodeldate"))
    make = _clean_text(_pick(folded, "make", "manufacturer", "brand"), 80)
    model = _clean_text(_pick(folded, "model", "modelname"), 80)
    if not vin and not stock and not (year and make and model):
        return None
    trim = _clean_text(_pick(folded, "trim", "style"), 120)
    body = classify_body(_pick(folded, "bodystyle", "body", "compoundbody", "bodytype", "vehicletype"), model, trim)
    condition = _clean_condition(_pick(folded, "condition", "inventorytype", "newused", "type")) or default_condition
    internet_price = _clean_price(_pick(folded, "internetprice"))
    msrp = _clean_price(_pick(folded, "msrp"))
    final_price = _clean_price(_pick(folded, "finalpriceint", "finalprice"))
    simple_price = _clean_price(_pick(folded, "saleprice", "askingprice", "sellingprice", "price"))
    price = final_price or simple_price or internet_price or msrp
    if price is None:
        offers = folded.get("offers")
        offer = offers[0] if isinstance(offers, list) and offers else offers
        if isinstance(offer, dict):
            price = _clean_price(offer.get("price"))
    mileage = _clean_int(_pick(folded, "mileage", "miles", "odometer"), 2_000_000)
    listing = _listing_url(
        _pick(folded, "vdpurl", "link", "vehicleurl", "detailurl", "listingurl", "url"),
        site_url or dealer.get("url"),
    )
    photos = _photo_urls(folded)
    details = {}
    for key, value in list(raw.items())[:40]:
        folded_key = _fold_key(key)
        if folded_key in _SKIP_DETAIL or folded_key.startswith("@"):
            continue
        if isinstance(value, (str, int, float, bool)) or value is None:
            details[str(key)[:40]] = value if not isinstance(value, str) else value[:200]
    carfax = raw.get("carfax") if isinstance(raw.get("carfax"), dict) else {}
    vehicle = {
        "vin": vin,
        "stock_number": stock,
        "year": year,
        "make": make,
        "model": model,
        "trim": trim,
        "series": _clean_text(_pick(folded, "altstyle", "series"), 120),
        "model_code": _clean_text(_pick(folded, "modelcode"), 40),
        "title": _clean_text(_pick(folded, "vehicletitle", "title", "name"), 255),
        "body_style": body,
        "doors": _clean_text(_pick(folded, "doors"), 10),
        "cab": _clean_text(_pick(folded, "cab"), 40),
        "bed": _clean_text(_pick(folded, "bed"), 40),
        "bed_length": _clean_text(_pick(folded, "bedlength"), 40),
        "condition": condition,
        "certified": bool(raw.get("certified") or flags.get("certified")),
        "lot_status": _lot_status(raw.get("status"), flags),
        "days_on_lot": _clean_int(raw.get("age"), 10000),
        "price": price,
        "internet_price": internet_price,
        "msrp": msrp,
        "dealer_discount": _clean_money(_pick(folded, "dealerdiscount")),
        "total_savings": _clean_money(_pick(folded, "totalsavings"), allow_negative=True),
        "dealer_fee_total": _clean_money(_pick(folded, "displaydealerfeetotal")),
        "dealer_subtotal": _clean_money(_pick(folded, "dealersubtotal", "displaydealersubtotal")),
        "finance_payment": _clean_price(_pick(folded, "financepayment", "monthlypayment", "payment")),
        "lease_payment": _clean_price(_pick(folded, "leasepayment")),
        "dealer_fees": _fee_rows(raw.get("dealerFees")),
        "mileage": mileage,
        "mpg_city": _clean_int(_pick(folded, "mpgcity"), 200),
        "mpg_highway": _clean_int(_pick(folded, "mpghway", "mpghighway"), 200),
        "passengers": _clean_int(_pick(folded, "passengercapacity", "passengers"), 15),
        "exterior_color": _clean_text(_pick(folded, "exteriorcolor", "extcolor", "color"), 60),
        "interior_color": _clean_text(_pick(folded, "interiorcolor", "intcolor"), 60),
        "generic_color": _clean_text(_pick(folded, "genericcolor"), 40),
        "generic_interior_color": _clean_text(_pick(folded, "genericinteriorcolor"), 40),
        "exterior_hex": _hex_color(_pick(folded, "exteriorhex")),
        "interior_hex": _hex_color(_pick(folded, "interiorhex")),
        "drivetrain": _clean_text(_pick(folded, "drivetrain", "drive", "drivetype"), 40),
        "engine": _clean_text(_pick(folded, "engine", "enginedescription"), 80),
        "transmission": _clean_text(_pick(folded, "transmission", "transmissiontype", "trans"), 40),
        "fuel": _clean_text(_pick(folded, "fuel", "fueltype"), 40),
        "features": _string_list(raw.get("features")),
        "packages": _string_list(raw.get("packages")),
        "options": _string_list(raw.get("options")),
        "incentives": _string_list(raw.get("incentives")),
        "listing_url": listing,
        "video_url": _http_url(_pick(folded, "videourl", "video")),
        "carfax_url": _http_url(carfax.get("url")),
        "photo_urls": photos,
        "details": details,
        "source_document": _source_document(raw),
    }
    vehicle["vehicle_key"] = _vehicle_key(vehicle)
    return vehicle


def _vehicle_key(vehicle: dict[str, Any]) -> str:
    if vehicle.get("vin"):
        return f"vin:{vehicle['vin']}"
    if vehicle.get("stock_number"):
        return f"stock:{vehicle['stock_number'].upper()}"
    if vehicle.get("listing_url"):
        return f"url:{vehicle['listing_url'][:280]}"
    return "car:" + "|".join(
        str(vehicle.get(field) or "") for field in ("year", "make", "model", "trim", "price")
    )[:300]


def _fold_key(key: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(key).lower())


def _pick(folded: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in folded and folded[key] not in (None, ""):
            return folded[key]
    return None


def _clean_vin(value: Any) -> Optional[str]:
    vin = re.sub(r"[^A-Za-z0-9]", "", str(value or "")).upper()
    if len(vin) == 17 and vin not in {"VIN", "NOTPROVIDED"}:
        return vin
    return None


def _clean_text(value: Any, limit: int) -> Optional[str]:
    if isinstance(value, dict):
        value = value.get("name") or value.get("value") or ""
    text = " ".join(str(value or "").split())
    if not text or text.lower() in {"null", "none", "n/a"}:
        return None
    return text[:limit]


def _clean_year(value: Any) -> Optional[int]:
    match = re.search(r"(19|20)\d{2}", str(value or ""))
    if not match:
        return None
    year = int(match.group(0))
    if 1980 <= year <= 2035:
        return year
    return None


def _clean_int(value: Any, limit: int) -> Optional[int]:
    digits = re.sub(r"[^\d]", "", str(value or ""))
    if not digits:
        return None
    number = int(digits)
    if number < 0 or number > limit:
        return None
    return number


def _clean_price(value: Any) -> Optional[Decimal]:
    return _clean_money(value)


def _clean_money(value: Any, *, allow_negative: bool = False) -> Optional[Decimal]:
    raw = str(value or "").strip().replace(",", "").replace("$", "").replace("+", "")
    if not raw:
        return None
    try:
        amount = Decimal(raw)
    except (InvalidOperation, ValueError):
        match = re.search(r"-?\d+(?:\.\d+)?", raw)
        if not match:
            return None
        amount = Decimal(match.group(0))
    if amount == 0 or (amount < 0 and not allow_negative) or abs(amount) > Decimal("500000"):
        return None
    return amount.quantize(Decimal("0.01"))


def _lot_status(status: Any, flags: dict[str, Any]) -> Optional[str]:
    if flags.get("inTransit"):
        return "In Transit"
    if flags.get("isReserved"):
        return "Reserved"
    return _clean_text(status, 40)


def _hex_color(value: Any) -> Optional[str]:
    text = str(value or "").strip()
    if re.fullmatch(r"#?[0-9A-Fa-f]{6}", text):
        return text if text.startswith("#") else f"#{text}"
    return None


def _string_list(value: Any, limit: int = 40) -> list[str]:
    if not isinstance(value, list):
        return []
    cleaned = []
    for item in value:
        text = _clean_text(item if not isinstance(item, dict) else item.get("name"), 80)
        if text and text not in cleaned:
            cleaned.append(text)
        if len(cleaned) >= limit:
            break
    return cleaned


def _fee_rows(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    rows = []
    for item in value[:20]:
        if not isinstance(item, dict):
            continue
        name = _clean_text(item.get("name"), 80)
        amount = _clean_money(item.get("amount") if item.get("amount") not in (None, "") else item.get("displayAmount"))
        if name and amount is not None:
            rows.append({"name": name, "amount": float(amount)})
    return rows


def _listing_url(value: Any, site: Any) -> Optional[str]:
    direct = _http_url(value)
    if direct:
        return direct
    path = str(value or "").strip()
    base = _site_base(site)
    if path.startswith("/") and base:
        return urljoin(base, path)[:2000]
    return None


def _site_base(value: Any) -> Optional[str]:
    text = str(value or "").strip()
    if not text or " " in text:
        return None
    if text.startswith("//"):
        text = "https:" + text
    if not text.startswith("http"):
        text = "https://" + text
    return text


def _source_document(raw: dict[str, Any]) -> dict[str, Any]:
    document = {}
    for key, value in raw.items():
        if key in {"pricing_html", "highlight", "highlights"}:
            continue
        if key == "dealer" and isinstance(value, dict):
            document[key] = {name: item for name, item in value.items() if name != "googleShareUrl"}
            continue
        document[key] = value
    return document


def _clean_condition(value: Any) -> Optional[str]:
    text = str(value or "").strip().lower()
    if text in {"new", "n"}:
        return "new"
    if text in {"used", "u", "pre-owned", "preowned"}:
        return "used"
    if "certif" in text or text in {"cpo", "c"}:
        return "cpo"
    return None


def _http_url(value: Any) -> Optional[str]:
    if isinstance(value, dict):
        value = value.get("url") or value.get("href") or ""
    url = str(value or "").strip()
    if url.startswith("//"):
        url = "https:" + url
    if url.startswith("http://") or url.startswith("https://"):
        return url[:2000]
    return None


def _photo_urls(folded: dict[str, Any]) -> list[str]:
    raw = _pick(folded, "images", "photos", "photourls", "imageurls", "image", "imageurl", "photo")
    urls: list[str] = []
    if isinstance(raw, str):
        found = _http_url(raw)
        if found:
            urls.append(found)
    elif isinstance(raw, list):
        for item in raw:
            found = _http_url(item)
            if found and found not in urls:
                urls.append(found)
            if len(urls) >= 40:
                break
    return urls


async def fetch_inventory(url: str, default_condition: Optional[str] = None) -> tuple[list[dict[str, Any]], bool, str]:
    """Download one feed, following pages on the same site. Failure returns no cars."""
    collected: list[dict[str, Any]] = []
    seen: set[str] = set()
    current = url
    structured = False
    try:
        async with httpx.AsyncClient(timeout=25.0, follow_redirects=True, headers=_FETCH_HEADERS) as client:
            for _ in range(MAX_PAGES):
                response = await client.get(current)
                if response.status_code >= 400:
                    return [], False, f"HTTP {response.status_code}"
                page, page_structured = parse_feed(response.text, response.headers.get("content-type", ""))
                structured = structured or page_structured
                for vehicle in page:
                    if default_condition and not vehicle.get("condition"):
                        vehicle["condition"] = default_condition
                    key = vehicle["vehicle_key"]
                    if key in seen:
                        continue
                    seen.add(key)
                    collected.append(vehicle)
                    if len(collected) >= MAX_VEHICLES:
                        return collected, True, ""
                nxt = next_page_from_html(response.text, str(response.url))
                if not nxt or nxt == current:
                    break
                current = nxt
    except Exception as exc:
        logger.info("Inventory pull failed for %s: %s", url, exc)
        return [], False, str(exc)[:300]
    if not structured and not collected:
        return [], False, "No vehicles found in the page"
    return collected, True, ""


async def sync_partner_inventory(db: AsyncSession) -> dict[str, int]:
    """Pull every enabled inventory URL. Mark a car sold only after a good pull missed it."""
    rows = (
        await db.execute(
            select(PartnerInventoryUrl, PartnerInventorySource, PartnerStore)
            .join(PartnerInventorySource, PartnerInventorySource.id == PartnerInventoryUrl.inventory_source_id)
            .join(PartnerStore, PartnerStore.id == PartnerInventorySource.partner_store_id)
            .where(PartnerInventorySource.enabled.is_(True), PartnerStore.is_active.is_(True))
        )
    ).all()
    by_store: dict[UUID, list[tuple[PartnerInventoryUrl, str]]] = {}
    for url_row, _source, store in rows:
        by_store.setdefault(store.id, []).append((url_row, url_row.inventory_type))

    summary = {"stores": 0, "vehicles": 0, "sold": 0, "failed": 0}
    for store_id, urls in by_store.items():
        try:
            added, sold, failed = await _sync_store(db, store_id, urls)
            await db.commit()
            summary["stores"] += 1
            summary["vehicles"] += added
            summary["sold"] += sold
            summary["failed"] += failed
        except Exception:
            logger.exception("Inventory sync failed for store %s", store_id)
            await db.rollback()
            summary["failed"] += len(urls)
    return summary


async def _sync_store(
    db: AsyncSession,
    store_id: UUID,
    urls: list[tuple[PartnerInventoryUrl, str]],
) -> tuple[int, int, int]:
    seen: set[str] = set()
    success_url_ids: set[UUID] = set()
    saved = 0
    failed = 0
    for url_row, condition in urls:
        started = utc_now()
        vehicles, ok, error = await fetch_inventory(url_row.url, condition if condition in {"new", "used", "cpo"} else None)
        sync = await _sync_row(db, url_row.id)
        sync.last_started_at = started
        sync.last_finished_at = utc_now()
        sync.vehicle_count = len(vehicles) if ok else 0
        sync.last_status = "success" if ok else "failed"
        sync.last_error = None if ok else (error or "Pull failed")
        if not ok:
            failed += 1
            continue
        success_url_ids.add(url_row.id)
        dealership_id = await org_dealership_id(db)
        for vehicle in vehicles:
            await _upsert_vehicle(db, store_id, url_row.id, vehicle, dealership_id)
            seen.add(vehicle["vehicle_key"])
            saved += 1
    sold = 0
    if success_url_ids:
        existing = (
            await db.execute(
                select(PartnerVehicle).where(
                    PartnerVehicle.partner_store_id == store_id,
                    PartnerVehicle.inventory_url_id.in_(success_url_ids),
                    PartnerVehicle.status == VEHICLE_AVAILABLE,
                )
            )
        ).scalars().all()
        now = utc_now()
        for row in existing:
            if row.vehicle_key in seen:
                continue
            row.status = VEHICLE_SOLD
            row.sold_at = now
            row.updated_at = now
            sold += 1
    return saved, sold, failed


async def _sync_row(db: AsyncSession, url_id: UUID) -> PartnerInventorySync:
    row = (
        await db.execute(select(PartnerInventorySync).where(PartnerInventorySync.inventory_url_id == url_id))
    ).scalar_one_or_none()
    if row is None:
        row = PartnerInventorySync(inventory_url_id=url_id)
        db.add(row)
        await db.flush()
    return row


async def org_dealership_id(db: AsyncSession) -> Optional[UUID]:
    """Carvamonos is the company these partner lots belong to."""
    from app.models.dealership import Dealership

    found = (
        await db.execute(
            select(Dealership.id).where(
                Dealership.is_active.is_(True),
                Dealership.slug.in_(("carvamonos", "carvaminos")),
            ).limit(1)
        )
    ).scalar_one_or_none()
    if found is not None:
        return found
    return (
        await db.execute(select(Dealership.id).where(Dealership.is_active.is_(True)).limit(1))
    ).scalar_one_or_none()


async def _upsert_vehicle(
    db: AsyncSession,
    store_id: UUID,
    url_id: Optional[UUID],
    vehicle: dict[str, Any],
    dealership_id: Optional[UUID] = None,
) -> None:
    row = (
        await db.execute(
            select(PartnerVehicle).where(
                PartnerVehicle.partner_store_id == store_id,
                PartnerVehicle.vehicle_key == vehicle["vehicle_key"],
            )
        )
    ).scalar_one_or_none()
    now = utc_now()
    if row is None:
        row = PartnerVehicle(
            partner_store_id=store_id,
            inventory_url_id=url_id,
            vehicle_key=vehicle["vehicle_key"],
            first_seen_at=now,
        )
        db.add(row)
    row.inventory_url_id = url_id
    if dealership_id is not None:
        row.dealership_id = dealership_id
    list_fields = {"dealer_fees", "features", "packages", "options", "incentives", "photo_urls"}
    for field in (
        "vin", "stock_number", "year", "make", "model", "trim", "series", "model_code", "title",
        "body_style", "doors", "cab", "bed", "bed_length", "condition", "certified", "lot_status",
        "days_on_lot", "price", "internet_price", "msrp", "dealer_discount", "total_savings",
        "dealer_fee_total", "dealer_subtotal", "finance_payment", "lease_payment", "dealer_fees",
        "mileage", "mpg_city", "mpg_highway", "passengers", "exterior_color", "interior_color",
        "generic_color", "generic_interior_color", "exterior_hex", "interior_hex", "drivetrain",
        "engine", "transmission", "fuel", "features", "packages", "options", "incentives",
        "listing_url", "video_url", "carfax_url", "photo_urls", "details", "source_document",
    ):
        value = vehicle.get(field)
        if field in list_fields and not value:
            value = []
        elif field in {"details", "source_document"} and not value:
            value = {}
        elif field == "certified":
            value = bool(value)
        setattr(row, field, value)
    row.status = VEHICLE_AVAILABLE
    row.sold_at = None
    row.last_seen_at = now
    row.updated_at = now


async def apply_inventory_push(
    db: AsyncSession,
    store: PartnerStore,
    vehicles: list[dict[str, Any]],
    *,
    replace_missing: bool,
    dealership_id: Optional[UUID] = None,
) -> dict[str, int]:
    """Save a store's daily crawl. Cars left out of a full push are marked sold."""
    if dealership_id is None:
        dealership_id = await org_dealership_id(db)
    seen: set[str] = set()
    saved = 0
    skipped = 0
    for raw in vehicles:
        if not isinstance(raw, dict):
            skipped += 1
            continue
        parsed = normalize_vehicle(raw, site_url=store.website)
        if parsed is None:
            skipped += 1
            continue
        await _upsert_vehicle(db, store.id, None, parsed, dealership_id)
        seen.add(parsed["vehicle_key"])
        saved += 1
    sold = 0
    if replace_missing and saved:
        existing = (
            await db.execute(
                select(PartnerVehicle).where(
                    PartnerVehicle.partner_store_id == store.id,
                    PartnerVehicle.status == VEHICLE_AVAILABLE,
                )
            )
        ).scalars().all()
        now = utc_now()
        for row in existing:
            if row.vehicle_key in seen:
                continue
            row.status = VEHICLE_SOLD
            row.sold_at = now
            row.updated_at = now
            sold += 1
    return {"saved": saved, "marked_sold": sold, "skipped": skipped}


async def lot_for_chat(
    db: AsyncSession,
    *,
    customer_zip: Optional[str],
    brand: Optional[str],
    interested_in: Optional[str],
    transcript: str,
    budget_range: Optional[str],
) -> dict[str, Any]:
    """Stores and a few cars the reply is allowed to mention."""
    intent = customer_intent(brand, interested_in, transcript)
    request = shopper_request(transcript)
    if request["wants_options"] or request["pictures"]:
        intent["asks_inventory"] = True
    models = discussed_models("\n".join(
        line for line in (transcript or "").splitlines() if line.lower().startswith("customer:")
    ))
    if models:
        intent["models"] = models
        intent["model"] = intent["model"] or models[0]
    zip_code = clean_zip(customer_zip) or extract_zip(_spoken_text(transcript))
    place_name = stated_place(transcript)
    place = await _place_point(place_name) if place_name else None
    if place and place.get("postal_code"):
        zip_code = zip_code or place["postal_code"]
    stores = (
        await db.execute(select(PartnerStore).where(PartnerStore.is_active.is_(True)))
    ).scalars().all()
    cards = [_store_card(store) for store in stores]
    ranked = await _rank_from_place(cards, place) if place else []
    if not ranked and zip_code:
        ranked = rank_stores(zip_code, cards)
    lot = empty_lot()
    lot["place"] = {"name": place_name, "postal_code": (place or {}).get("postal_code")} if place_name else None
    lot["ask_zip"] = bool(intent["asks_store"] and not zip_code and not place_name)
    if ranked:
        lot["nearest_store"] = _public_store(ranked[0])
        lot["nearest_store_id"] = ranked[0]["id"]
        lot["other_stores"] = [_public_store(store) for store in ranked[1:3]]
    lot["show_stores"] = bool((intent["asks_store"] or place_name) and lot.get("nearest_store"))
    if customer_turn(transcript)["location"]:
        named = _store_mentioned(transcript, cards)
        target = named or (ranked[0] if ranked else None)
        if target:
            lot["nearest_store"] = _public_store(target)
            lot["nearest_store_id"] = target["id"]
            lot["show_stores"] = True
        lot["matches"] = []
        lot["note"] = "They asked where it is. Give this store's address and map. Do not pitch another car."
        return lot
    if wants_economy(transcript) and not zip_code and not place_name:
        lot["ask_area"] = True
        lot["nearest_store"] = None
        lot["other_stores"] = []
        lot["nearest_store_id"] = None
        lot["show_stores"] = False
        lot["note"] = "They want a reliable gas saver and have not said where they are. Ask the area. Do not name a car or a store."
        return lot
    if not intent["asks_inventory"]:
        if lot["ask_zip"] or not intent["asks_store"]:
            lot["nearest_store"] = None
            lot["other_stores"] = []
            lot["nearest_store_id"] = None
            lot["show_stores"] = False
        lot["note"] = (
            "The customer did not ask for a car. Do not name a vehicle, a price, or a store."
            if intent.get("holding")
            else _lot_note(lot)
        )
        return lot

    lot["wants_options"] = request["wants_options"]
    lot["send_photos"] = bool(request["pictures"])
    store_order = [store["id"] for store in ranked] or [store["id"] for store in cards]
    ceiling = request["budget"] or budget_ceiling(budget_range)
    rows = await _candidate_rows(db, intent)
    rows = within_budget(rows, ceiling)
    if request["condition"]:
        rows = [row for row in rows if (row.get("condition") or "").lower() == request["condition"]]
        if not rows:
            lot["matches"] = []
            lot["note"] = "Nothing in inventory matches that new, used, or certified filter. Say so. Do not invent a car."
            return lot
    if len(intent.get("models") or []) > 1:
        picked = _one_of_each(rows, intent["models"], store_order)
        lot["matches"] = [_public_vehicle(row) for row in picked]
        lot["sold"] = []
        lot["nothing_cheaper"] = False
        lot["checked"] = None
        lot["note"] = _lot_note(lot)
        return lot
    chosen = choose_vehicles(
        rows,
        make=intent["make"],
        model=intent["model"],
        body=intent["body"],
        store_order=store_order,
        budget=ceiling,
    )
    checked = await _recheck_exact(db, chosen, intent)
    if checked == "sold" and chosen["matches"]:
        sold_row = {**chosen["matches"][0], "status": VEHICLE_SOLD}
        alt_intent = {**intent, "model": None}
        alternatives = await _candidate_rows(db, alt_intent)
        merged = [sold_row]
        seen_ids = {sold_row.get("id")}
        for row in alternatives:
            if row.get("id") in seen_ids:
                continue
            seen_ids.add(row.get("id"))
            merged.append(row)
        chosen = choose_vehicles(
            merged,
            make=intent["make"],
            model=intent["model"],
            body=intent["body"],
            store_order=store_order,
            budget=ceiling,
        )
    shown, nothing_cheaper = prefer_lower_prices(
        [_public_vehicle(row) for row in chosen["matches"]],
        transcript,
    )
    lot["matches"] = shown
    lot["nothing_cheaper"] = nothing_cheaper
    lot["sold"] = [_public_vehicle(row) for row in chosen["sold"]]
    if lot["ask_zip"]:
        lot["nearest_store"] = None
        lot["other_stores"] = []
        lot["nearest_store_id"] = None
        for item in lot["matches"] + lot["sold"]:
            item["store"] = None
    lot["checked"] = checked
    lot["show_stores"] = bool(intent["asks_store"] and zip_code and lot["nearest_store"])
    lot["note"] = _lot_note(lot)
    return lot


def _lot_note(lot: dict[str, Any]) -> str:
    if lot.get("nothing_cheaper"):
        return "Nothing is priced below the last quote. This is the lowest one today. Do not offer a higher price."
    if lot.get("ask_zip"):
        return "The customer asked where you are and has no ZIP. Ask for the ZIP. Do not name a store yet."
    return (
        "Mention only these stores and cars. Do not invent a vehicle, price, photo, or video. "
        "price is the out-the-door number. internet_price is before dealer fees. "
        "Mention discount only when it is greater than zero. "
        "If sold is set, say that car just sold and offer matches. "
        "If over_budget is true, say the price. "
        "Name the nearest store as where the visit happens, then mention the other stores as partners."
    )


async def _candidate_rows(db: AsyncSession, intent: dict[str, Any]) -> list[dict[str, Any]]:
    stmt = (
        select(PartnerVehicle, PartnerStore)
        .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
        .where(PartnerStore.is_active.is_(True))
    )
    make = intent.get("make")
    model = intent.get("model")
    body = intent.get("body")
    models = [item for item in (intent.get("models") or []) if item][:4]
    if models:
        stmt = stmt.where(or_(*[PartnerVehicle.model.ilike(f"%{item}%") for item in models]))
    elif make and model:
        stmt = stmt.where(PartnerVehicle.make.ilike(make), PartnerVehicle.model.ilike(f"%{model}%"))
    elif make and body:
        stmt = stmt.where(PartnerVehicle.make.ilike(make))
    elif body:
        stmt = stmt.where(PartnerVehicle.body_style == body)
    elif make:
        stmt = stmt.where(PartnerVehicle.make.ilike(make))
    else:
        stmt = stmt.where(PartnerVehicle.status == VEHICLE_AVAILABLE)
    stmt = stmt.order_by(PartnerVehicle.status.asc(), PartnerVehicle.price.asc().nullslast()).limit(60)
    found = (await db.execute(stmt)).all()
    if not found and (make or model):
        fallback = select(PartnerVehicle, PartnerStore).join(
            PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id
        ).where(PartnerStore.is_active.is_(True), PartnerVehicle.status == VEHICLE_AVAILABLE)
        if body:
            fallback = fallback.where(PartnerVehicle.body_style == body)
        elif make:
            fallback = fallback.where(PartnerVehicle.make.ilike(make))
        fallback = fallback.order_by(PartnerVehicle.price.asc().nullslast()).limit(40)
        found = (await db.execute(fallback)).all()
    return [_row_card(vehicle, store) for vehicle, store in found]


async def _recheck_exact(db: AsyncSession, chosen: dict[str, list[dict[str, Any]]], intent: dict[str, Any]) -> Optional[str]:
    """Recheck one listing when they asked for a specific car we still show as available."""
    if not intent.get("model") or not chosen.get("matches"):
        return None
    top = chosen["matches"][0]
    listing = top.get("listing_url")
    if not listing or top.get("status") == VEHICLE_SOLD:
        return None
    try:
        async with httpx.AsyncClient(timeout=4.0, follow_redirects=True, headers=_FETCH_HEADERS) as client:
            response = await client.get(listing)
    except Exception:
        return "unknown"
    still = listing_says_sold(response.status_code, response.text[:20000], top.get("vin"))
    if still is None:
        return "unknown"
    if still:
        return "available"
    row = await db.get(PartnerVehicle, UUID(str(top["id"])))
    if row is not None and row.status != VEHICLE_SOLD:
        row.status = VEHICLE_SOLD
        row.sold_at = utc_now()
    return "sold"


def _store_card(store: PartnerStore) -> dict[str, Any]:
    return {
        "id": str(store.id),
        "name": store.name,
        "brand": store.brand,
        "city": store.city,
        "state": store.state,
        "address": store.address,
        "postal_code": store.postal_code,
        "phone": store.phone,
        "map": store.google_place_url,
    }


def _public_store(store: dict[str, Any]) -> dict[str, Any]:
    shown = {key: store.get(key) for key in ("name", "brand", "city", "state", "address", "postal_code", "phone", "map")}
    if store.get("minutes") is not None:
        shown["minutes"] = store["minutes"]
    return shown


def _one_of_each(rows: list[dict[str, Any]], models: list[str], store_order: list[str]) -> list[dict[str, Any]]:
    """One in-stock car for each model they are already talking about, closest store first."""
    order = {store_id: index for index, store_id in enumerate(store_order)}
    picked: list[dict[str, Any]] = []
    for model in models:
        hits = [
            row for row in rows
            if model.lower() in (row.get("model") or "").lower() and row.get("status") != VEHICLE_SOLD
        ]
        hits.sort(key=lambda row: (order.get(str(row.get("store_id")), 99), float(row.get("price") or 10**12)))
        if hits:
            picked.append(hits[0])
    return picked[:2]


async def _place_point(name: Optional[str]) -> Optional[dict[str, Any]]:
    if not name:
        return None
    from app.services.zip_distance import locate_place

    try:
        return await locate_place(name)
    except Exception:
        logger.info("Could not place %s", name)
        return None


async def _rank_from_place(stores: list[dict[str, Any]], place: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
    if not place or place.get("lat") is None:
        return []
    from app.services.zip_distance import driving_leg, locate, store_location_query

    origin = (float(place["lat"]), float(place["lon"]))
    ranked: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            for store in stores:
                query = store_location_query(
                    store.get("address"), store.get("city"), store.get("state"), store.get("postal_code")
                )
                dest = await locate(client, query, store.get("postal_code")) if query else None
                minutes = None
                if dest is not None:
                    _miles, minutes = await driving_leg(client, origin, (dest[0], dest[1]))
                ranked.append({**store, "minutes": minutes})
    except Exception:
        logger.info("Drive time from %s failed", place.get("label"))
        return stores
    ranked.sort(key=lambda store: store["minutes"] if store.get("minutes") is not None else 10**6)
    return ranked


def _row_card(vehicle: PartnerVehicle, store: PartnerStore) -> dict[str, Any]:
    return {
        "id": str(vehicle.id),
        "store_id": str(store.id),
        "store": store.name,
        "vin": vehicle.vin,
        "year": vehicle.year,
        "make": vehicle.make,
        "model": vehicle.model,
        "trim": vehicle.trim,
        "body_style": vehicle.body_style,
        "condition": vehicle.condition,
        "price": float(vehicle.price) if vehicle.price is not None else None,
        "internet_price": float(vehicle.internet_price) if vehicle.internet_price is not None else None,
        "msrp": float(vehicle.msrp) if vehicle.msrp is not None else None,
        "discount": float(vehicle.dealer_discount) if vehicle.dealer_discount else None,
        "finance_payment": float(vehicle.finance_payment) if vehicle.finance_payment is not None else None,
        "lease_payment": float(vehicle.lease_payment) if vehicle.lease_payment is not None else None,
        "mileage": vehicle.mileage,
        "mpg_city": vehicle.mpg_city,
        "mpg_highway": vehicle.mpg_highway,
        "color": vehicle.exterior_color,
        "certified": bool(vehicle.certified),
        "lot_status": vehicle.lot_status,
        "features": (vehicle.features or [])[:8],
        "status": vehicle.status,
        "listing_url": vehicle.listing_url,
        "video": vehicle.video_url,
        "photo": (vehicle.photo_urls or [None])[0],
    }


def _public_vehicle(row: dict[str, Any]) -> dict[str, Any]:
    return {
        key: row.get(key)
        for key in (
            "year", "make", "model", "trim", "condition", "price", "internet_price", "msrp",
            "discount", "finance_payment", "lease_payment", "mileage", "mpg_city", "mpg_highway",
            "color", "certified", "lot_status", "features", "body_style", "store", "status",
            "photo", "video", "listing_url", "over_budget",
        )
    }


BODY_FILTERS = ("suv", "truck", "sedan", "van")
CAR_BODIES = ("sedan", "coupe", "hatchback", "wagon")
CONDITION_FILTERS = ("new", "used", "cpo")


def body_match_values(body: Optional[str]) -> Optional[tuple[str, ...]]:
    """Car includes sedan, coupe, hatchback, and wagon. The other chips are one style."""
    if body == "sedan":
        return CAR_BODIES
    if body in ("suv", "truck", "van"):
        return (body,)
    return None


def body_chip(style: Optional[str]) -> Optional[str]:
    if style in CAR_BODIES:
        return "sedan"
    if style in ("suv", "truck", "van"):
        return style
    return None


def pretty_make(name: Optional[str]) -> str:
    text = (name or "").strip()
    special = {"bmw": "BMW", "gmc": "GMC", "ram": "Ram"}
    return special.get(text.lower(), text.title())


def _pretty_model(name: Optional[str]) -> str:
    text = (name or "").strip()
    if not text:
        return ""
    if any(ch.isdigit() for ch in text) or re.fullmatch(r"[a-z0-9]{1,3}(-[a-z0-9]+)?", text.lower()):
        return text.upper()
    return text.title()


def _card_photos(urls: Any) -> list[str]:
    photos: list[str] = []
    for url in urls or []:
        if isinstance(url, str) and url.startswith("http"):
            photos.append(url)
        if len(photos) >= 24:
            break
    return photos


async def _name_suggestions(db: AsyncSession, clauses: list, token: str) -> list[dict[str, Any]]:
    """Make and model names that contain what is being typed."""
    if len(token) < 2:
        return []
    make_key = func.lower(func.coalesce(PartnerVehicle.make, ""))
    model_key = func.lower(func.coalesce(PartnerVehicle.model, ""))
    rows = (
        await db.execute(
            select(make_key, model_key, func.max(PartnerVehicle.make), func.max(PartnerVehicle.model), func.count())
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(*clauses, _vehicle_name_key().like(f"%{token}%"), model_key != "")
            .group_by(make_key, model_key)
            .order_by(func.count().desc(), make_key, model_key)
            .limit(8)
        )
    ).all()
    suggestions = []
    for _make_key, _model_key, make, model, count in rows:
        label = " ".join(part for part in (pretty_make(make), _pretty_model(model)) if part)
        value = _pretty_model(model) or pretty_make(make)
        if not value:
            continue
        suggestions.append({"label": label, "value": value, "count": int(count)})
    return suggestions


async def _minutes_by_store(db: AsyncSession, postal_code: Optional[str]) -> dict[str, dict[str, Any]]:
    from app.services.zip_distance import driving_leg, locate, store_location_query, zip5

    code = zip5(postal_code)
    if code is None:
        return {}
    stores = (
        await db.execute(select(PartnerStore).where(PartnerStore.is_active.is_(True)))
    ).scalars().all()
    found: dict[str, dict[str, Any]] = {}
    async with httpx.AsyncClient(timeout=8.0) as client:
        origin = await locate(client, f"{code}, USA", postal_fallback=code)
        for store in stores:
            query = store_location_query(store.address, store.city, store.state, store.postal_code)
            if origin is None or not query:
                continue
            dest = await locate(client, query, postal_fallback=store.postal_code)
            if dest is None:
                continue
            miles, minutes = await driving_leg(client, (origin[0], origin[1]), (dest[0], dest[1]))
            found[str(store.id)] = {"miles": miles, "minutes": minutes, "name": store.name}
    return found


async def _facet_rows(stmt):
    from app.db.database import get_background_session_maker

    async with get_background_session_maker()() as extra:
        return (await extra.execute(stmt)).all()


def _inventory_order(sort: str, drive: dict[str, dict[str, Any]]):
    price_asc = PartnerVehicle.price.asc().nulls_last()
    if sort == "price_desc":
        return [PartnerVehicle.price.desc().nulls_last()]
    if sort == "year":
        return [PartnerVehicle.year.desc().nulls_last(), price_asc]
    if sort == "mileage":
        return [PartnerVehicle.mileage.asc().nulls_last(), price_asc]
    if sort == "nearest" and drive:
        whens = [
            (PartnerVehicle.partner_store_id == UUID(store_id), int(row["minutes"]))
            for store_id, row in drive.items()
            if row.get("minutes") is not None
        ]
        if whens:
            return [case(*whens, else_=10**9), price_asc]
    return [price_asc]


_QUERY_SKIP = {"or", "and", "the"}


def query_tokens(query: Optional[str]) -> list[str]:
    """Pieces of a car-name search. Several models are separate matches."""
    tokens: list[str] = []
    for part in re.split(r"[\s,|/]+", query or ""):
        token = re.sub(r"[^a-z0-9]", "", part.lower())
        if len(token) < 2 or token in _QUERY_SKIP or token in tokens:
            continue
        tokens.append(token)
        if len(tokens) >= 12:
            break
    return tokens


def _vehicle_name_key():
    """Letters and digits from the name, so f150 matches F-150."""
    blob = func.concat_ws(
        " ",
        cast(PartnerVehicle.year, String),
        PartnerVehicle.make,
        PartnerVehicle.model,
        PartnerVehicle.trim,
        PartnerVehicle.title,
        PartnerVehicle.stock_number,
        PartnerVehicle.vin,
    )
    return func.regexp_replace(func.lower(blob), "[^a-z0-9]", "", "g")


def _condition_clause(condition: str):
    """Used is pre-owned and not certified. Certified is its own chip."""
    if condition == "new":
        return PartnerVehicle.condition == "new"
    if condition == "cpo":
        return or_(
            PartnerVehicle.condition == "cpo",
            and_(PartnerVehicle.condition == "used", PartnerVehicle.certified.is_(True)),
        )
    return and_(PartnerVehicle.condition == "used", PartnerVehicle.certified.is_(False))


def _inventory_filters(
    *,
    window_ids: Optional[list[UUID]],
    selected_store: Optional[UUID],
    body: Optional[str],
    price_min: Optional[float],
    price_max: Optional[float],
    year_min: Optional[int],
    year_max: Optional[int],
    mileage_min: Optional[int],
    mileage_max: Optional[int],
    query: Optional[str],
    condition: Optional[str],
    make: Optional[str],
    skip_body: bool = False,
    skip_store: bool = False,
    skip_condition: bool = False,
    skip_make: bool = False,
):
    clauses = [
        PartnerStore.is_active.is_(True),
        PartnerVehicle.status == VEHICLE_AVAILABLE,
    ]
    if window_ids is not None:
        clauses.append(PartnerVehicle.partner_store_id.in_(window_ids or []))
    if selected_store is not None and not skip_store:
        clauses.append(PartnerVehicle.partner_store_id == selected_store)
    styles = body_match_values(body)
    if styles and not skip_body:
        clauses.append(PartnerVehicle.body_style.in_(styles))
    if make and not skip_make:
        clauses.append(func.lower(PartnerVehicle.make) == make.strip().lower())
    if condition in CONDITION_FILTERS and not skip_condition:
        clauses.append(_condition_clause(condition))
    if price_min is not None:
        clauses.append(PartnerVehicle.price >= price_min)
    if price_max is not None:
        clauses.append(PartnerVehicle.price <= price_max)
    if year_min is not None:
        clauses.append(PartnerVehicle.year >= year_min)
    if year_max is not None:
        clauses.append(PartnerVehicle.year <= year_max)
    if mileage_min is not None:
        clauses.append(PartnerVehicle.mileage >= mileage_min)
    if mileage_max is not None:
        clauses.append(PartnerVehicle.mileage <= mileage_max)
    tokens = query_tokens(query)
    if tokens:
        name = _vehicle_name_key()
        clauses.append(or_(*[name.like(f"%{token}%") for token in tokens]))
    return clauses


async def search_inventory(
    db: AsyncSession,
    *,
    postal_code: Optional[str],
    max_minutes: Optional[int],
    body: Optional[str],
    price_min: Optional[float],
    price_max: Optional[float],
    year_min: Optional[int],
    year_max: Optional[int],
    mileage_min: Optional[int],
    mileage_max: Optional[int],
    store_id: Optional[UUID],
    query: Optional[str],
    condition: Optional[str],
    make: Optional[str],
    sort: str,
    limit: int,
    offset: int,
) -> dict[str, Any]:
    """Cars a buyer can see, with drive time from their ZIP when we have one."""
    drive = await _minutes_by_store(db, postal_code)
    from app.services.zip_distance import zip5

    code = zip5(postal_code)
    if code is None:
        drive_status = "none"
    elif drive:
        drive_status = "ok"
    else:
        drive_status = "unavailable"
    window_ids: Optional[list[UUID]] = None
    if drive and max_minutes is not None:
        window_ids = [UUID(key) for key, row in drive.items() if row["minutes"] <= max_minutes]
    empty = {
        "total": 0,
        "any_count": 0,
        "store_count": 0,
        "items": [],
        "body_counts": {name: 0 for name in BODY_FILTERS},
        "condition_counts": {name: 0 for name in CONDITION_FILTERS},
        "makes": [],
        "stores": [],
        "suggestions": [],
        "drive_status": drive_status,
    }
    if window_ids is not None and not window_ids:
        return empty

    shared = dict(
        window_ids=window_ids,
        selected_store=store_id,
        body=body,
        price_min=price_min,
        price_max=price_max,
        year_min=year_min,
        year_max=year_max,
        mileage_min=mileage_min,
        mileage_max=mileage_max,
        query=query,
        condition=condition,
        make=make,
    )
    facet_task = asyncio.gather(
        _facet_rows(
            select(PartnerVehicle.body_style, func.count())
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(*_inventory_filters(**shared, skip_body=True))
            .group_by(PartnerVehicle.body_style)
        ),
        _facet_rows(
            select(PartnerVehicle.condition, PartnerVehicle.certified, func.count())
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(*_inventory_filters(**shared, skip_condition=True))
            .group_by(PartnerVehicle.condition, PartnerVehicle.certified)
        ),
        _facet_rows(
            select(func.lower(PartnerVehicle.make), func.count())
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(*_inventory_filters(**shared, skip_make=True))
            .group_by(func.lower(PartnerVehicle.make))
        ),
        _facet_rows(
            select(PartnerVehicle.partner_store_id, PartnerStore.name, func.count())
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(*_inventory_filters(**shared, skip_store=True))
            .group_by(PartnerVehicle.partner_store_id, PartnerStore.name)
        ),
    )
    joined = (
        select(PartnerVehicle, PartnerStore)
        .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
        .where(*_inventory_filters(**shared))
    )
    total = int((
        await db.scalar(
            select(func.count())
            .select_from(PartnerVehicle)
            .join(PartnerStore, PartnerStore.id == PartnerVehicle.partner_store_id)
            .where(*_inventory_filters(**shared))
        )
    ) or 0)
    rows = (
        await db.execute(
            joined.options(
                defer(PartnerVehicle.source_document),
                defer(PartnerVehicle.details),
                defer(PartnerVehicle.features),
                defer(PartnerVehicle.packages),
                defer(PartnerVehicle.options),
                defer(PartnerVehicle.incentives),
                defer(PartnerVehicle.dealer_fees),
            )
            .order_by(*_inventory_order(sort, drive))
            .limit(limit)
            .offset(offset)
        )
    ).all()
    cards = []
    for vehicle, store in rows:
        trip = drive.get(str(store.id)) or {}
        price = float(vehicle.price) if vehicle.price is not None else None
        fee = float(vehicle.dealer_fee_total) if vehicle.dealer_fee_total is not None else None
        base = round(price - fee, 2) if price is not None and fee not in (None, 0) and price > fee else None
        photos = _card_photos(vehicle.photo_urls)
        cards.append({
            "id": str(vehicle.id),
            "store_id": str(store.id),
            "store": store.name,
            "year": vehicle.year,
            "make": vehicle.make,
            "model": vehicle.model,
            "trim": vehicle.trim,
            "title": vehicle.title or " ".join(str(part) for part in (vehicle.year, vehicle.make, vehicle.model, vehicle.trim) if part),
            "body_style": vehicle.body_style,
            "condition": vehicle.condition,
            "certified": bool(vehicle.certified),
            "mileage": vehicle.mileage,
            "price": price,
            "base_price": base,
            "fee_total": fee,
            "color": vehicle.exterior_color,
            "lot_status": vehicle.lot_status,
            "photo": photos[0] if photos else None,
            "photos": photos,
            "photo_count": len(photos),
            "listing_url": vehicle.listing_url,
            "stock_number": vehicle.stock_number,
            "minutes": trip.get("minutes"),
            "miles": trip.get("miles"),
            "last_seen_at": vehicle.last_seen_at.isoformat() if vehicle.last_seen_at else None,
        })

    body_rows, condition_rows, make_rows, store_rows = await facet_task
    body_counts = {name: 0 for name in BODY_FILTERS}
    for body_style, count in body_rows:
        chip = body_chip(body_style)
        if chip:
            body_counts[chip] += int(count)
    condition_counts = {name: 0 for name in CONDITION_FILTERS}
    for condition_name, certified, count in condition_rows:
        if condition_name == "new":
            condition_counts["new"] += int(count)
        elif certified or condition_name == "cpo":
            condition_counts["cpo"] += int(count)
        elif condition_name == "used":
            condition_counts["used"] += int(count)
    makes = [
        {"name": pretty_make(name), "value": name, "count": int(count)}
        for name, count in make_rows
        if name
    ]
    makes.sort(key=lambda row: (-row["count"], row["name"]))
    store_counts: dict[str, dict[str, Any]] = {}
    for sid, name, count in store_rows:
        trip = drive.get(str(sid)) or {}
        store_counts[str(sid)] = {
            "id": str(sid),
            "name": name,
            "count": int(count),
            "minutes": trip.get("minutes"),
            "miles": trip.get("miles"),
        }
    stores = sorted(store_counts.values(), key=lambda row: (row.get("minutes") is None, row.get("minutes") or 0, row["name"]))
    typed = query_tokens(query)
    suggestions = await _name_suggestions(
        db,
        _inventory_filters(**{**shared, "query": None}),
        typed[-1] if typed else "",
    )
    return {
        "total": total,
        "any_count": sum(int(count) for _, count in body_rows),
        "store_count": sum(row["count"] for row in stores),
        "items": cards,
        "body_counts": body_counts,
        "condition_counts": condition_counts,
        "makes": makes,
        "stores": stores,
        "suggestions": suggestions,
        "drive_status": drive_status,
    }
