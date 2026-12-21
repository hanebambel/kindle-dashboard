from datetime import date, datetime
from pathlib import Path
from typing import Any

import httpx

from app.widgets.base import WidgetError
from app.widgets.calendar import WEEKDAY_LABELS


# WMO weather code -> (English, German) label.
WEATHER_CODES = {
    0: ("Clear", "Klar"), 1: ("Mainly clear", "Überwiegend klar"),
    2: ("Partly cloudy", "Teils bewölkt"), 3: ("Overcast", "Bedeckt"),
    45: ("Fog", "Nebel"), 48: ("Rime fog", "Reifnebel"),
    51: ("Light drizzle", "Leichter Nieselregen"), 53: ("Drizzle", "Nieselregen"),
    55: ("Heavy drizzle", "Starker Nieselregen"),
    56: ("Freezing drizzle", "Gefrierender Nieselregen"),
    57: ("Heavy freezing drizzle", "Starker gefrierender Nieselregen"),
    61: ("Light rain", "Leichter Regen"), 63: ("Rain", "Regen"), 65: ("Heavy rain", "Starker Regen"),
    66: ("Freezing rain", "Gefrierender Regen"), 67: ("Heavy freezing rain", "Starker gefrierender Regen"),
    71: ("Light snow", "Leichter Schneefall"), 73: ("Snow", "Schneefall"),
    75: ("Heavy snow", "Starker Schneefall"), 77: ("Snow grains", "Schneegriesel"),
    80: ("Showers", "Schauer"), 81: ("Heavy showers", "Starke Schauer"),
    82: ("Violent showers", "Heftige Schauer"),
    85: ("Snow showers", "Schneeschauer"), 86: ("Heavy snow showers", "Starke Schneeschauer"),
    95: ("Thunderstorm", "Gewitter"),
    96: ("Thunderstorm with hail", "Gewitter mit Hagel"),
    99: ("Thunderstorm with heavy hail", "Gewitter mit starkem Hagel"),
}
_WEEKDAYS_DE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]


def _label(code: int, lang: str) -> str:
    return WEATHER_CODES.get(code, ("?", "?"))[lang == "de"]


def _day_label(iso_date: str, lang: str) -> str:
    """'2026-12-20' -> '12-20', or 'So 20.' in German (short enough not to wrap when zoomed)."""
    if lang != "de":
        return iso_date[5:]
    d = date.fromisoformat(iso_date)
    return f"{_WEEKDAYS_DE[d.weekday()]} {d.day}."

SUN_LABELS = {
    "en": {"sunrise": "Sunrise", "sunset": "Sunset", "length": "Day length"},
    # Short words: the block must fit beside the longest weather label in a full-width tile.
    "de": {"sunrise": "Aufgang", "sunset": "Untergang", "length": "Tageslänge"},
}


def _hm(seconds: float) -> tuple[int, int]:
    """A day length in seconds as (hours, minutes), rounded to the minute.
    The weather tile and the daylight chart both use it, so they agree on today."""
    return divmod(round(seconds / 60), 60)


def _sun_times(sunrise: str | None, sunset: str | None) -> tuple[datetime, datetime] | None:
    """A day's sunrise and sunset. The API gives them as local time of the place
    ('2026-12-21T08:01'). None if there is no such pair: the fields are missing,
    or the sun does not rise or set that day (the API then sends 00:00 for both)."""
    try:
        up, down = datetime.fromisoformat(sunrise), datetime.fromisoformat(sunset)
    except (TypeError, ValueError):
        return None
    return (up, down) if up < down else None


def _sun(sunrise: str | None, sunset: str | None, length: float | None, lang: str) -> dict[str, str] | None:
    """Today's sunrise, sunset and day length; None without such a pair (see _sun_times)."""
    times = _sun_times(sunrise, sunset)
    if times is None:
        return None
    up, down = times
    # The API's daylight_duration in seconds, as in the daylight chart. The two
    # times are rounded to the minute, so their difference can be a minute off.
    hours, minutes = _hm(length if length is not None else (down - up).total_seconds())
    return {"sunrise": f"{up:%H:%M}", "sunset": f"{down:%H:%M}", "length": f"{hours} h {minutes:02d} min",
            **{f"{key}_label": label for key, label in SUN_LABELS.get(lang, SUN_LABELS["en"]).items()}}


