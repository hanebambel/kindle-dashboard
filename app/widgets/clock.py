from datetime import datetime
from typing import Any


_WEEKDAYS_DE = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"]
_MONTHS_DE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August",
              "September", "Oktober", "November", "Dezember"]


class ClockWidget:
    type = "clock"
    template = "widgets/clock.html"
    cache_ttl = 0
    config_schema = {
        "type": "object",
        "properties": {
            "format": {
                "type": "string",
                "title": "Time format",
                "default": "HH:mm",
            },
        },
    }

    async def fetch(self, cfg: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now()
        fmt = cfg.get("format", "HH:mm")
        # Translate human format to strftime
        strftime_fmt = (
            fmt.replace("HH", "%H")
            .replace("mm", "%M")
            .replace("ss", "%S")
        )
        return {
            "time": now.strftime(strftime_fmt),
            # Lookup tables, not locale.setlocale(): de_DE may not exist on the Pi.
            "date": f"{_WEEKDAYS_DE[now.weekday()]}, {now.day}. {_MONTHS_DE[now.month - 1]}"
                    if cfg.get("lang") == "de" else now.strftime("%Y-%m-%d"),
        }
