from datetime import datetime, timezone, timedelta
from unittest.mock import MagicMock, patch

import pytest
from freezegun import freeze_time

from app.widgets.calendar import ICloudCalendarWidget
from app.widgets.base import WidgetError
from app.secrets import SecretsStore


@pytest.mark.asyncio
async def test_calendar_fetch_returns_upcoming_events(tmp_path) -> None:
    secrets = SecretsStore(tmp_path / "s.json")
    now = datetime(2026, 5, 20, 9, 0, tzinfo=timezone.utc)

    fake_cal = MagicMock()
    e1_inst = MagicMock(); e1_inst.summary.value = "Standup"
    e1_inst.dtstart.value = now + timedelta(hours=1)
    e2_inst = MagicMock(); e2_inst.summary.value = "Lunch"
    e2_inst.dtstart.value = now + timedelta(hours=4)
    ev1 = MagicMock(); ev1.icalendar_instance.vevent_list = [e1_inst]
    ev2 = MagicMock(); ev2.icalendar_instance.vevent_list = [e2_inst]
    fake_cal.search.return_value = [ev1, ev2]

    fake_principal = MagicMock()
    fake_principal.calendar.return_value = fake_cal
    fake_client = MagicMock()
    fake_client.principal.return_value = fake_principal

    with freeze_time(now), \
         patch("app.widgets.calendar.caldav.DAVClient", return_value=fake_client):
        widget = ICloudCalendarWidget(secrets=secrets)
        ctx = await widget.fetch({
            "username": "user@icloud.com",
            "password": "plain-pw",
            "calendar_name": "Home",
            "max_events": 5,
        })

    assert len(ctx["events"]) == 2
    assert ctx["events"][0]["summary"] == "Standup"
    assert ctx["events"][0]["date_label"] == "Wed 20.05."
    # Times are shown in the display's local time zone, whatever zone the server sent.
    assert ctx["events"][0]["time_label"] == (now + timedelta(hours=1)).astimezone().strftime("%H:%M")
    assert ctx["header"] == "Upcoming"


@pytest.mark.asyncio
async def test_calendar_fetch_supports_german_date_time_format(tmp_path) -> None:
    secrets = SecretsStore(tmp_path / "s.json")
    now = datetime(2026, 5, 20, 9, 0, tzinfo=timezone.utc)

    fake_cal = MagicMock()
    event_instance = MagicMock()
    event_instance.summary.value = "Arzttermin"
    event_instance.dtstart.value = now + timedelta(hours=2)
    event = MagicMock()
    event.icalendar_instance.vevent_list = [event_instance]
    fake_cal.search.return_value = [event]

    fake_principal = MagicMock()
    fake_principal.calendar.return_value = fake_cal
    fake_client = MagicMock()
    fake_client.principal.return_value = fake_principal

    with freeze_time(now), \
         patch("app.widgets.calendar.caldav.DAVClient", return_value=fake_client):
        widget = ICloudCalendarWidget(secrets=secrets)
        ctx = await widget.fetch({
            "username": "user@icloud.com",
            "password": "plain-pw",
            "calendar_name": "Home",
            "max_events": 5,
            "date_time_format": "german",
        })

    assert ctx["events"][0]["date_label"] == "Mi 20.05."
    assert ctx["events"][0]["time_label"] == (now + timedelta(hours=2)).astimezone().strftime("%H:%M Uhr")
    assert ctx["header"] == "Termine"


@pytest.mark.asyncio
async def test_calendar_fetch_raises_on_connection_error(tmp_path) -> None:
    secrets = SecretsStore(tmp_path / "s.json")
    with patch("app.widgets.calendar.caldav.DAVClient", side_effect=ConnectionError("boom")):
        widget = ICloudCalendarWidget(secrets=secrets)
        with pytest.raises(WidgetError):
            await widget.fetch({
                "username": "u", "password": "p", "calendar_name": "C", "max_events": 5,
            })


@pytest.mark.asyncio
async def test_calendar_agenda_fields_group_events_by_day(tmp_path) -> None:
    from datetime import date

    def vevent(summary, start):
        inst = MagicMock(); inst.summary.value = summary; inst.dtstart.value = start
        ev = MagicMock(); ev.icalendar_instance.vevent_list = [inst]
        return ev

    fake_cal = MagicMock()
    fake_cal.search.return_value = [
        vevent("Dentist", datetime(2026, 12, 21, 9, 0)),          # tomorrow, local time
        vevent("Holidays", date(2026, 12, 18)),                   # started two days ago, still running
        vevent("Bins", date(2026, 12, 20)),                       # today, all day
        vevent("Parents' evening", datetime(2026, 12, 20, 18, 30)),
        vevent("Museum", datetime(2027, 1, 16, 15, 0)),
    ]
    fake_client = MagicMock()
    fake_client.principal.return_value.calendar.return_value = fake_cal
    with freeze_time("2026-12-20 08:00:00"), \
         patch("app.widgets.calendar.caldav.DAVClient", return_value=fake_client):
        ctx = await ICloudCalendarWidget(secrets=SecretsStore(tmp_path / "s.json")).fetch({
            "username": "u", "password": "p", "calendar_name": "C", "max_events": 6, "lang": "de",
        })
    rows = [(e["summary"], e["day_number"], e["day_name"], e["time"], e["relative"], e["today"], e["new_day"])
            for e in ctx["events"]]
    assert rows == [
        ("Holidays", "20", "So · Dez", "", "heute", True, True),   # shown under today, not the 18th
        ("Bins", "20", "So · Dez", "", "heute", True, False),
        ("Parents' evening", "20", "So · Dez", "18:30 Uhr", "heute", True, False),
        ("Dentist", "21", "Mo · Dez", "09:00 Uhr", "morgen", False, True),
        ("Museum", "16", "Sa · Jan", "15:00 Uhr", "in 27 Tagen", False, True),
    ]


def test_calendar_metadata() -> None:
    widget = ICloudCalendarWidget(secrets=None)
    assert widget.type == "calendar"
    assert "username" in widget.config_schema["properties"]
    assert "date_time_format" in widget.config_schema["properties"]


def test_sort_key_orders_across_offsets_and_all_day() -> None:
    from datetime import date
    from app.widgets.calendar import _sort_key

    berlin_10 = datetime(2026, 5, 20, 10, 0, tzinfo=timezone(timedelta(hours=2)))  # 08:00 UTC
    utc_09 = datetime(2026, 5, 20, 9, 0, tzinfo=timezone.utc)
    starts = [utc_09, berlin_10, date(2026, 5, 21)]
    assert sorted(starts, key=_sort_key) == [berlin_10, utc_09, date(2026, 5, 21)]
