import pytest
import respx
from httpx import Response

from app.widgets.base import WidgetError
from app.widgets.weather import DaylightWidget

CFG = {"lat": 48.137, "lon": 11.575, "lang": "de"}
# Open-Meteo for Munich: the week of the winter solstice (Monday to Sunday),
# where the day length barely changes, and a week in September (Sunday to
# Saturday), where it falls by about 3.5 minutes a day.
# Sunrise and sunset come as local times of the place.
DECEMBER = {"daily": {
    "time": ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"],
    "daylight_duration": [30066.03, 30065.43, 30070.32, 30080.71, 30096.66, 30118.18, 30145.30],
    "sunrise": ["2026-12-21T08:01", "2026-12-22T08:02", "2026-12-23T08:02", "2026-12-24T08:03",
                "2026-12-25T08:03", "2026-12-26T08:03", "2026-12-27T08:04"],
    "sunset": ["2026-12-21T16:22", "2026-12-22T16:22", "2026-12-23T16:23", "2026-12-24T16:23",
               "2026-12-25T16:24", "2026-12-26T16:25", "2026-12-27T16:25"],
}}
DECEMBER_SUN = [["08:01", "16:22"], ["08:02", "16:22"], ["08:02", "16:23"], ["08:03", "16:23"],
                ["08:03", "16:24"], ["08:03", "16:25"], ["08:04", "16:25"]]
