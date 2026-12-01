from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta
from typing import Any

MAX_SESSION = timedelta(hours=4)

def sessions(events: list[dict[str, Any]], start: datetime, end: datetime) -> list[dict[str, Any]]:
    """Project immutable events ordered by occurrence. Inferred ends are flagged."""
    active: dict[str, dict[str, Any]] = {}
    output: list[dict[str, Any]] = []

    def append(opened: dict, closed: datetime | None, estimate: bool) -> None:
        opened_at = opened["occurred"]
        if opened_at >= end or (closed is not None and closed <= start):
            return
        if closed is not None and closed - opened_at > MAX_SESSION:
            closed = None
            estimate = True
        seconds = None if closed is None else int((min(closed, end) - max(opened_at, start)).total_seconds())
        if seconds is not None and seconds <= 0:
            return
        if closed is None and opened_at < start:
            return
        output.append({"app": opened["app_name"], "start": opened_at, "end": closed,
                       "seconds": seconds, "estimated_end": estimate})

    for event in sorted(events, key=lambda row: (row["occurred"], row["event"] != "app_closed", row["id"])):
        key = str(event["device"])
        current = active.get(key)
        kind = event["event"]
        if kind == "sharing_paused" or (kind == "activity_updated" and not event["app_name"]):
            for opened in active.values():
                append(opened, None, True)
            active.clear()
        elif kind == "app_opened":
            if current and current["app_name"] == event["app_name"]:
                if event["occurred"] - current["occurred"] <= timedelta(seconds=2):
                    continue
                append(active.pop(key), None, True)
            elif current:
                append(active.pop(key), event["occurred"], True)
            active[key] = event
        elif kind == "app_closed" and current and current["app_name"] == event["app_name"]:
            append(active.pop(key), event["occurred"], False)
    for remaining in active.values():
        append(remaining, None, True)
    return sorted(output, key=lambda item: item["start"], reverse=True)

def totals(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    counts: defaultdict[str, int] = defaultdict(int)
    for row in rows:
        if row["seconds"] is not None:
            counts[row["app"]] += row["seconds"]
    return [{"app": app, "seconds": seconds} for app, seconds in
            sorted(counts.items(), key=lambda item: (-item[1], item[0]))]
