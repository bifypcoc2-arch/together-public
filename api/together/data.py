from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from .access import visible
from .config import now, seal, unseal
from .geo import distance, membership

STALE_AFTER = timedelta(hours=2)

def unpack(row: dict) -> dict:
    return {**unseal(row["payload"]), "id": row["id"], "device": row["device"],
            "occurred": row["occurred"], "received": row["received"], "category": row["category"]}

def observations(conn, owner: dict, link: dict | None, partner: bool, category: str,
                 start: datetime | None = None, end: datetime | None = None, limit: int = 10000) -> list[dict]:
    settings = owner["settings"]
    threshold = now() - timedelta(days=settings["retention"])
    args: list[Any] = [owner["id"], category]
    clauses = ["owner=%s", "category=%s"]
    if partner:
        permission = "location" if category == "zone" else category
        if link is None or (permission != "control" and not visible(settings, permission)):
            return []
        threshold = max(threshold, link["created"])
        if since := settings.get("consented", {}).get(permission):
            threshold = max(threshold, datetime.fromisoformat(since))
        clauses.append("pair_id=%s")
        args.append(link["id"])
    clauses.extend(["occurred>=%s", "occurred<%s"])
    args.extend([max(threshold, start or threshold), end or (now() + timedelta(minutes=5)), limit])
    query = "SELECT * FROM observations WHERE " + " AND ".join(clauses) + " ORDER BY occurred DESC, received DESC, id LIMIT %s"
    return [unpack(row) for row in conn.execute(query, args).fetchall()]

def notify(conn, link: dict | None, uid: UUID, category: str, kind: str) -> None:
    if link:
        conn.execute("INSERT INTO outbox(pair_id,owner,category,kind) VALUES (%s,%s,%s,%s)",
                     (link["id"], uid, category, kind))

def zones_for(conn, owner: UUID) -> list[dict]:
    rows = conn.execute("SELECT * FROM zones WHERE owner=%s ORDER BY id", (owner,)).fetchall()
    return [{"id": row["id"], **unseal(row["payload"])} for row in rows]

def update_zones(conn, owner: UUID, link: dict, point: dict, stamp: datetime) -> None:
    if now() - stamp > timedelta(minutes=15):
        return
    for zone in zones_for(conn, owner):
        old = conn.execute("SELECT * FROM zone_states WHERE zone=%s", (zone["id"],)).fetchone()
        if old and stamp <= old["observed"]:
            continue
        meters = distance(zone["latitude"], zone["longitude"], point["latitude"], point["longitude"])
        state = membership(meters, zone["radius"], point.get("accuracy"))
        if state is None:
            continue
        if old and old["inside"] != state:
            kind = "zone_enter" if state else "zone_exit"
            conn.execute("""INSERT INTO observations(owner,device,pair_id,id,category,occurred,payload)
                VALUES (%s,%s,%s,%s,'zone',%s,%s)""", (owner, owner, link["id"], str(uuid4()), stamp,
                seal({"event": kind, "app_name": None, "label": zone["name"]})))
            notify(conn, link, owner, "location", kind)
        conn.execute("""INSERT INTO zone_states VALUES (%s,%s,%s)
            ON CONFLICT(zone) DO UPDATE SET inside=EXCLUDED.inside, observed=EXCLUDED.observed""",
                     (zone["id"], state, stamp))