# Open-Meteo weather code → Lucide icon name. Codes not listed
# fall back to "cloud" via _icon_name_for_code below.
_ICON_NAMES: dict[int, str] = {
    0: "sun", 1: "sun",
    2: "cloud-sun",
    3: "cloud",
    45: "cloud-fog", 48: "cloud-fog",
    51: "cloud-drizzle", 53: "cloud-drizzle", 55: "cloud-drizzle",
    56: "cloud-drizzle", 57: "cloud-drizzle",
    61: "cloud-rain", 63: "cloud-rain", 65: "cloud-rain", 66: "cloud-rain", 67: "cloud-rain",
    71: "cloud-snow", 73: "cloud-snow", 75: "cloud-snow", 77: "cloud-snow",
    80: "cloud-rain-wind", 81: "cloud-rain-wind", 82: "cloud-rain-wind",
    85: "cloud-snow", 86: "cloud-snow",
    95: "cloud-lightning", 96: "cloud-lightning", 99: "cloud-lightning",
}


def _icon_name_for_code(code: int) -> str:
    return _ICON_NAMES.get(code, "cloud")


_ICONS_DIR = Path(__file__).resolve().parent.parent / "static" / "icons" / "weather"
_ICON_SVG_CACHE: dict[str, str] = {}


def _load_icon_svg(name: str) -> str:
    """Return the inline SVG markup for the named icon. Cached in-process."""
    cached = _ICON_SVG_CACHE.get(name)
    if cached is not None:
        return cached
    svg = (_ICONS_DIR / f"{name}.svg").read_text(encoding="utf-8")
    _ICON_SVG_CACHE[name] = svg
    return svg


_GEOCODE_BASE_URL = "https://geocoding-api.open-meteo.com"
_GEOCODE_CACHE: dict[str, tuple[float, float]] = {}


async def _geocode(name: str) -> tuple[float, float]:
    """Resolve a town name to (latitude, longitude) using Open-Meteo's
    geocoding API. Results are cached in-process by normalized name."""
    key = name.strip().lower()
    cached = _GEOCODE_CACHE.get(key)
    if cached is not None:
        return cached
    try:
        async with httpx.AsyncClient(base_url=_GEOCODE_BASE_URL, timeout=5.0) as client:
            resp = await client.get(
                "/v1/search",
                params={"name": name, "count": 1, "language": "en", "format": "json"},
            )
            resp.raise_for_status()
            data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise WidgetError(f"weather geocode failed: {exc}") from exc

    results = data.get("results") or []
    if not results:
        raise WidgetError(f"weather: could not find location {name!r}")
    top = results[0]
    coords = (float(top["latitude"]), float(top["longitude"]))
    _GEOCODE_CACHE[key] = coords
    return coords


class WeatherWidget:
    type = "weather"
    template = "widgets/weather.html"
    cache_ttl = 600
    config_schema = {
        "type": "object",
        "properties": {
            "location": {"type": "string", "title": "Location (town name)"},
            "lat": {"type": "number", "title": "Latitude"},
            "lon": {"type": "number", "title": "Longitude"},
            # For a place the town search does not know: set it up by latitude and
            # longitude and name it here.
            "place": {"type": "string", "title": "Name shown in the tile (default: the town name)"},
            "days": {"type": "integer", "title": "Forecast days", "default": 3, "minimum": 1, "maximum": 7},
        },
    }

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        lat, lon = await self._resolve_coords(cfg)
        days = int(cfg.get("days", 3))
        lang = cfg.get("lang", "en")
        params = {
            "latitude": lat,
            "longitude": lon,
            "current": "temperature_2m,weather_code",
            "daily": "temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,daylight_duration",
            "forecast_days": days,
            "timezone": "auto",
        }
        try:
            async with httpx.AsyncClient(base_url="https://api.open-meteo.com", timeout=5.0) as client:
                resp = await client.get("/v1/forecast", params=params)
                resp.raise_for_status()
                data = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise WidgetError(f"weather fetch failed: {exc}") from exc

        current = data["current"]
        daily = data["daily"]
        current_code = current["weather_code"]
        return {
            # As typed in the config, never the geocoder's spelling ("Munich").
            "place": (cfg.get("place") or "").strip() or (cfg.get("location") or "").strip() or None,
            "current_temp": round(current["temperature_2m"]),
            "current_label": _label(current_code, lang),
            "current_icon_svg": _load_icon_svg(_icon_name_for_code(current_code)),
            # Index 0 is today at the place ("timezone": "auto").
            "sun": _sun(*((daily.get(key) or [None])[0] for key in ("sunrise", "sunset", "daylight_duration")), lang),
            "forecast": [
                {
                    "date": daily["time"][i],
                    "date_label": _day_label(daily["time"][i], lang),
                    "max": round(daily["temperature_2m_max"][i]),
                    "min": round(daily["temperature_2m_min"][i]),
                    "label": _label(daily["weather_code"][i], lang),
                    "icon_svg": _load_icon_svg(
                        _icon_name_for_code(daily["weather_code"][i])
                    ),
                }
                for i in range(len(daily["time"]))
            ],
        }

    @staticmethod
    async def _resolve_coords(cfg: dict[str, Any]) -> tuple[float, float]:
        location = cfg.get("location")
        if isinstance(location, str) and location.strip():
            return await _geocode(location)
        lat, lon = cfg.get("lat"), cfg.get("lon")
        if lat is not None and lon is not None:
            return float(lat), float(lon)
        raise WidgetError("weather: location or lat/lon required")


