import time
from datetime import datetime
from typing import Any

from app.widgets import influx
from app.widgets.base import WidgetError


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
# ioBroker logs on change, so single values can be minutes old. Only when the
# newest of all of them is this old does the tile say so.
STALE_AFTER = 3600  # seconds

LABELS = {
    "en": {"title": "Heat pump", "heat": "Heat kW", "power": "Power kW", "buffer": "Buffer top/bottom",
           "hot_water": "Hot water", "outside": "Outside", "stale": "as of"},
    "de": {"title": "Wärmepumpe", "heat": "Wärme kW", "power": "Strom kW", "buffer": "Puffer oben/unten",
           "hot_water": "Warmwasser", "outside": "Außen", "stale": "Stand"},
}

_QUERY = 'SELECT last("value") FROM ' + ",".join(f'"{m}"' for m in MEASUREMENTS.values())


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
        series = await influx.query(
            cfg.get("base_url", "http://localhost:8086"), cfg.get("database", "iobroker"), _QUERY
        )
        # One series per measurement that has data: values == [[epoch, last]].
        last = {s["name"]: s["values"][0] for s in series}
        if not last:
            raise WidgetError("heatpump: no data in InfluxDB")
        v = {key: last.get(m, (None, None))[1] for key, m in MEASUREMENTS.items()}
        newest = max(ts for ts, _ in last.values())
        lang = cfg.get("lang", "en")
        labels = LABELS.get(lang, LABELS["en"])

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
            "stale": datetime.fromtimestamp(newest).strftime("%d.%m. %H:%M")
                     if time.time() - newest > STALE_AFTER else None,
        }
