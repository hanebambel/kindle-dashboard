import time
from datetime import datetime
from typing import Any

import httpx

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

_QUERY = 'SELECT last("value") FROM ' + ",".join(f'"{m}"' for m in MEASUREMENTS.values())


def _de(value: float | None, digits: int) -> str:
    """German number format; an en dash for a missing value."""
    return "–" if value is None else f"{value:.{digits}f}".replace(".", ",")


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
            "title": {"type": "string", "title": "Title", "default": "Wärmepumpe"},
        },
    }

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        params = {"db": cfg.get("database", "iobroker"), "epoch": "s", "q": _QUERY}
        try:
            async with httpx.AsyncClient(
                base_url=cfg.get("base_url", "http://localhost:8086"), timeout=5.0
            ) as client:
                resp = await client.get("/query", params=params)
                resp.raise_for_status()
                result = resp.json()["results"][0]
        except (httpx.HTTPError, ValueError, KeyError, IndexError) as exc:
            raise WidgetError(f"heatpump fetch failed: {type(exc).__name__}: {exc}") from exc
        if "error" in result:
            raise WidgetError(f"heatpump: {result['error']}")

        # One series per measurement that has data: values == [[epoch, last]].
        last = {s["name"]: s["values"][0] for s in result.get("series", [])}
        if not last:
            raise WidgetError("heatpump: no data in InfluxDB")
        v = {key: last.get(m, (None, None))[1] for key, m in MEASUREMENTS.items()}
        newest = max(ts for ts, _ in last.values())

        return {
            "title": cfg.get("title", "Wärmepumpe"),
            "power_out": _de(v["power_out"], 1),
            "power_in": _de(v["power_in"] / 1000 if v["power_in"] is not None else None, 2),
            "cop": _de(v["cop"] if _cop_plausible(v["cop"]) else None, 1),
            "buffer_top": _de(v["buffer_top"], 0),
            "buffer_bottom": _de(v["buffer_bottom"], 0),
            "hot_water": _de(v["hot_water"], 0),
            "outside": _de(v["outside"], 1),
            "stale": datetime.fromtimestamp(newest).strftime("%d.%m. %H:%M")
                     if time.time() - newest > STALE_AFTER else None,
        }
