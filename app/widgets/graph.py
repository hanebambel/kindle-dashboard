import math
import re
import time
from datetime import datetime, timedelta
from typing import Any

from app.widgets import influx
from app.widgets.base import WidgetError


POINTS = 144  # buckets across the time window (24 h -> 10 min each)
MAX_HOURS = 168
# The name goes into the query as a quoted identifier. \w is Unicode-aware, so
# names like "lambda_wp_stromzähler" pass; quotes and backslashes do not.
_MEASUREMENT_RE = re.compile(r"[\w.\-]+")


def _nice_step(span: float) -> float:
    """Tick distance from the 1-2-2.5-5 series giving 2-4 intervals over span."""
    raw = span / 2
    magnitude = 10 ** math.floor(math.log10(raw))
    return next(m for m in (1, 2, 2.5, 5, 10) if m * magnitude >= raw) * magnitude


def _y_ticks(lo: float, hi: float) -> list[float]:
    """Round tick values enclosing [lo, hi]; a flat series still gets a range."""
    step = _nice_step(hi - lo) if hi > lo else 1.0
    first = math.floor(lo / step)
    last = max(math.ceil(hi / step), first + 1)
    return [round(i * step, 10) for i in range(first, last + 1)]


def _x_ticks(t0: float, t1: float, lang: str) -> list[dict[str, str]]:
    """Clock-aligned time labels in local time, at most four."""
    hours = (t1 - t0) / 3600
    step = next((s for s in (1, 2, 3, 6, 12, 24, 48) if hours / s <= 4), 48)
    fmt = "%H:%M" if step < 24 else ("%d.%m." if lang == "de" else "%m-%d")
    tick = datetime.fromtimestamp(t0).replace(hour=0, minute=0, second=0, microsecond=0)
    ticks = []
    while tick.timestamp() < t1:
        x = (tick.timestamp() - t0) / (t1 - t0)
        if 0.04 <= x <= 0.96:  # keep labels clear of the plot edges
            ticks.append({"left": f"{x * 100:.2f}", "label": tick.strftime(fmt)})
        tick += timedelta(hours=step)
    return ticks


class GraphWidget:
    type = "graph"
    template = "widgets/graph.html"
    cache_ttl = 60
    config_schema = {
        "type": "object",
        "required": ["measurement"],
        "properties": {
            "base_url": {"type": "string", "title": "InfluxDB 1.x base URL",
                         "default": "http://localhost:8086"},
            "database": {"type": "string", "title": "Database", "default": "iobroker"},
            "measurement": {"type": "string", "title": "Measurement"},
            "title": {"type": "string", "title": "Title (empty = measurement name)"},
            "unit": {"type": "string", "title": "Unit (suffix, e.g. ° or  kW)"},
            "hours": {"type": "integer", "title": "Time span (hours)", "default": 24,
                      "minimum": 1, "maximum": MAX_HOURS},
            "scale": {"type": "number", "title": "Multiply values by (e.g. 0.001 for W → kW)",
                      "default": 1},
            "decimals": {"type": "integer", "title": "Decimals", "default": 1,
                         "minimum": 0, "maximum": 3},
        },
    }

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        # Config can arrive unvalidated (hand-edited JSON, layout API), so check here.
        measurement = str(cfg.get("measurement", ""))
        if not _MEASUREMENT_RE.fullmatch(measurement):
            raise WidgetError(f"graph: invalid measurement name {measurement!r}")
        try:
            hours = min(max(int(cfg.get("hours", 24)), 1), MAX_HOURS)
            scale = float(cfg.get("scale", 1))
            decimals = min(max(int(cfg.get("decimals", 1)), 0), 3)
        except (TypeError, ValueError) as exc:
            raise WidgetError(f"graph: {exc}") from exc
        lang = cfg.get("lang", "en")

        bucket = max(hours * 3600 // POINTS, 60)  # seconds
        # ioBroker logs on change: a value holds until the next one, hence fill(previous).
        # The second statement is the latest real reading: the headline value and
        # the age check. fill(previous) would otherwise extend a dead sensor's line.
        series, latest = await influx.query(
            cfg.get("base_url", "http://localhost:8086"), cfg.get("database", "iobroker"),
            f'SELECT mean("value") FROM "{measurement}" WHERE time > now() - {hours}h '
            f'GROUP BY time({bucket}s) fill(previous); SELECT last("value") FROM "{measurement}"',
        )
        if not latest:
            raise WidgetError(f"graph: no data for {measurement!r}")
        last_ts, last_value = latest[0]["values"][0]
        t1 = time.time()
        t0 = t1 - hours * 3600
        stale = influx.stale_note(last_ts, lang)
        # A reading that is still fresh counts up to now; a stale one ends where it was taken.
        line_end = last_ts if stale else t1
        # (x in 0..1, value); None where a bucket has no value.
        points = [
            (min(max((ts + bucket / 2 - t0) / (t1 - t0), 0.0), 1.0),
             None if v is None or ts > line_end else v * scale)
            for ts, v in (series[0]["values"] if series else [])
        ]
        values = [v for _, v in points if v is not None]
        if not values:
            raise WidgetError(f"graph: no data for {measurement!r} in the last {hours} h")

        ticks = _y_ticks(min(values), max(values))
        lo, hi = ticks[0], ticks[-1]

        def y(v: float) -> str:  # percent from the top of the plot
            return f"{(hi - v) / (hi - lo) * 100:.2f}"

        # Fewest decimals that show every tick exactly (0 / 2.5 / 5 needs one).
        tick_digits = next(d for d in range(11) if all(abs(round(t, d) - t) < 1e-9 for t in ticks))
        return {
            "title": cfg.get("title") or measurement,
            "now": influx.fmt(last_value * scale, decimals, lang) + str(cfg.get("unit", "")),
            "stale": stale,
            # One <line> per pair of neighbouring points; a gap in the data breaks the line.
            "segments": [
                {"x1": f"{xa * 100:.2f}", "y1": y(va), "x2": f"{xb * 100:.2f}", "y2": y(vb)}
                for (xa, va), (xb, vb) in zip(points, points[1:])
                if va is not None and vb is not None
            ],
            "y_ticks": [{"top": y(t), "label": influx.fmt(t, tick_digits, lang)} for t in ticks],
            "x_ticks": _x_ticks(t0, t1, lang),
        }
