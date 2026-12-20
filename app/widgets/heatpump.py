from datetime import datetime, timedelta
from typing import Any

from app.widgets import influx
from app.widgets.base import WidgetError
from app.widgets.calendar import WEEKDAY_LABELS
from app.widgets.influx import STALE_AFTER  # noqa: F401  (re-exported for tests)


# Context key -> InfluxDB measurement. These are the ioBroker alias names the
# lambdawp adapter logs under; rename here if yours differ.
MEASUREMENTS = {
    "power_out": "lambda_power_out",          # kW thermal
    "power_in": "lambda_power_in",            # W electrical (shown as kW)
    "cop": "lambda_cop",
    "buffer_top": "lambda_puffer_oben",       # °C
    "buffer_bottom": "lambda_puffer_unten",   # °C
    "hot_water": "lambda_bw_temp",            # °C
    "outside": "lambda_aussentemperatur",     # °C
}
# Electricity price in EUR/kWh, read as the latest value of this measurement.
# Without it the tile shows kWh only.
PRICE_MEASUREMENT = "strompreis_wp"

LABELS = {
    "en": {"title": "Heat pump", "heat": "Heat kW", "power": "Power kW", "buffer": "Buffer top/bottom",
           "hot_water": "Hot water", "outside": "Outside",
           "today": "Today", "yesterday": "Yesterday", "week": "Heat pump · 7 days", "avg": "avg"},
    "de": {"title": "Wärmepumpe", "heat": "Wärme kW", "power": "Strom kW", "buffer": "Puffer oben/unten",
           "hot_water": "Warmwasser", "outside": "Außen",
           "today": "Heute", "yesterday": "Gestern", "week": "Wärmepumpe · 7 Tage", "avg": "Ø"},
}

_QUERY = 'SELECT last("value") FROM ' + ",".join(f'"{m}"' for m in MEASUREMENTS.values())
DAYS = 7  # bars in the week tile, today included


def _midnight(now: datetime, days_ago: int = 0) -> int:
    """Epoch seconds of the local midnight that began the day `days_ago` days back."""
    # Via the calendar date, so a day with a DST switch is 23 or 25 hours long.
    return int(datetime.combine(now.date() - timedelta(days=days_ago), datetime.min.time()).timestamp())


def _day_bounds(now: datetime) -> tuple[int, int]:
    """Epoch seconds of local midnight yesterday and today."""
    return _midnight(now, 1), _midnight(now)


def _energy_query(start: int, end: int) -> str:
    """Consumption between two instants as the time integral of the electrical
    power, in Wh.

    ioBroker logs on change, so a value holds until the next one: the inner
    query rebuilds that step curve per minute. Integrating the raw points
    instead would draw a ramp across every pause and overstate the result
    (10-30 % on summer days). `end` must not lie in the future, or
    fill(previous) extends the last value up to it.

    Checked against 499 kWh of exact readings from the pump's energy counter
    (28.11.-20.12.2026): this method reads 1.7 % high, the raw integral 3.7 %.
    The counter itself is only logged in whole-kWh steps, too coarse per day."""
    return (f'SELECT integral("mean", 1h) FROM (SELECT mean("value") FROM "{MEASUREMENTS["power_in"]}" '
            f"WHERE time >= {start}s AND time < {end}s GROUP BY time(1m) fill(previous))")


def _kwh(series: list[dict[str, Any]]) -> float | None:
    return series[0]["values"][0][1] / 1000 if series else None


def _energy(kwh: float | None, price: float | None, lang: str) -> dict[str, str | None]:
    return {"kwh": influx.fmt(kwh, 1, lang),
            "cost": influx.fmt(kwh * price, 2, lang) if kwh is not None and price else None}


def _cop_plausible(cop: float | None) -> bool:
    # The adapter reports 0 while the compressor is off and spikes (30+) for a
    # moment at start-up; neither is a COP worth showing.
    # ponytail: fixed 0..10 window; derive it from power_in/power_out if it misfires.
    return cop is not None and 0 < cop <= 10


