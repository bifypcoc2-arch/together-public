from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import secrets
import string
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from psycopg.types.json import Jsonb
from starlette.concurrency import run_in_threadpool
from starlette.requests import HTTPConnection

from . import schemas as s
from .access import (ALLOWED, Access, claims, defaults, fail, finish_login, issue_login,
                     limited, pair, password_login, require_owner, send_code, session_user, subject, tokens, unpair, visible)
from .activity import sessions, totals
from .config import OWNER_EMAIL, PARTNER_EMAIL, PUBLIC_URL, digest, lock, now, pool, redis, seal
from .data import notify, observations, update_zones, zones_for

logger = logging.getLogger(__name__)
PASSWORD_AUTH = os.getenv('AUTH_MODE', 'password') == 'password'

@asynccontextmanager
async def lifespan(_: FastAPI):
    await run_in_threadpool(pool.open, wait=True)
    worker = None
    if os.getenv("RUN_WORKER_IN_API") == "1":
        from .worker import serve
        worker = asyncio.create_task(serve())
    try:
        yield
    finally:
        if worker:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
        await redis.aclose()
        await run_in_threadpool(pool.close)

async def rate(request: HTTPConnection):
    peer = request.client.host if request.client else "unknown"
    await limited(f"ip:{peer}", 600, 60)

app = FastAPI(title="Together", version="1.0.0", lifespan=lifespan, dependencies=[Depends(rate)])

@app.middleware("http")
async def privacy_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    if 200 <= response.status_code < 300 and request.method != "GET" and request.url.path in {
        "/me", "/me/status", "/pair", "/pair/accept", "/auth/logout", "/auth/logout-all"
    }:
        await signal()
    return response

async def signal() -> None:
    try:
        await redis.publish("together:changes", "changed")
    except Exception:
        logger.warning("Change signal unavailable")

@app.get("/health")
def health():
    with pool.connection() as conn:
        conn.execute("SELECT 1")
    return {"ok": True}

@app.post("/auth/code", status_code=202)
async def code(body: s.Email):
    if PASSWORD_AUTH:
        fail(404, 'password_login_required')
    email = str(body.email).lower()
    await limited(f"mail:{digest('email', email)}", 3, 600)
    otp = await run_in_threadpool(issue_login, email)
    if otp:
        try:
            await run_in_threadpool(send_code, email, otp)
        except Exception:
            logger.warning("SMTP delivery failed")
            fail(503, "mail_unavailable")
    return {"ok": True}

@app.post("/auth/verify", response_model=s.TokenPair)
async def verify(body: s.Login):
    if PASSWORD_AUTH:
        fail(404, 'password_login_required')
    email = str(body.email).lower()
    await limited(f"try:{digest('email', email)}", 12, 600)
    result = await run_in_threadpool(finish_login, email, body.code)
    if not result:
        fail(401, "invalid_code")
    return result

@app.post('/auth/login', response_model=s.TokenPair)
async def login(body: s.PasswordLogin, request: Request):
    if not PASSWORD_AUTH:
        fail(404, 'email_login_required')
    peer = request.client.host if request.client else 'unknown'
    await limited(f'password-ip:{digest("ip", peer)}', 12, 60)
    await limited(f'password:{digest("username", body.username.lower())}', 10, 600)
    return await run_in_threadpool(password_login, body.username, body.password, body.device_secret)

@app.post("/auth/refresh", response_model=s.TokenPair)
def refresh(body: s.Refresh):
    with pool.connection() as conn:
        lock(conn)
        row = conn.execute("""SELECT s.*,u.email FROM sessions s JOIN users u ON u.id=s.user_id
            WHERE refresh=%s AND expires>now()""", (digest("refresh", body.refresh_token),)).fetchone()
        if not row or row["email"] not in ALLOWED:
            fail(401, "session_expired")
        if PASSWORD_AUTH:
            account = conn.execute('SELECT device_binding FROM password_accounts WHERE user_id=%s', (row['user_id'],)).fetchone()
            if not account or not body.device_secret or not account['device_binding'] or not secrets.compare_digest(
                account['device_binding'], digest('installation', body.device_secret)
            ):
                fail(401, 'session_expired')
        secret = secrets.token_urlsafe(48)
        conn.execute("UPDATE sessions SET refresh=%s WHERE id=%s", (digest("refresh", secret), row["id"]))
        return tokens(row["user_id"], row["id"], secret)

