from datetime import datetime, timedelta
from typing import Any

from app.widgets import influx
from app.widgets.base import WidgetError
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
           "today": "Today", "yesterday": "Yesterday"},
    "de": {"title": "Wärmepumpe", "heat": "Wärme kW", "power": "Strom kW", "buffer": "Puffer oben/unten",
           "hot_water": "Warmwasser", "outside": "Außen",
           "today": "Heute", "yesterday": "Gestern"},
}

_QUERY = 'SELECT last("value") FROM ' + ",".join(f'"{m}"' for m in MEASUREMENTS.values())


def _day_bounds(now: datetime) -> tuple[int, int]:
    """Epoch seconds of local midnight yesterday and today."""
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    # Via the calendar date, so a day with a DST switch is 23 or 25 hours long.
    yesterday = datetime.combine(today.date() - timedelta(days=1), today.time())
    return int(yesterday.timestamp()), int(today.timestamp())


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

        def energy(kwh: float | None) -> dict[str, str | None]:
            return {"kwh": influx.fmt(kwh, 1, lang),
                    "cost": influx.fmt(kwh * price, 2, lang) if kwh is not None and price else None}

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
            "today": energy(_kwh(today_wh) or 0.0),
            "yesterday": energy(_kwh(yesterday_wh)),
        }
