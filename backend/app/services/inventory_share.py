"""Build the public story for a picked set of cars."""
from __future__ import annotations

from decimal import Decimal
from typing import Any, Optional

REACTIONS = {
    "like": "I like this",
    "price_high": "Price is high",
    "pass": "Not this one",
    "visit": "I want to see it",
}


def _https(value: Any) -> Optional[str]:
    text = str(value or "").strip()
    if text.startswith("https://"):
        return text
    return None


def _playable_video(value: Any) -> Optional[str]:
    """A story frame only when the URL is a video file. Dealer XML playlists are not."""
    url = _https(value)
    if not url:
        return None
    path = url.split("?", 1)[0].lower()
    if path.endswith((".mp4", ".webm", ".mov", ".m4v", ".m3u8")):
        return url
    return None


def _money(value: Any) -> Optional[float]:
    if isinstance(value, (int, float, Decimal)):
        return float(value)
    return None


def _text(value: Any, limit: int = 80) -> Optional[str]:
    text = str(value or "").strip()
    if not text:
        return None
    return text[:limit]


def story_car(vehicle: Any, store_name: str, reaction: Optional[str]) -> dict[str, Any]:
    """Facts saved on the car. Missing fields are left off."""
    photos = []
    for url in vehicle.photo_urls or []:
        clean = _https(url)
        if clean and clean not in photos:
            photos.append(clean)
        if len(photos) >= 12:
            break
    features = []
    for item in vehicle.features or []:
        text = _text(item, 80)
        if text and text not in features:
            features.append(text)
        if len(features) >= 6:
            break
    price = _money(vehicle.price)
    fee = _money(vehicle.dealer_fee_total)
    base = round(price - fee, 2) if price is not None and fee not in (None, 0) and price > fee else None
    title = vehicle.title or " ".join(
        str(part) for part in (vehicle.year, vehicle.make, vehicle.model, vehicle.trim) if part
    )
    return {
        "id": str(vehicle.id),
        "title": title or "Car",
        "year": vehicle.year,
        "make": vehicle.make,
        "model": vehicle.model,
        "trim": vehicle.trim,
        "price": price,
        "base_price": base,
        "fee_total": fee if base is not None else None,
        "payment": _money(vehicle.finance_payment),
        "mileage": vehicle.mileage,
        "condition": vehicle.condition,
        "certified": bool(vehicle.certified),
        "sold": vehicle.status != "available",
        "color": _text(vehicle.exterior_color, 40),
        "interior_color": _text(vehicle.interior_color, 40),
        "store": store_name,
        "drivetrain": _text(vehicle.drivetrain, 40),
        "engine": _text(vehicle.engine, 80),
        "transmission": _text(vehicle.transmission, 40),
        "fuel": _text(vehicle.fuel, 40),
        "mpg_city": vehicle.mpg_city,
        "mpg_highway": vehicle.mpg_highway,
        "stock_number": _text(vehicle.stock_number, 40),
        "features": features,
        "photos": photos,
        "video": _playable_video(vehicle.video_url),
        "reaction": reaction if reaction in REACTIONS else None,
    }
