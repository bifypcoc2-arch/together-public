from datetime import datetime, timedelta, timezone

from together.activity import sessions, totals
from together.geo import distance, membership

START = datetime(2026, 12, 1, tzinfo=timezone.utc)

def event(index, seconds, kind, app, device="iphone"):
    return {"id": str(index), "occurred": START + timedelta(seconds=seconds),
            "event": kind, "app_name": app, "device": device}

def test_reorders_events_and_keeps_interrupted_sessions_estimated():
    data = [
        event(3, 10, "app_opened", "Safari"),
        event(1, 0, "app_opened", "Telegram"),
        event(2, 1, "app_opened", "Telegram"),
        event(5, 65, "app_closed", "Safari"),
        event(4, 11, "app_closed", "Telegram"),
    ]
    rows = sessions(data, START, START + timedelta(hours=1))
    assert [(row["app"], row["seconds"], row["estimated_end"]) for row in rows] == [
        ("Safari", 55, False), ("Telegram", 10, True),
    ]

def test_no_duration_for_unknown_close_or_six_hour_gap():
    data = [
        event(1, 0, "app_closed", "Maps"),
        event(2, 30, "app_opened", "Games"),
        event(3, 21600, "app_closed", "Games"),
    ]
    rows = sessions(data, START, START + timedelta(days=1))
    assert len(rows) == 1
    assert rows[0]["seconds"] is None
    assert totals(rows) == []

def test_range_clips_session_without_guessing_other_activity():
    data = [event(1, 0, "app_opened", "Safari"), event(2, 50, "app_closed", "Safari")]
    rows = sessions(data, START + timedelta(seconds=20), START + timedelta(seconds=40))
    assert totals(rows) == [{"app": "Safari", "seconds": 20}]

def test_uncertain_zone_transition_is_ignored():
    assert 77 < distance(52.23, 21.01, 52.23, 21.0112) < 90
    assert membership(10, 100, 25) is True
    assert membership(120, 100, 45) is None
    assert membership(200, 100, 45) is False
    assert membership(10, 100, None) is None
