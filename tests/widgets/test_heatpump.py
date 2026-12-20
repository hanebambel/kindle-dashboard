import re
import time
from datetime import datetime

import pytest
import respx
from freezegun import freeze_time
from httpx import Response

from app.widgets.base import WidgetError
from app.widgets.heatpump import STALE_AFTER, HeatpumpWeekWidget, HeatpumpWidget, _day_bounds, _midnight

CFG = {"base_url": "http://influx:8086", "database": "iobroker", "lang": "de"}


def _series(values: dict[str, float], ts: float, today_wh: float | None = 10160.0,
            yesterday_wh: float | None = 17120.0, price: float | None = 0.32) -> dict:
    """The four statements the widget sends: latest values, today's and
    yesterday's energy integral (Wh), electricity price. None = no series."""
    def one(name: str, column: str, value: float | None) -> dict:
        if value is None:
            return {}
        return {"series": [{"name": name, "columns": ["time", column], "values": [[0, value]]}]}

    return {"results": [
        {"statement_id": 0, "series": [
            {"name": name, "columns": ["time", "last"], "values": [[int(ts), val]]}
            for name, val in values.items()
        ]},
        {"statement_id": 1, **one("lambda_power_in", "integral", today_wh)},
        {"statement_id": 2, **one("lambda_power_in", "integral", yesterday_wh)},
        {"statement_id": 3, **one("strompreis_wp", "last", price)},
    ]}


FULL = {
    "lambda_power_out": 4.7, "lambda_power_in": 732, "lambda_cop": 6.44,
    "lambda_puffer_oben": 36.2, "lambda_puffer_unten": 28.3,
    "lambda_bw_temp": 49.9, "lambda_aussentemperatur": 6.5,
}


@pytest.mark.asyncio
@freeze_time("2026-12-20 15:30:00")
async def test_heatpump_fetch_formats_values() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        route = mock.get("/query").mock(return_value=Response(200, json=_series(FULL, time.time())))
        ctx = await HeatpumpWidget().fetch(CFG)
    assert ctx.pop("labels")["heat"] == "Wärme kW"
    assert ctx == {
        "title": "Wärmepumpe",
        "power_out": "4,7", "power_in": "0,73", "cop": "6,4",
        "buffer_top": "36", "buffer_bottom": "28", "hot_water": "50", "outside": "6,5",
        "stale": None,
        "today": {"kwh": "10,2", "cost": "3,25"},       # 10.16 kWh x 0.32
        "yesterday": {"kwh": "17,1", "cost": "5,48"},   # 17.12 kWh x 0.32
    }
    params = route.calls.last.request.url.params
    assert params["db"] == "iobroker"
    assert params["epoch"] == "s"
    assert params["q"].startswith('SELECT last("value") FROM "lambda_power_out",')
    assert '"lambda_aussentemperatur"' in params["q"]
    # Then energy for today (midnight until now, never into the future) and for
    # yesterday (midnight to midnight) from the per-minute step curve, and the price.
    yesterday, today = _day_bounds(datetime.now())
    now = int(datetime.now().timestamp())
    inner = 'SELECT mean("value") FROM "lambda_power_in" WHERE time >= {}s AND time < {}s GROUP BY time(1m) fill(previous)'
    assert params["q"].split("; ")[1:] == [
        f'SELECT integral("mean", 1h) FROM ({inner.format(today, now)})',
        f'SELECT integral("mean", 1h) FROM ({inner.format(yesterday, today)})',
        'SELECT last("value") FROM "strompreis_wp"',
    ]


@pytest.mark.asyncio
async def test_heatpump_missing_measurement_and_idle_cop_show_dash() -> None:
    values = {k: v for k, v in FULL.items() if k != "lambda_bw_temp"} | {"lambda_cop": 0}
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_series(values, time.time())))
        ctx = await HeatpumpWidget().fetch(CFG)
    assert ctx["hot_water"] == "–"
    assert ctx["cop"] == "–"
    assert ctx["power_out"] == "4,7"


@pytest.mark.asyncio
async def test_heatpump_defrost_shows_negative_power_but_no_startup_cop_spike() -> None:
    values = FULL | {"lambda_power_out": -16.6, "lambda_cop": 36.87}
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_series(values, time.time())))
        ctx = await HeatpumpWidget().fetch(CFG)
    assert ctx["power_out"] == "-16,6"
    assert ctx["cop"] == "–"


@pytest.mark.asyncio
async def test_heatpump_energy_without_price_or_readings() -> None:
    # Just after midnight: nothing logged today yet. No price measurement, no yesterday.
    body = _series(FULL, time.time(), today_wh=None, yesterday_wh=None, price=None)
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=body))
        ctx = await HeatpumpWidget().fetch(CFG)
    assert ctx["today"] == {"kwh": "0,0", "cost": None}
    assert ctx["yesterday"] == {"kwh": "–", "cost": None}


def test_day_bounds_are_local_midnights_around_now() -> None:
    now = datetime(2026, 12, 20, 15, 30)
    yesterday, today = _day_bounds(now)
    assert today == int(datetime(2026, 12, 20).timestamp())
    assert yesterday == int(datetime(2026, 12, 19).timestamp())
    assert yesterday < today <= now.timestamp()


@pytest.mark.asyncio
async def test_heatpump_marks_old_data_as_stale() -> None:
    old = time.time() - STALE_AFTER - 60
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_series(FULL, old)))
        ctx = await HeatpumpWidget().fetch(CFG)
    assert re.fullmatch(r"Stand \d\d\.\d\d\. \d\d:\d\d", ctx["stale"])