@app.get("/me")
def me(access: Access):
    conn, user = access
    link = pair(conn, user["id"])
    account = conn.execute('SELECT username FROM password_accounts WHERE user_id=%s', (user['id'],)).fetchone()
    settings = {key: v for key, v in user["settings"].items() if key not in {"consented", "resumed_at"}}
    return {"id": user["id"], "name": user["name"], "email": user["email"], "username": account['username'] if account else None, "settings": settings, "paired": bool(link), "role": "owner" if user["email"] == OWNER_EMAIL else "partner"}

@app.patch("/me")
def settings(body: s.Settings, access: Access):
    conn, user = access
    current = user["settings"]
    update = body.model_dump(exclude_none=True)
    name = update.pop("name", user["name"])
    link = pair(conn, user["id"])
    share = update.pop("share", {})
    if share or "paused" in update or "open_alerts" in update:
        require_owner(user)
    if any(share.values()) and not link:
        fail(409, "not_paired")
    if link and share.get("activity") is False and current["share"]["activity"]:
        conn.execute("""INSERT INTO observations(owner,device,pair_id,id,category,occurred,payload)
            VALUES (%s,%s,%s,%s,'activity',now(),%s)""", (user["id"], user["id"], link["id"], str(uuid4()),
            seal({"event": "activity_updated", "app_name": None})))
    consented = current.get("consented", {})
    for category, allowed in share.items():
        if allowed and not current["share"][category]:
            consented[category] = now().isoformat()
    if link and "paused" in update and update["paused"] != current["paused"] and any(current["share"].values()):
        paused = update["paused"]
        conn.execute("""INSERT INTO observations(owner,device,pair_id,id,category,occurred,payload)
            VALUES (%s,%s,%s,%s,'control',now(),%s)""", (user["id"], user["id"], link["id"], str(uuid4()),
            seal({"event": "sharing_paused" if paused else "sharing_resumed", "app_name": None})))
        if not paused:
            update["resumed_at"] = now().isoformat()
        if paused:
            conn.execute("DELETE FROM outbox WHERE owner=%s", (user["id"],))
            notify(conn, link, user["id"], "control", "paused")
    for category, allowed in share.items():
        if not allowed:
            conn.execute("DELETE FROM outbox WHERE owner=%s AND category=%s", (user["id"], category))
    if update.get("open_alerts") is False:
        conn.execute("DELETE FROM outbox WHERE owner=%s AND kind='app_opened'", (user["id"],))
    if share.get("location") is False or "paused" in update:
        conn.execute("DELETE FROM zone_states WHERE zone IN (SELECT id FROM zones WHERE owner=%s)", (user["id"],))
    alerts = update.pop("alerts", {})
    new = {**current, **update, "share": current["share"] | share,
           "alerts": current["alerts"] | alerts, "consented": consented}
    conn.execute("UPDATE users SET name=%s,settings=%s WHERE id=%s", (name, Jsonb(new), user["id"]))
    if new["retention"] < current["retention"]:
        conn.execute("DELETE FROM observations WHERE owner=%s AND occurred<%s",
                     (user["id"], now() - timedelta(days=new["retention"])))
    return {"ok": True}

@app.post("/auth/logout", status_code=204)
def logout(access: Access):
    conn, user = access
    conn.execute("DELETE FROM sessions WHERE id=%s", (user["sid"],))

@app.post("/auth/logout-all", status_code=204)
def logout_all(access: Access):
    conn, user = access
    conn.execute("DELETE FROM sessions WHERE user_id=%s", (user["id"],))

@app.delete("/me", status_code=204)
def delete_me(access: Access):
    conn, user = access
    if link := pair(conn, user["id"]):
        unpair(conn, link)
    conn.execute("DELETE FROM login_codes WHERE email=%s", (user["email"],))
    conn.execute("DELETE FROM users WHERE id=%s", (user["id"],))

