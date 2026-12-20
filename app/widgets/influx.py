"""Shared helpers for widgets that read ioBroker data from an InfluxDB 1.x."""
from typing import Any

import httpx

from app.widgets.base import WidgetError


async def query(base_url: str, database: str, q: str) -> list[dict[str, Any]]:
    """Run one InfluxQL statement and return its series (timestamps in epoch
    seconds). An empty list means the query matched no data."""
    params = {"db": database, "epoch": "s", "q": q}
    try:
        async with httpx.AsyncClient(base_url=base_url, timeout=5.0) as client:
            resp = await client.get("/query", params=params)
            resp.raise_for_status()
            result = resp.json()["results"][0]
    except (httpx.HTTPError, ValueError, KeyError, IndexError) as exc:
        raise WidgetError(f"influx query failed: {type(exc).__name__}: {exc}") from exc
    if "error" in result:
        raise WidgetError(f"influx: {result['error']}")
    return result.get("series", [])


def fmt(value: float | None, digits: int, lang: str = "en") -> str:
    """Fixed-point number, decimal comma in German; an en dash if missing."""
    if value is None:
        return "–"
    text = f"{value:.{digits}f}"
    return text.replace(".", ",") if lang == "de" else text
