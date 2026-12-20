"""Shared helpers for widgets that read ioBroker data from an InfluxDB 1.x."""
import time
from datetime import datetime
from typing import Any

import httpx

from app.widgets.base import WidgetError


# ioBroker logs on change, so a value can legitimately be minutes old. Older
# than this and the tile says so instead of passing it off as current.
STALE_AFTER = 3600  # seconds


async def query(base_url: str, database: str, q: str) -> list[list[dict[str, Any]]]:
    """Run InfluxQL (one or more ';'-separated statements) and return one list
    of series per statement, timestamps in epoch seconds. An empty list means
    that statement matched no data."""
    params = {"db": database, "epoch": "s", "q": q}
    try:
        async with httpx.AsyncClient(base_url=base_url, timeout=5.0) as client:
            resp = await client.get("/query", params=params)
            resp.raise_for_status()
            results = resp.json()["results"]
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        raise WidgetError(f"influx query failed: {type(exc).__name__}: {exc}") from exc
    for result in results:
        if "error" in result:
            raise WidgetError(f"influx: {result['error']}")
    return [result.get("series", []) for result in results]


def stale_note(newest: float, lang: str = "en") -> str | None:
    """'Stand 16.12. 13:30' if the newest reading is older than STALE_AFTER, else None."""
    if time.time() - newest <= STALE_AFTER:
        return None
    word = "Stand" if lang == "de" else "as of"
    return f"{word} {datetime.fromtimestamp(newest).strftime('%d.%m. %H:%M')}"


def fmt(value: float | None, digits: int, lang: str = "en") -> str:
    """Fixed-point number, decimal comma in German; an en dash if missing."""
    if value is None:
        return "–"
    text = f"{value:.{digits}f}"
    return text.replace(".", ",") if lang == "de" else text