@app.post("/pair/invite")
def invite(access: Access):
    conn, user = access
    require_owner(user)
    if pair(conn, user["id"]):
        fail(409, "already_paired")
    code = "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(10))
    expires = now() + timedelta(minutes=10)
    conn.execute("""INSERT INTO invites VALUES (%s,%s,%s,%s)
        ON CONFLICT(creator) DO UPDATE SET digest=EXCLUDED.digest,expires=EXCLUDED.expires""",
                 (digest("invite", code), user["id"], PARTNER_EMAIL, expires))
    return {"code": code, "expires": expires, "url": f"{PUBLIC_URL}/join#{code}"}

@app.get("/join")
def join_page():
    # Fragment stays in the browser and is only passed to Together after user action.
    return Response("""<!doctype html><meta charset=utf-8><title>Together</title>
    <meta name=viewport content="width=device-width, initial-scale=1">
    <main style="font:1.2rem system-ui;max-width:28rem;margin:5rem auto;padding:1rem">
    <h1>Together</h1><p id="code"></p><a id="open" hidden>Open Together · Открыть Together</a></main>
    <script>const code=location.hash.slice(1);if(/^[A-Z0-9]{10}$/.test(code)){
    document.querySelector('#code').textContent=code;
    const link=document.querySelector('#open');link.href='together://join?code='+code;link.hidden=false;}</script>""",
        media_type="text/html", headers={"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"})

@app.post("/pair/accept")
def accept(body: s.InviteCode, access: Access):
    conn, user = access
    if user["email"] != PARTNER_EMAIL:
        fail(403, "partner_only")
    row = conn.execute("SELECT * FROM invites WHERE digest=%s AND recipient=%s AND expires>now()",
                       (digest("invite", body.code.upper()), user["email"])).fetchone()
    sender = conn.execute("SELECT email FROM users WHERE id=%s", (row["creator"],)).fetchone() if row else None
    if not row or not sender or sender["email"] != OWNER_EMAIL:
        fail(404, "invalid_invite")
    if pair(conn, user["id"]) or pair(conn, row["creator"]):
        fail(409, "already_paired")
    conn.execute("INSERT INTO pairs(id,a,b) VALUES (%s,%s,%s)", (uuid4(), row["creator"], user["id"]))
    conn.execute("DELETE FROM invites WHERE creator IN (%s,%s)", (row["creator"], user["id"]))
    return {"ok": True}

@app.delete("/pair", status_code=204)
def unlink(access: Access):
    conn, user = access
    if link := pair(conn, user["id"]):
        unpair(conn, link)

@app.post("/device")
def register_device(body: s.Device, access: Access):
    conn, user = access
    require_owner(user)
    if body.platform != "ios":
        fail(403, "ios_only")
    link = pair(conn, user["id"])
    if not link:
        fail(409, "not_paired")
    conn.execute("DELETE FROM devices WHERE session_id=%s", (user["sid"],))
    uid, token = uuid4(), secrets.token_urlsafe(48)
    conn.execute("INSERT INTO devices(id,owner,session_id,pair_id,token,platform) VALUES (%s,%s,%s,%s,%s,%s)",
                 (uid, user["id"], user["sid"], link["id"], digest("device", token), body.platform))
    return {"device_id": uid, "token": token}

@app.get("/device")
def current_device(access: Access):
    conn, user = access
    require_owner(user)
    row = conn.execute("SELECT id FROM devices WHERE session_id=%s AND pair_id IS NOT NULL", (user["sid"],)).fetchone()
    return {"device_id": row["id"] if row else None}

@app.get("/device/test")
def test_state(access: Access):
    conn, user = access
    row = conn.execute("""SELECT o.received FROM observations o JOIN devices d ON d.id=o.device
        WHERE d.session_id=%s AND o.category='test' ORDER BY o.received DESC LIMIT 1""", (user["sid"],)).fetchone()
    return {"received": row["received"] if row else None}

