"""Inventory parsing, store distance, and which car the chat may offer."""
from decimal import Decimal

from app.services.partner_inventory import (
    budget_ceiling,
    choose_vehicles,
    customer_intent,
    keys_to_mark_sold,
    listing_says_sold,
    cars_near_reply,
    conversation_brief,
    direct_customer_reply,
    discussed_models,
    lot_fallback_reply,
    normalize_vehicle,
    photos_to_send,
    reply_matches_lot,
    shopper_request,
    stated_place,
    wants_economy,
    within_budget,
    parse_feed,
    prefer_lower_prices,
    rank_stores,
    store_rank,
)


def test_a_story_car_keeps_saved_facts_and_drops_a_bad_photo():
    from types import SimpleNamespace
    from app.services.inventory_share import story_car

    car = story_car(SimpleNamespace(
        id="abc",
        title="2018 Toyota Tacoma",
        year=2018,
        make="Toyota",
        model="Tacoma",
        trim="TRD",
        price=24949,
        dealer_fee_total=899,
        finance_payment=399,
        mileage=42000,
        condition="used",
        certified=True,
        status="available",
        exterior_color="Quicksand",
        interior_color="Black",
        drivetrain="4WD",
        engine="3.5L",
        transmission="Automatic",
        fuel="Gas",
        mpg_city=18,
        mpg_highway=22,
        stock_number="T18",
        features=["Tow package", ""],
        photo_urls=["https://photos.example/tacoma.jpg", "http://insecure.example/no.jpg"],
        video_url="https://videos.example/tacoma.mp4",
        vin="SHOULDNOTAPPEAR",
    ), "Gwinnett Place Ford", None)
    assert car["price"] == 24949
    assert car["mileage"] == 42000
    assert car["photos"] == ["https://photos.example/tacoma.jpg"]
    assert car["video"].endswith(".mp4")
    xml_car = story_car(SimpleNamespace(
        id="abc",
        title="1997 Ford F-150 XLT",
        year=1997,
        make="Ford",
        model="F-150",
        trim="XLT",
        price=9298,
        dealer_fee_total=None,
        finance_payment=None,
        mileage=105633,
        condition="used",
        certified=False,
        status="available",
        exterior_color="Pacific Green",
        interior_color=None,
        drivetrain=None,
        engine=None,
        transmission=None,
        fuel=None,
        mpg_city=None,
        mpg_highway=None,
        stock_number=None,
        features=[],
        photo_urls=["https://photos.example/f150.jpg"],
        video_url="https://videos.example/carflix.xml",
    ), "Gwinnett Place Ford", None)
    assert xml_car["video"] is None
    assert car["certified"] is True
    assert "vin" not in car


def test_the_car_filter_includes_coupe_hatchback_and_wagon():
    from app.services.partner_inventory import body_chip, body_match_values

    assert set(body_match_values("sedan")) == {"sedan", "coupe", "hatchback", "wagon"}
    assert body_match_values("truck") == ("truck",)
    assert body_chip("hatchback") == "sedan"
    assert body_chip("suv") == "suv"
    assert body_chip(None) is None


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


def test_hello_does_not_turn_a_saved_honda_into_a_request():
    intent = customer_intent("Honda", "Honda City", "Customer: Hello")
    assert intent["asks_inventory"] is False
    assert intent["holding"] is True
    assert intent["make"] is None
    assert intent["model"] is None


def test_a_high_price_keeps_only_a_cheaper_car():
    thread = "Dealership: 2018 Tacoma for $24,949\nCustomer: the price is high I want low"
    kept, nothing = prefer_lower_prices(
        [{"price": 25949, "model": "SR5"}, {"price": 22000, "model": "SR"}],
        thread,
    )
    assert [row["model"] for row in kept] == ["SR"]
    assert nothing is False
    same, lowest = prefer_lower_prices([{"price": 24949, "model": "TRD"}], thread)
    assert same[0]["model"] == "TRD"
    assert lowest is True


def test_gas_saver_asks_the_area_and_a_city_is_not_a_car():
    assert wants_economy("Customer: Reliable, gas saver") is True
    assert stated_place("Customer: Reliable, gas saver") is None
    assert stated_place("Customer: Austell") == "Austell"
    reply = direct_customer_reply("Customer: Reliable, gas saver", {"ask_area": True}, "en")
    assert "area" in reply.lower()
    assert "Camry" not in reply
    assert "Honda" not in reply


def test_where_is_it_returns_the_saved_address_and_map():
    lot = {
        "nearest_store": {
            "name": "Krause Toyota South Atlanta",
            "address": "6865 Jonesboro Rd",
            "city": "Morrow",
            "state": "GA",
            "postal_code": "30260",
            "map": "https://maps.example/krause",
        }
    }
    reply = direct_customer_reply("Customer: Where is it located", lot, "en")
    assert "6865 Jonesboro Rd" in reply
    assert "https://maps.example/krause" in reply
    assert "visit" not in reply.lower()


