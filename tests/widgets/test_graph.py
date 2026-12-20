import time

import pytest
import respx
from httpx import Response

from app.widgets.base import WidgetError
from app.widgets.graph import GraphWidget, _x_ticks, _y_ticks

CFG = {"base_url": "http://influx:8086", "database": "iobroker", "measurement": "garten_temperatur"}


def _response(values: list[float | None], bucket: int = 600, last_age: float = 0) -> Response:
    """Two statements, as the widget asks for them: buckets ending now, then the
    latest real reading (last non-null value, `last_age` seconds old)."""
    now = int(time.time())
    start = now - bucket * len(values)
    real = [v for v in values if v is not None]
    results = [{"statement_id": 0, "series": [{
        "name": "m", "columns": ["time", "mean"],
        "values": [[start + i * bucket, v] for i, v in enumerate(values)],
    }]}, {"statement_id": 1}]
    if real:
        results[1]["series"] = [{"name": "m", "columns": ["time", "last"],
                                 "values": [[now - int(last_age), real[-1]]]}]
    return Response(200, json={"results": results})


@pytest.mark.asyncio
async def test_graph_fetch_builds_query_and_scales_to_round_ticks() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        route = mock.get("/query").mock(return_value=_response([2.0, 4.0, 9.0, 6.5]))
        ctx = await GraphWidget().fetch({**CFG, "unit": "°", "lang": "de"})
    q = route.calls.last.request.url.params["q"]
    assert q == ('SELECT mean("value") FROM "garten_temperatur" WHERE time > now() - 24h '
                 'GROUP BY time(600s) fill(previous); SELECT last("value") FROM "garten_temperatur"')
    assert ctx["stale"] is None
    assert ctx["title"] == "garten_temperatur"
    assert ctx["now"] == "6,5°"
    # 2..9 -> ticks 0 / 5 / 10, top of the plot is the highest tick.
    assert [(t["label"], t["top"]) for t in ctx["y_ticks"]] == [("0", "100.00"), ("5", "50.00"), ("10", "0.00")]
    assert len(ctx["segments"]) == 3
    assert ctx["segments"][0]["y1"] == "80.00"   # value 2 on a 0..10 axis
    assert ctx["segments"][-1]["y2"] == "35.00"  # value 6.5
    assert all(0 <= float(s[k]) <= 100 for s in ctx["segments"] for k in ("x1", "x2"))


@pytest.mark.asyncio
async def test_graph_gap_breaks_the_line_and_scale_applies() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=_response([None, 500.0, 700.0, None, 900.0, 1100.0]))
        ctx = await GraphWidget().fetch({**CFG, "scale": 0.001, "decimals": 2, "unit": " kW"})
    assert len(ctx["segments"]) == 2  # 500-700 and 900-1100; nothing across the gap
    assert ctx["now"] == "1.10 kW"


@pytest.mark.asyncio
async def test_graph_dead_sensor_is_marked_and_its_line_not_extended() -> None:
    # Sensor went silent 4 buckets ago; fill(previous) keeps repeating its last value.
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=_response([3.0, 4.0] + [4.0] * 4, bucket=3600, last_age=4.5 * 3600))
        ctx = await GraphWidget().fetch({**CFG, "hours": 6, "lang": "de"})
    assert ctx["stale"].startswith("Stand ")
    assert ctx["now"] == "4,0"
    assert len(ctx["segments"]) == 1  # only 3 -> 4; the repeated tail is dropped


@pytest.mark.asyncio
async def test_graph_flat_series_still_renders() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=_response([21.0, 21.0, 21.0]))
        ctx = await GraphWidget().fetch(CFG)
    assert [t["label"] for t in ctx["y_ticks"]] == ["21", "22"]
    assert {s["y1"] for s in ctx["segments"]} == {"100.00"}


@pytest.mark.asyncio
async def test_graph_umlaut_measurement_is_quoted_and_hours_clamped() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        route = mock.get("/query").mock(return_value=_response([1.0, 2.0]))
        await GraphWidget().fetch({**CFG, "measurement": "lambda_wp_stromzähler", "hours": "9999"})
    q = route.calls.last.request.url.params["q"]
    assert 'FROM "lambda_wp_stromzähler" WHERE time > now() - 168h' in q


@pytest.mark.asyncio
@pytest.mark.parametrize("measurement", ['x" ; DROP DATABASE iobroker --', "a b", "back\\slash", ""])
async def test_graph_rejects_unsafe_measurement_without_querying(measurement: str) -> None:
    with respx.mock(base_url="http://influx:8086", assert_all_called=False) as mock:
        route = mock.get("/query").mock(return_value=_response([1.0]))
        with pytest.raises(WidgetError):
            await GraphWidget().fetch({**CFG, "measurement": measurement})
    assert not route.called


@pytest.mark.asyncio
@pytest.mark.parametrize("response", [
    Response(500),
    Response(200, json={"results": [{"statement_id": 0}, {"statement_id": 1}]}),  # unknown measurement
    Response(200, json={"results": [{"statement_id": 0, "error": "database not found"}]}),
])
async def test_graph_fetch_raises_widget_error(response: Response) -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        mock.get("/query").mock(return_value=response)
        with pytest.raises(WidgetError):
            await GraphWidget().fetch(CFG)


@pytest.mark.asyncio
async def test_graph_all_null_raises_widget_error() -> None:
    with respx.mock(base_url="http://influx:8086") as mock:
        stale = _response([1.0], last_age=30 * 3600).json()["results"][1]
        mock.get("/query").mock(return_value=Response(200, json={"results": [
            {"statement_id": 0, "series": [{"name": "m", "columns": ["time", "mean"],
                                            "values": [[int(time.time()) - 600, None]]}]}, stale]}))
        with pytest.raises(WidgetError, match="no data"):
            await GraphWidget().fetch(CFG)


@pytest.mark.parametrize("lo, hi, expected", [
    (2, 9, [0, 5, 10]),
    (20.3, 1836.7, [0, 1000, 2000]),
    (-16.6, 29.7, [-25, 0, 25, 50]),
    (28.2, 36.6, [25, 30, 35, 40]),
    (4.93, 5.08, [4.9, 5.0, 5.1]),
    (7, 7, [7, 8]),
])
def test_y_ticks_are_round_and_enclose_the_data(lo, hi, expected) -> None:
    assert _y_ticks(lo, hi) == expected


def test_x_ticks_are_clock_aligned_and_inside_the_plot() -> None:
    t1 = time.time()
    day = _x_ticks(t1 - 24 * 3600, t1, "de")
    assert 3 <= len(day) <= 4
    assert all(t["label"] in {"00:00", "06:00", "12:00", "18:00"} for t in day)
    assert all(4 <= float(t["left"]) <= 96 for t in day)
    week = _x_ticks(t1 - 168 * 3600, t1, "de")
    assert 3 <= len(week) <= 4 and all(t["label"].endswith(".") for t in week)


def test_graph_metadata() -> None:
    widget = GraphWidget()
    assert widget.type == "graph"
    assert widget.template == "widgets/graph.html"
    assert widget.config_schema["required"] == ["measurement"]
