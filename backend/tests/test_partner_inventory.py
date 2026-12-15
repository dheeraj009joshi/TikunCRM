"""Inventory parsing, store distance, and which car the chat may offer."""
from decimal import Decimal

from app.services.partner_inventory import (
    budget_ceiling,
    choose_vehicles,
    customer_intent,
    keys_to_mark_sold,
    listing_says_sold,
    lot_fallback_reply,
    normalize_vehicle,
    parse_feed,
    rank_stores,
    store_rank,
)


def test_json_feed_keeps_the_vehicle_details():
    body = """
    {"inventory": [{
      "vin": "1FTFW1E50MFA00001",
      "stockNumber": "A12",
      "year": 2021,
      "make": "Ford",
      "model": "F-150",
      "trim": "XLT",
      "bodyStyle": "Crew Cab",
      "internetPrice": 32995,
      "mileage": 21000,
      "exteriorColor": "Blue",
      "link": "https://dealer.example/f150",
      "images": ["https://dealer.example/1.jpg"],
      "engine": "3.5L",
      "cab": "Crew"
    }]}
    """
    vehicles, structured = parse_feed(body, "application/json")
    assert structured is True
    car = vehicles[0]
    assert car["vin"] == "1FTFW1E50MFA00001"
    assert car["make"] == "Ford"
    assert car["model"] == "F-150"
    assert car["body_style"] == "truck"
    assert car["price"] == Decimal("32995.00")
    assert car["photo_urls"] == ["https://dealer.example/1.jpg"]
    assert car["vehicle_key"] == "vin:1FTFW1E50MFA00001"
    assert car["engine"] == "3.5L"
    assert car["details"]["cab"] == "Crew"


def test_store_document_keeps_price_photos_and_fees():
    hit = {
        "document": {
            "vin": "5YFB4MDE7RP094892",
            "stockNumber": "TS916393A",
            "year": "2024",
            "make": "Toyota",
            "model": "Corolla",
            "trim": "LE",
            "altStyle": "LE CVT (Natl)",
            "body": "Sedan",
            "condition": "Used",
            "certified": False,
            "age": 14,
            "status": "In Stock",
            "finalPriceInt": 18445,
            "internetPrice": "$17,149",
            "msrp": "$17,149",
            "dealerDiscount": "$0",
            "totalSavings": "$-1,296",
            "displayDealerFeeTotal": "$1,296",
            "dealerFees": [{"name": "Closing Fee", "amount": 998}],
            "mileage": 59354,
            "mpgCity": "32",
            "mpgHway": "41",
            "passengerCapacity": "5",
            "exteriorColor": "Blueprint",
            "drivetrain": "FWD",
            "engine": "2.0L I-4 DOHC 16-Valve",
            "transmission": "CVT",
            "fuel": "Gasoline",
            "features": ["Backup Camera", "Apple Car Play"],
            "imageUrls": ["https://assets.example/1.jpeg", "https://assets.example/2.jpeg"],
            "videoUrl": "https://videos.example/corolla.mp4",
            "vdpUrl": "/vehicle/Used/2024/Toyota/Corolla/5YFB4MDE7RP094892/",
            "dealer": {"url": "www.krausetoyotasouthatlanta.com", "googleShareUrl": "<iframe>"},
            "flags": {"inTransit": False, "isReserved": False},
        }
    }
    car = normalize_vehicle(hit)
    assert car is not None
    assert car["price"] == Decimal("18445.00")
    assert car["internet_price"] == Decimal("17149.00")
    assert car["dealer_discount"] is None
    assert car["total_savings"] == Decimal("-1296.00")
    assert car["dealer_fees"] == [{"name": "Closing Fee", "amount": 998.0}]
    assert car["photo_urls"] == ["https://assets.example/1.jpeg", "https://assets.example/2.jpeg"]
    assert car["video_url"] == "https://videos.example/corolla.mp4"
    assert car["listing_url"] == "https://www.krausetoyotasouthatlanta.com/vehicle/Used/2024/Toyota/Corolla/5YFB4MDE7RP094892/"
    assert car["body_style"] == "sedan"
    assert car["mpg_city"] == 32
    assert car["features"] == ["Backup Camera", "Apple Car Play"]
    assert car["days_on_lot"] == 14
    assert car["lot_status"] == "In Stock"
    assert "googleShareUrl" not in car["source_document"]["dealer"]