@pytest.mark.asyncio
@pytest.mark.parametrize("response", [
    Response(500),
    Response(200, json={"results": [{"statement_id": 0, "error": "database not found: nope"}]}),
    Response(200, json={"results": [{"statement_id": i} for i in range(4)]}),  # no series at all
    Response(200, text="not json"),
])
async def test_heatpump_fetch_raises_widget_error(response: Response) -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=response)
        with pytest.raises(WidgetError):
            await HeatpumpWidget().fetch(CFG)


@pytest.mark.asyncio
async def test_heatpump_english_dashboard_uses_decimal_point_and_english_labels() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_series(FULL, time.time())))
        ctx = await HeatpumpWidget().fetch({**CFG, "lang": "en", "title": "Lambda"})
    assert (ctx["title"], ctx["power_in"], ctx["labels"]["hot_water"]) == ("Lambda", "0.73", "Hot water")


def test_heatpump_metadata() -> None:
    widget = HeatpumpWidget()
    assert widget.type == "heatpump"
    assert widget.template == "widgets/heatpump.html"


def _week(days_wh: list[float | None], ts: float | None, price: float | None = 0.32) -> dict:
    """The nine statements of the week tile: one energy integral (Wh) per day,
    oldest first, then the latest power reading and the price. None = no series."""
    def one(column: str, value: float | None, at: float = 0) -> dict:
        return {} if value is None else {"series": [{"name": "x", "columns": ["time", column], "values": [[at, value]]}]}

    return {"results": [*(one("integral", wh) for wh in days_wh),
                        one("last", None if ts is None else 700, ts or 0), one("last", price)]}


@pytest.mark.asyncio
@freeze_time("2026-12-20 15:30:00")  # a Sunday
async def test_week_fetch_returns_one_bar_per_day_scaled_to_the_tallest() -> None:
    days = [16700, 14100, 16200, 20000, 19000, 16700, 10000]
    with respx.mock(base_url="http://influx:8086") as mock:
        route = mock.get("/query").mock(return_value=Response(200, json=_week(days, time.time())))
        ctx = await HeatpumpWeekWidget().fetch(CFG)
    assert ctx["title"] == "Wärmepumpe · 7 Tage"
    assert ctx["stale"] is None
    assert [b["day"] for b in ctx["bars"]] == ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "Heute"]
    assert [b["value"] for b in ctx["bars"]] == ["16,7", "14,1", "16,2", "20,0", "19,0", "16,7", "10,0"]
    assert [b["today"] for b in ctx["bars"]] == [False] * 6 + [True]
    assert ctx["bars"][3]["height"] == "100.00"   # 20 kWh is the tallest day
    assert ctx["bars"][6]["height"] == "50.00"
    assert [b["left"] for b in ctx["bars"][:2]] == ["0.00", "14.29"]
    # Average of the six complete days (102.7 kWh / 6), today is left out.
    assert ctx["avg"] == {"kwh": "17,1", "cost": "5,48", "height": "85.58"}
    # Same per-day query as the heat-pump tile: local midnight to midnight, today until now.
    statements = route.calls.last.request.url.params["q"].split("; ")
    now = datetime.now()
    starts = [_midnight(now, d) for d in range(6, -1, -1)]
    assert starts[-2:] == list(_day_bounds(now))
    inner = 'SELECT mean("value") FROM "lambda_power_in" WHERE time >= {}s AND time < {}s GROUP BY time(1m) fill(previous)'
    assert statements == [
        *(f'SELECT integral("mean", 1h) FROM ({inner.format(a, b)})'
          for a, b in zip(starts, starts[1:] + [int(now.timestamp())])),
        'SELECT last("value") FROM "lambda_power_in"',
        'SELECT last("value") FROM "strompreis_wp"',
    ]


@pytest.mark.asyncio
async def test_week_day_without_data_gets_no_bar_and_stays_out_of_the_average() -> None:
    days = [10000, None, 20000, None, None, None, None]
    old = time.time() - STALE_AFTER - 60
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_week(days, old, price=None)))
        ctx = await HeatpumpWeekWidget().fetch({**CFG, "lang": "en", "title": "Lambda"})
    assert ctx["title"] == "Lambda"
    assert [(b["value"], b["height"]) for b in ctx["bars"]] == [
        ("10.0", "50.00"), ("–", None), ("20.0", "100.00"), ("–", None), ("–", None), ("–", None),
        ("0.0", "0.00"),  # nothing logged yet today is zero, not unknown
    ]
    assert ctx["bars"][-1]["day"] == "Today"
    assert ctx["avg"] == {"kwh": "15.0", "cost": None, "height": "75.00"}
    assert ctx["stale"].startswith("as of ")


@pytest.mark.asyncio
async def test_week_with_only_today_has_no_average() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_week([None] * 6 + [4200], time.time())))
        ctx = await HeatpumpWeekWidget().fetch(CFG)
    assert ctx["avg"] is None
    assert ctx["bars"][-1]["height"] == "100.00"


@pytest.mark.asyncio
async def test_week_without_any_power_reading_raises_widget_error() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=Response(200, json=_week([None] * 7, None)))
        with pytest.raises(WidgetError):
            await HeatpumpWeekWidget().fetch(CFG)


def test_week_widget_is_registered() -> None:
    from app.widgets import get_widget
    assert get_widget("heatpump_week").template == "widgets/heatpump_week.html"