class HeatpumpWidget:
    type = "heatpump"
    template = "widgets/heatpump.html"
    cache_ttl = 60
    config_schema = {
        "type": "object",
        "properties": {
            "base_url": {"type": "string", "title": "InfluxDB 1.x base URL",
                         "default": "http://localhost:8086"},
            "database": {"type": "string", "title": "Database", "default": "iobroker"},
            "title": {"type": "string", "title": "Title (empty = automatic)"},
        },
    }

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now()
        yesterday, today = _day_bounds(now)
        series, today_wh, yesterday_wh, price_series = await influx.query(
            cfg.get("base_url", "http://localhost:8086"), cfg.get("database", "iobroker"),
            "; ".join([_QUERY, _energy_query(today, int(now.timestamp())), _energy_query(yesterday, today),
                       f'SELECT last("value") FROM "{PRICE_MEASUREMENT}"']),
        )
        # One series per measurement that has data: values == [[epoch, last]].
        last = {s["name"]: s["values"][0] for s in series}
        if not last:
            raise WidgetError("heatpump: no data in InfluxDB")
        v = {key: last.get(m, (None, None))[1] for key, m in MEASUREMENTS.items()}
        newest = max(ts for ts, _ in last.values())
        lang = cfg.get("lang", "en")
        labels = LABELS.get(lang, LABELS["en"])
        price = price_series[0]["values"][0][1] if price_series else None
        return {
            "title": cfg.get("title") or labels["title"],
            "labels": labels,
            "power_out": influx.fmt(v["power_out"], 1, lang),
            "power_in": influx.fmt(v["power_in"] / 1000 if v["power_in"] is not None else None, 2, lang),
            "cop": influx.fmt(v["cop"] if _cop_plausible(v["cop"]) else None, 1, lang),
            "buffer_top": influx.fmt(v["buffer_top"], 0, lang),
            "buffer_bottom": influx.fmt(v["buffer_bottom"], 0, lang),
            "hot_water": influx.fmt(v["hot_water"], 0, lang),
            "outside": influx.fmt(v["outside"], 1, lang),
            "stale": influx.stale_note(newest, lang),
            # No reading yet today (just after midnight) is zero, not unknown.
            "today": _energy(_kwh(today_wh) or 0.0, price, lang),
            "yesterday": _energy(_kwh(yesterday_wh), price, lang),
        }


class HeatpumpWeekWidget:
    """Daily consumption of the last DAYS days as bars; the last bar is today so far."""
    type = "heatpump_week"
    template = "widgets/heatpump_week.html"
    cache_ttl = 60
    config_schema = HeatpumpWidget.config_schema

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now()
        starts = [_midnight(now, d) for d in range(DAYS - 1, -1, -1)]
        ends = starts[1:] + [int(now.timestamp())]
        # One statement per local day, the same query as the heat-pump tile, so
        # the bars for today and yesterday match its numbers.
        *days, latest, price_series = await influx.query(
            cfg.get("base_url", "http://localhost:8086"), cfg.get("database", "iobroker"),
            "; ".join([*map(_energy_query, starts, ends),
                       f'SELECT last("value") FROM "{MEASUREMENTS["power_in"]}"',
                       f'SELECT last("value") FROM "{PRICE_MEASUREMENT}"']),
        )
        if not latest:
            raise WidgetError("heatpump: no data in InfluxDB")
        lang = cfg.get("lang", "en")
        labels = LABELS.get(lang, LABELS["en"])
        price = price_series[0]["values"][0][1] if price_series else None
        kwh = [_kwh(day) for day in days]
        kwh[-1] = kwh[-1] or 0.0  # no reading yet today is zero, not unknown
        # The average is over complete days only: today is still running.
        complete = [v for v in kwh[:-1] if v is not None]
        avg = sum(complete) / len(complete) if complete else None
        top = max(v for v in kwh if v is not None) or 1.0  # the tallest bar fills the plot
        weekdays = WEEKDAY_LABELS["german" if lang == "de" else "default"]
        return {
            "title": cfg.get("title") or labels["week"],
            "labels": labels,
            "stale": influx.stale_note(latest[0]["values"][0][0], lang),
            "avg": avg and {**_energy(avg, price, lang), "height": f"{avg / top * 100:.2f}"},
            "bars": [
                {"left": f"{i / DAYS * 100:.2f}",
                 # A day without data gets no bar, not a zero bar.
                 "height": None if v is None else f"{v / top * 100:.2f}",
                 "value": influx.fmt(v, 1, lang),
                 "day": labels["today"] if i == DAYS - 1 else weekdays[datetime.fromtimestamp(start).weekday()],
                 "today": i == DAYS - 1}
                for i, (start, v) in enumerate(zip(starts, kwh))
            ],
        }