def test_html_without_cars_is_not_an_empty_lot():
    vehicles, structured = parse_feed("<html><body>Coming soon</body></html>", "text/html")
    assert vehicles == []
    assert structured is False


def test_json_ld_page_is_inventory():
    html = """
    <html><head>
    <script type="application/ld+json">
    {"@type": "Vehicle", "vehicleIdentificationNumber": "2T1BURHE0JC123456",
     "name": "2018 Toyota Camry", "brand": "Toyota", "model": "Camry", "vehicleModelDate": "2018",
     "offers": {"price": "18000"}, "url": "https://dealer.example/camry"}
    </script>
    </head></html>
    """
    vehicles, structured = parse_feed(html, "text/html")
    assert structured is True
    assert vehicles[0]["make"] == "Toyota"
    assert vehicles[0]["year"] == 2018


def test_vehicle_identification_number_maps_to_vin():
    car = normalize_vehicle({"vehicleIdentificationNumber": "2T1BURHE0JC123456", "make": "Toyota", "model": "Camry", "year": 2018})
    assert car is not None
    assert car["vin"] == "2T1BURHE0JC123456"


def test_failed_pull_does_not_mark_cars_sold():
    existing = {"vin:1", "vin:2"}
    assert keys_to_mark_sold(existing, {"vin:1"}, pull_ok=False) == set()
    assert keys_to_mark_sold(existing, {"vin:1"}, pull_ok=True) == {"vin:2"}


def test_nearest_store_uses_zip_then_zip3():
    stores = [
        {"id": "far", "name": "Far Ford", "postal_code": "10001"},
        {"id": "same", "name": "Same ZIP", "postal_code": "30301"},
        {"id": "near", "name": "Nearby", "postal_code": "30305"},
    ]
    ranked = rank_stores("30301", stores)
    assert [store["id"] for store in ranked] == ["same", "near", "far"]
    assert store_rank("30301", None)[0] == 3


def test_missing_tundra_offers_another_truck_and_a_sold_one():
    rows = [
        {"id": "1", "store_id": "a", "make": "Toyota", "model": "Tundra", "body_style": "truck", "status": "sold", "price": 40000, "store": "Toyota Store"},
        {"id": "2", "store_id": "b", "make": "Ford", "model": "F-150", "body_style": "truck", "status": "available", "price": 32000, "store": "Ford Store"},
        {"id": "3", "store_id": "b", "make": "Ford", "model": "Escape", "body_style": "suv", "status": "available", "price": 22000, "store": "Ford Store"},
    ]
    chosen = choose_vehicles(rows, make="Toyota", model="Tundra", body="truck", store_order=["a", "b"], budget=35000)
    assert chosen["sold"][0]["model"] == "Tundra"
    assert chosen["matches"][0]["model"] == "F-150"
    assert chosen["matches"][0]["over_budget"] is False
    assert all(row["model"] != "Escape" for row in chosen["matches"])


def test_over_budget_truck_is_flagged():
    rows = [{"id": "1", "store_id": "a", "make": "Ford", "model": "F-150", "body_style": "truck", "status": "available", "price": 70000}]
    chosen = choose_vehicles(rows, make="Ford", model="F-150", body="truck", store_order=["a"], budget=20000)
    assert chosen["matches"][0]["over_budget"] is True
    assert budget_ceiling("under 20k") == 20000


def test_store_question_without_a_zip_asks_for_one():
    intent = customer_intent(None, None, "which store are you guys at?")
    assert intent["asks_store"] is True
    reply = lot_fallback_reply({"ask_zip": True, "matches": [], "sold": [], "nearest_store": None}, "en")
    assert "ZIP" in reply


def test_listing_page_can_say_the_car_sold():
    assert listing_says_sold(404, "", "1FTFW1E50MFA00001") is False
    assert listing_says_sold(200, "this vehicle has been sold", "1FTFW1E50MFA00001") is False
    assert listing_says_sold(200, "vin 1FTFW1E50MFA00001 is here", "1FTFW1E50MFA00001") is True
    assert listing_says_sold(200, "welcome", "1FTFW1E50MFA00001") is None