@app.put("/device/push", status_code=204)
def register_push(body: s.Push, access: Access):
    conn, user = access
    supported = {
        "ios": bool(os.getenv("APNS_KEY_FILE") or os.getenv("APNS_KEY_P8")),
        "android": bool(os.getenv("FCM_PROJECT") and (
            os.getenv("GOOGLE_APPLICATION_CREDENTIALS") or os.getenv("FCM_SERVICE_ACCOUNT_JSON"))),
    }
    if not supported[body.platform]:
        fail(503, "push_unavailable")
    key = digest("push", body.token)
    conn.execute("DELETE FROM push_tokens WHERE session_id=%s OR token_hash=%s", (user["sid"], key))
    conn.execute("INSERT INTO push_tokens VALUES (%s,%s,%s,%s)", (key, user["sid"], body.platform, seal({"token": body.token, "locale": body.locale})))

def store_event(token: str, category: str, stamp: datetime, payload: dict) -> bool:
    if len(token) != 64:
        fail(401, "invalid_device")
    with pool.connection() as conn:
        lock(conn)
        owner = conn.execute("""SELECT u.*, d.id AS device, d.created AS device_created, d.pair_id, d.platform FROM devices d
            JOIN users u ON u.id=d.owner JOIN sessions s ON s.id=d.session_id
            WHERE d.token=%s AND s.expires>now()""", (digest("device", token),)).fetchone()
        if not owner or owner["email"] != OWNER_EMAIL or owner["platform"] != "ios":
            fail(401, "invalid_device")
        link = pair(conn, owner["id"])
        current = defaults(owner["settings"])
        if not link or link["id"] != owner["pair_id"]:
            fail(403, "not_paired")
        if category == "test" and owner["platform"] != "ios":
            fail(403, "invalid_device")
        if category != "test" and not visible(current, category):
            fail(403, "sharing_disabled")
        since = current.get("consented", {}).get(category)
        first = max(link["created"], now() - timedelta(days=current["retention"]))
        if since:
            first = max(first, datetime.fromisoformat(since))
        if resumed := current.get("resumed_at"):
            if category != "test":
                first = max(first, datetime.fromisoformat(resumed))
        if stamp < first or stamp > now() + timedelta(seconds=30):
            return False
        key = hashlib.sha256(json.dumps([category, stamp.isoformat(timespec="microseconds"), payload],
                                         sort_keys=True).encode()).hexdigest()
        latest = conn.execute("""SELECT occurred,payload FROM observations WHERE owner=%s AND pair_id=%s AND category=%s
            ORDER BY occurred DESC LIMIT 1""", (owner["id"], link["id"], category)).fetchone()
        fresh = now() - stamp < timedelta(minutes=10) and (not latest or stamp >= latest["occurred"])
        inserted = conn.execute("""INSERT INTO observations(owner,device,pair_id,id,category,occurred,payload)
            VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
            (owner["id"], owner["device"], link["id"], key, category, stamp, seal(payload))).rowcount > 0
        if not inserted:
            return False
        if category == "activity" and fresh and payload["event"] == "app_opened" and current["open_alerts"]:
            notify(conn, link, owner["id"], category, "app_opened")
        if category == "location" and fresh:
            update_zones(conn, owner["id"], link, payload, stamp)
        if category == "device" and fresh and payload.get("battery") is not None and payload["battery"] < 10:
            from .config import unseal
            previous = unseal(latest["payload"]).get("battery") if latest else None
            if previous is None or previous >= 10:
                notify(conn, link, owner["id"], category, "battery")
        return True

DeviceKey = Annotated[str, Header(alias="X-Device-Key", min_length=16, max_length=128)]

@app.post("/ingest/activity", response_model=s.Receipt)
async def ingest_activity(body: s.Activity, key: DeviceKey):
    await limited(f"ingest:{digest('device', key)}", 300, 60)
    name = {"opened": "app_opened", "closed": "app_closed"}.get(body.event, body.event)
    from .config import UTC
    result = await run_in_threadpool(store_event, key, "test" if body.test else "activity",
                                    body.timestamp.astimezone(UTC),
                                    {"event": "activity_updated", "app_name": None} if body.test
                                    else {"event": name, "app_name": body.app_name})
    if result:
        await signal()
    return {"accepted": result}

@app.post("/ingest/location", response_model=s.Receipt)
async def ingest_location(body: s.Location, key: DeviceKey):
    result = await run_in_threadpool(store_event, key, "location", body.timestamp,
                                    body.model_dump(exclude={"timestamp"}))
    if result:
        await signal()
    return {"accepted": result}

@app.post("/ingest/device", response_model=s.Receipt)
async def ingest_device(body: s.Telemetry, key: DeviceKey):
    result = await run_in_threadpool(store_event, key, "device", body.timestamp,
                                    body.model_dump(exclude={"timestamp"}))
    if result:
        await signal()
    return {"accepted": result}

@app.post("/me/status")
def status(body: s.Status, access: Access):
    conn, user = access
    require_owner(user)
    link = pair(conn, user["id"])
    if not link or not visible(user["settings"], "status"):
        fail(403, "sharing_disabled")
    conn.execute("""INSERT INTO observations(owner,device,pair_id,id,category,occurred,payload)
        VALUES (%s,%s,%s,%s,'status',now(),%s)""", (user["id"], user["id"], link["id"], str(uuid4()), seal({"text": body.text})))
    notify(conn, link, user["id"], "status", "status")
    return {"ok": True}

@app.get("/zones")
def list_zones(access: Access):
    conn, user = access
    return zones_for(conn, user["id"])

@app.post("/zones", status_code=201)
def create_zone(body: s.Zone, access: Access):
    conn, user = access
    require_owner(user)
    if len(zones_for(conn, user["id"])) >= 20:
        fail(409, "zone_limit")
    uid = uuid4()
    conn.execute("INSERT INTO zones VALUES (%s,%s,%s)", (uid, user["id"], seal(body.model_dump())))
    return {"id": uid, **body.model_dump()}

@app.delete("/zones/{uid}", status_code=204)
def delete_zone(uid: UUID, access: Access):
    conn, user = access
    result = conn.execute("DELETE FROM zones WHERE id=%s AND owner=%s", (uid, user["id"]))
    if not result.rowcount:
        fail(404, "not_found")

def record_read(conn, viewer: dict, owner: dict, path: str) -> None:
    if viewer["id"] != owner["id"]:
        conn.execute("""INSERT INTO audit(owner,viewer,path) SELECT %s,%s,%s
            WHERE NOT EXISTS (SELECT 1 FROM audit WHERE owner=%s AND viewer=%s AND path=%s
            AND created>now()-interval '1 minute')""",
            (owner["id"], viewer["id"], path, owner["id"], viewer["id"], path))

View = Literal["self", "partner"]

@app.get("/data/dashboard", response_model=s.Dashboard)
def dashboard(access: Access, view: View = "partner"):
    conn, viewer = access
    owner, link = subject(conn, viewer, view == "partner")
    record_read(conn, viewer, owner, "dashboard")
    latest = {category: next(iter(observations(conn, owner, link, view == "partner", category,
                                               limit=1)), None)
              for category in ("location", "device", "status")}
    activity = observations(conn, owner, link, view == "partner", "activity", limit=30)
    last_activity = next((event for event in activity if event["event"] == "app_opened"), None)
    controls = observations(conn, owner, link, view == "partner", "control", limit=8)
    projected = sessions(activity + controls, now() - timedelta(days=2), now() + timedelta(minutes=5))
    duration = next((row for row in projected if last_activity and row["start"] == last_activity["occurred"]
                     and row["app"] == last_activity["app_name"]), None)
    seen = [row["received"] for row in [*latest.values(), *activity[:1]] if row]
    zones = observations(conn, owner, link, view == "partner", "zone", limit=8)
    feed = sorted([*activity[:8], *controls, *zones], key=lambda event: event["occurred"], reverse=True)[:8]
    observed = [row["occurred"] for row in [*latest.values(), *activity[:1]] if row]
    return {"name": owner["name"], "paused": owner["settings"]["paused"],
            "availability": {key: visible(owner["settings"], key) for key in owner["settings"]["share"]},
            "latest": latest, "activity": last_activity, "duration": duration,
            "activity_received": max((row["received"] for row in activity), default=None),
            "sync": max(seen, default=None), "observed": max(observed, default=None), "feed": feed}

@app.get("/data/history", response_model=s.History)
def history(access: Access, view: View = "partner", days: Annotated[int, Query(ge=1, le=31)] = 7,
            start: datetime | None = None, end: datetime | None = None):
    conn, viewer = access
    owner, link = subject(conn, viewer, view == "partner")
    end = end or now()
    start = start or end - timedelta(days=days)
    if not start.tzinfo or not end.tzinfo or not timedelta(0) < end - start <= timedelta(days=31):
        fail(422, "invalid_range")
    record_read(conn, viewer, owner, "history")
    partner = view == "partner"
    journal = observations(conn, owner, link, partner, "activity", start - timedelta(hours=4), end)
    controls = observations(conn, owner, link, partner, "control", start - timedelta(hours=4), end, 100)
    items = sessions(journal + controls, start, end)
    points = observations(conn, owner, link, partner, "location", start, end, 2001)
    zones = observations(conn, owner, link, partner, "zone", start, end, 100)
    events = sorted([row for row in journal + controls + zones if row["occurred"] >= start],
                    key=lambda event: event["occurred"], reverse=True)
    return {"sessions": items, "totals": totals(items), "activity": events[:500],
            "locations": points[:2000], "truncated": len(journal) >= 10000 or len(points) > 2000 or len(events) > 500}

@app.get("/data/address")
def address(access: Access, view: View = "partner"):
    import os
    conn, viewer = access
    owner, link = subject(conn, viewer, view == "partner")
    record_read(conn, viewer, owner, "address")
    point = next(iter(observations(conn, owner, link, view == "partner", "location", limit=1)), None)
    url = os.getenv("REVERSE_URL")
    if not point or not url or not url.startswith("https://"):
        return {"address": None, "point": point["id"] if point else None}
    try:
        response = httpx.get(url, params={"lat": point["latitude"], "lon": point["longitude"], "format": "jsonv2"},
                             headers={"User-Agent": "Together/1.0"}, timeout=2.5)
        response.raise_for_status()
        value = response.json().get("display_name")
        return {"address": value if isinstance(value, str) else None, "point": point["id"]}
    except (httpx.HTTPError, ValueError, AttributeError):
        return {"address": None, "point": point["id"]}

@app.get("/me/audit")
def audit(access: Access):
    conn, user = access
    return conn.execute("""SELECT path,created FROM audit WHERE owner=%s AND owner<>viewer
        ORDER BY created DESC LIMIT 200""", (user["id"],)).fetchall()

@app.get("/me/export")
def export(access: Access):
    from .data import unpack
    conn, user = access
    cutoff = now() - timedelta(days=user["settings"]["retention"])
    rows = conn.execute("""SELECT * FROM observations WHERE owner=%s AND category<>'test' AND occurred>=%s
        ORDER BY occurred""", (user["id"], cutoff)).fetchall()
    audit_rows = conn.execute("SELECT path,created FROM audit WHERE owner=%s AND owner<>viewer ORDER BY created", (user["id"],)).fetchall()
    return {"name": user["name"], "email": user["email"], "settings": user["settings"],
            "observations": [unpack(row) for row in rows], "zones": zones_for(conn, user["id"]), "audit": audit_rows}

def check_socket(token: str) -> None:
    with pool.connection() as conn:
        lock(conn)
        session_user(conn, claims(token))

@app.websocket("/socket")
async def socket(ws: WebSocket):
    peer = ws.client.host if ws.client else "unknown"
    auth = ws.headers.get("authorization", "")
    token = auth[7:] if auth.startswith("Bearer ") else ""
    try:
        await limited(f"socket:{peer}", 60, 60)
        await run_in_threadpool(check_socket, token)
    except HTTPException:
        await ws.close(code=1008)
        return
    await ws.accept()
    async with redis.pubsub() as channel:
        await channel.subscribe("together:changes")
        try:
            while True:
                await run_in_threadpool(check_socket, token)
                await ws.send_json({"type": "refresh"})
                message = await channel.get_message(ignore_subscribe_messages=True, timeout=6)
                if message:
                    await asyncio.sleep(0.5)
        except HTTPException:
            await ws.close(code=1008)
        except (WebSocketDisconnect, RuntimeError):
            return