SEPTEMBER = {"daily": {
    "time": ["2026-09-20", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26"],
    "daylight_duration": [44333.31, 44126.53, 43918.89, 43710.52, 43501.54, 43292.09, 43082.28],
    "sunrise": ["2026-09-20T06:58", "2026-09-21T06:59", "2026-09-22T07:01", "2026-09-23T07:02",
                "2026-09-24T07:03", "2026-09-25T07:05", "2026-09-26T07:06"],
    "sunset": ["2026-09-20T19:17", "2026-09-21T19:15", "2026-09-22T19:13", "2026-09-23T19:11",
               "2026-09-24T19:09", "2026-09-25T19:07", "2026-09-26T19:05"],
}}


@pytest.fixture(autouse=True)
def _clear_geocode_cache() -> None:
    import app.widgets.weather as w
    w._GEOCODE_CACHE.clear()


async def _fetch(body: dict, cfg: dict = CFG) -> dict:
    with respx.mock(base_url="https://api.open-meteo.com") as mock:
        mock.get("/v1/forecast").mock(return_value=Response(200, json=body))
        return await DaylightWidget().fetch(cfg)


def _with(lengths: list) -> dict:
    return {"daily": {**DECEMBER["daily"], "daylight_duration": lengths}}


@pytest.mark.asyncio
async def test_daylight_bars_span_at_least_ten_minutes_so_a_flat_week_stays_flat() -> None:
    with respx.mock(base_url="https://api.open-meteo.com") as mock:
        route = mock.get("/v1/forecast").mock(return_value=Response(200, json=DECEMBER))
        ctx = await DaylightWidget().fetch(CFG)
    params = route.calls.last.request.url.params
    assert (params["daily"], params["forecast_days"], params["timezone"]) == (
        "daylight_duration,sunrise,sunset", "7", "auto")
    assert ctx["title"] == "Tageslänge · 7 Tage"
    assert ctx["change"] == "+1 min bis So"
    # 80 s between the shortest and the longest day: well under the 10-minute minimum span.
    assert [b["height"] for b in ctx["bars"]] == ["35.06", "35.00", "35.53", "36.66", "38.38", "40.71", "43.65"]
    assert [b["value"] for b in ctx["bars"]] == ["8:21"] * 4 + ["8:22"] * 3
    assert [b["day"] for b in ctx["bars"]] == ["Heute", "Di", "Mi", "Do", "Fr", "Sa", "So"]
    assert [b["today"] for b in ctx["bars"]] == [True] + [False] * 6
    assert [b["left"] for b in ctx["bars"][:2]] == ["0.00", "14.29"]


@pytest.mark.asyncio
async def test_daylight_english_labels() -> None:
    ctx = await _fetch(DECEMBER, {**CFG, "lang": "en"})
    assert ctx["title"] == "Day length · 7 days"
    assert ctx["change"] == "+1 min by Sun"
    assert [b["day"] for b in ctx["bars"]] == ["Today", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    assert ctx["bars"][0]["value"] == "8:21"


@pytest.mark.asyncio
async def test_daylight_falling_week_fills_the_range_and_shows_a_minus() -> None:
    ctx = await _fetch(SEPTEMBER)
    assert ctx["change"] == "\u221221 min bis Sa"  # a real minus sign
    assert [b["height"] for b in ctx["bars"]] == ["100.00", "89.26", "78.47", "67.64", "56.78", "45.90", "35.00"]
    assert [b["value"] for b in ctx["bars"]] == ["12:19", "12:15", "12:12", "12:09", "12:05", "12:02", "11:58"]
    assert ctx["bars"][0]["day"] == "Heute"


@pytest.mark.asyncio
async def test_daylight_change_under_half_a_minute_is_zero() -> None:
    ctx = await _fetch(_with([30066.03, 30065.43, 30070.32, 30080.71, 30070.0, 30068.0, 30080.71]))
    assert ctx["change"] == "±0 min bis So"  # 14.68 s


@pytest.mark.asyncio
async def test_daylight_day_without_a_value_gets_no_bar() -> None:
    lengths = [*DECEMBER["daily"]["daylight_duration"]]
    lengths[2] = None
    ctx = await _fetch(_with(lengths))
    assert (ctx["bars"][2]["height"], ctx["bars"][2]["value"], ctx["bars"][2]["day"]) == (None, "–", "Mi")
    assert ctx["bars"][1]["height"] == "35.00"
    assert ctx["change"] == "+1 min bis So"
    # Without today's or the last day's value there is no change to show.
    lengths[0] = None
    assert (await _fetch(_with(lengths)))["change"] is None


@pytest.mark.asyncio
async def test_daylight_shows_sunrise_and_sunset_per_day_in_any_language() -> None:
    for lang in ("de", "en"):
        ctx = await _fetch(DECEMBER, {**CFG, "lang": lang})
        assert [b["sun"] for b in ctx["bars"]] == DECEMBER_SUN
    ctx = await _fetch(SEPTEMBER)
    assert [b["sun"] for b in ctx["bars"]] == [
        ["06:58", "19:17"], ["06:59", "19:15"], ["07:01", "19:13"], ["07:02", "19:11"],
        ["07:03", "19:09"], ["07:05", "19:07"], ["07:06", "19:05"]]


@pytest.mark.asyncio
async def test_daylight_day_without_valid_times_shows_none_but_keeps_its_bar() -> None:
    daily = {**DECEMBER["daily"], "sunrise": [*DECEMBER["daily"]["sunrise"]], "sunset": [*DECEMBER["daily"]["sunset"]]}
    daily["sunrise"][1] = None            # missing
    daily["sunset"][3] = "16:2x"          # unparseable
    daily["sunrise"][5] = daily["sunset"][5] = "2026-12-26T00:00"  # the sun does not rise or set
    del daily["sunset"][6]                # shorter list: no time for the last day
    ctx = await _fetch({"daily": daily})
    assert [b["sun"] for b in ctx["bars"]] == [DECEMBER_SUN[0], None, DECEMBER_SUN[2], None, DECEMBER_SUN[4],
                                               None, None]
    assert [b["value"] for b in ctx["bars"]] == ["8:21"] * 4 + ["8:22"] * 3
    assert all(b["height"] for b in ctx["bars"])


@pytest.mark.asyncio
async def test_daylight_answer_without_sun_times_still_has_its_bars() -> None:
    ctx = await _fetch(_with(DECEMBER["daily"]["daylight_duration"]))
    without = await _fetch({"daily": {k: v for k, v in DECEMBER["daily"].items() if k not in ("sunrise", "sunset")}})
    assert [b["sun"] for b in without["bars"]] == [None] * 7
    assert [{**b, "sun": None} for b in ctx["bars"]] == without["bars"]
    assert without["change"] == ctx["change"]


@pytest.mark.asyncio
@pytest.mark.parametrize("response", [
    Response(500),
    Response(200, text="not json"),
    Response(200, json={"daily": {"time": DECEMBER["daily"]["time"]}}),
    Response(200, json=_with([])),
    Response(200, json=_with([None] * 7)),
    Response(200, json={"error": True, "reason": "Latitude must be in range of -90 to 90°."}),
])
async def test_daylight_raises_widget_error(response: Response) -> None:
    with respx.mock(base_url="https://api.open-meteo.com") as mock:
        mock.get("/v1/forecast").mock(return_value=response)
        with pytest.raises(WidgetError):
            await DaylightWidget().fetch(CFG)


@pytest.mark.asyncio
async def test_daylight_location_goes_through_geocoding() -> None:
    geocode = {"results": [{"latitude": 48.137, "longitude": 11.575, "name": "Munich"}]}
    with respx.mock(assert_all_called=True) as mock:
        mock.get("https://geocoding-api.open-meteo.com/v1/search").mock(return_value=Response(200, json=geocode))
        route = mock.get("https://api.open-meteo.com/v1/forecast").mock(return_value=Response(200, json=DECEMBER))
        await DaylightWidget().fetch({"location": "Munich"})
    assert (route.calls[0].request.url.params["latitude"], route.calls[0].request.url.params["longitude"]) == (
        "48.137", "11.575")


def test_daylight_widget_is_registered() -> None:
    from app.widgets import get_widget
    widget = get_widget("daylight")
    assert (widget.template, widget.cache_ttl) == ("widgets/daylight.html", 600)
    assert set(widget.config_schema["properties"]) == {"location", "lat", "lon"}