DAYLIGHT_LABELS = {
    # "today" as in the heat-pump week, so today reads the same in both tiles.
    "en": {"title": "Day length · 7 days", "by": "by", "today": "Today"},
    "de": {"title": "Tageslänge · 7 Tage", "by": "bis", "today": "Heute"},
}
DAYLIGHT_DAYS = 7  # bars, today first; the heat-pump week's layout has seven slots
# Day lengths within a week differ by seconds to minutes, so bars from zero would
# all look the same. The bars span the week's range instead and every bar carries
# its value as a label: the shortest day is DAYLIGHT_FLOOR % tall, a day
# DAYLIGHT_MIN_SPAN longer 100 % (the longest day, if the week changes more).
DAYLIGHT_FLOOR = 35  # percent
DAYLIGHT_MIN_SPAN = 600  # seconds; a week that barely changes stays nearly flat


class DaylightWidget:
    """Day length of today and the next six days at the place, as bars."""
    type = "daylight"
    template = "widgets/daylight.html"
    cache_ttl = 600
    config_schema = {
        "type": "object",
        "properties": {k: WeatherWidget.config_schema["properties"][k] for k in ("location", "lat", "lon")},
    }

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        lat, lon = await WeatherWidget._resolve_coords(cfg)
        params = {"latitude": lat, "longitude": lon, "daily": "daylight_duration,sunrise,sunset",
                  "forecast_days": DAYLIGHT_DAYS, "timezone": "auto"}
        try:
            async with httpx.AsyncClient(base_url="https://api.open-meteo.com", timeout=5.0) as client:
                resp = await client.get("/v1/forecast", params=params)
                resp.raise_for_status()
                data = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise WidgetError(f"daylight fetch failed: {exc}") from exc
        try:
            # Local dates of the place ("timezone": "auto"); index 0 is today there.
            dates = [date.fromisoformat(d) for d in data["daily"]["time"]]
            seconds = data["daily"]["daylight_duration"]
            known = [s for s in seconds if s is not None]
            low, high = min(known), max(known)
        except (KeyError, TypeError, ValueError) as exc:
            raise WidgetError(f"daylight: no day lengths in the answer ({exc!r})") from exc
        # (sunrise, sunset) per day, None where the answer has no valid pair: that
        # day shows no times, its bar stays. The bars come from daylight_duration.
        daily = data["daily"]
        sun = [_sun_times(*pair) for pair in zip(daily.get("sunrise") or [], daily.get("sunset") or [])]
        sun += [None] * (len(dates) - len(sun))
        lang = cfg.get("lang", "en")
        labels = DAYLIGHT_LABELS.get(lang, DAYLIGHT_LABELS["en"])
        weekdays = WEEKDAY_LABELS["german" if lang == "de" else "default"]
        span = max(high - low, DAYLIGHT_MIN_SPAN)
        change = None
        if seconds[0] is not None and seconds[-1] is not None:
            minutes = round((seconds[-1] - seconds[0]) / 60)
            sign = "+" if minutes > 0 else "\u2212" if minutes < 0 else "±"
            change = f"{sign}{abs(minutes)} min {labels['by']} {weekdays[dates[-1].weekday()]}"
        return {
            "title": labels["title"],
            "change": change,
            "bars": [
                {"left": f"{i / DAYLIGHT_DAYS * 100:.2f}",
                 # A day without a value gets no bar.
                 "height": None if s is None else f"{DAYLIGHT_FLOOR + (100 - DAYLIGHT_FLOOR) * (s - low) / span:.2f}",
                 "value": "–" if s is None else "%d:%02d" % _hm(s),
                 "day": labels["today"] if i == 0 else weekdays[d.weekday()],
                 "sun": None if times is None else [f"{t:%H:%M}" for t in times],
                 "today": i == 0}
                for i, (d, s, times) in enumerate(zip(dates, seconds, sun))
            ],
        }