def test_the_latest_named_cars_win_and_an_invented_one_is_dropped():
    thread = (
        "Dealership: We have a 2025 Camry at Stonecrest Honda\n"
        "Dealership: Toyota corollas and Honda civic are reliable\n"
        "Customer: Austell"
    )
    assert discussed_models(thread) == ["Corolla", "Civic"]
    assert reply_matches_lot("A 2025 Camry at Stonecrest Honda", {"matches": [{"model": "Corolla", "store": "Krause"}]}) is False
    grounded = cars_near_reply(
        {"place": {"name": "Austell"}, "matches": [{"year": 2026, "make": "Toyota", "model": "Corolla", "trim": "LE", "price": 21997, "store": "Krause Toyota South Atlanta"}]},
        "en",
    )
    assert "Corolla" in grounded
    assert "21,997" in grounded
    assert "Camry" not in grounded


def test_the_latest_message_is_read_as_an_answer_to_the_previous_question():
    thread = (
        "Dealership: What kind of vehicle were you looking for?\n"
        "Customer: Reliable, gas saver\n"
        "Dealership: Corollas and Civics are reliable. Which area in Atlanta are you based out of?\n"
        "Customer: Austell"
    )
    brief = conversation_brief(thread)
    assert brief["last_message"] == "Austell"
    assert "area" in brief["answering"].lower()
    assert any("gas saver" in item.lower() for item in brief["already_said"])
    assert brief["cars_in_play"] == ["Corolla", "Civic"]
    assert "Do not ask that question again" in brief["how_to_answer"]


def test_asking_for_photos_attaches_the_saved_picture_even_if_the_model_forgets_the_url():
    lot = {"matches": [{"year": 2018, "model": "Tacoma", "photo": "https://photos.example/tacoma.jpg", "price": 24949}]}
    assert photos_to_send("Customer: I want to see the photos", "Here are the photos of the 2018 Tacoma.", lot, []) == [
        "https://photos.example/tacoma.jpg"
    ]
    assert photos_to_send("Customer: Hello", "Hi, what are you looking for?", lot, []) == []


def test_a_stated_budget_drops_the_cars_above_it():
    kept = within_budget(
        [{"price": 24949, "model": "Tacoma"}, {"price": 25998, "model": "Tacoma"}, {"price": 28169, "model": "Tacoma"}],
        25000,
    )
    assert [row["price"] for row in kept] == [24949]


def test_options_keep_the_budget_and_new_or_used_filter():
    request = shopper_request("Customer: show me a few used options under 20k")
    assert request["wants_options"] is True
    assert request["pictures"] is True
    assert request["condition"] == "used"
    assert request["budget"] == 20000
    assert shopper_request("Customer: any new civics?")["condition"] == "new"


def test_opt_in_template_follows_the_lead_language():
    from app.services.sms_new_lead_service import opt_in_template

    english_sid, english_name = opt_in_template("en")
    spanish_sid, spanish_name = opt_in_template("es")
    assert english_name == "whatsapp_opt_in_english"
    assert spanish_name == "whatsapp_opt_in_spanish"
    assert english_sid != spanish_sid
    assert opt_in_template(None)[1] == "whatsapp_opt_in_spanish"


def test_a_later_brand_replaces_the_earlier_one():
    thread = "Customer: I want a Honda\nCustomer: Actually a Toyota truck"
    intent = customer_intent("Honda", "Civic", thread)
    assert intent["make"] == "Toyota"
    assert intent["body"] == "truck"


def test_a_later_message_can_still_ask_for_a_civic():
    thread = "Customer: Hello\nDealership: Hi, how can I help?\nCustomer: Do you have a Civic?"
    intent = customer_intent("Honda", "Honda City", thread)
    assert intent["asks_inventory"] is True
    assert intent["model"] == "Civic"


def test_store_question_without_a_zip_asks_for_one():
    intent = customer_intent(None, None, "which store are you guys at?")
    assert intent["asks_store"] is True
    reply = lot_fallback_reply({"ask_zip": True, "matches": [], "sold": [], "nearest_store": None}, "en")
    assert "ZIP" in reply


def test_a_car_name_search_keeps_each_typed_model():
    from app.services.partner_inventory import query_tokens

    assert query_tokens("Camry, Accord") == ["camry", "accord"]
    assert query_tokens("camry accord civic") == ["camry", "accord", "civic"]
    assert query_tokens("F-150") == ["f150"]
    assert query_tokens("camry or civic") == ["camry", "civic"]
    assert query_tokens("a") == []


def test_listing_page_can_say_the_car_sold():
    assert listing_says_sold(404, "", "1FTFW1E50MFA00001") is False
    assert listing_says_sold(200, "this vehicle has been sold", "1FTFW1E50MFA00001") is False
    assert listing_says_sold(200, "vin 1FTFW1E50MFA00001 is here", "1FTFW1E50MFA00001") is True
    assert listing_says_sold(200, "welcome", "1FTFW1E50MFA00001") is None
