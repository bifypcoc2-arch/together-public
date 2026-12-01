from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from datetime import timedelta
from pathlib import Path

import google.auth
import google.auth.transport.requests
from google.oauth2.service_account import Credentials
import httpx
import jwt

from .access import ALLOWED, defaults, other, visible
from .config import lock, now, pool, unseal
from .data import STALE_AFTER, notify

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
MESSAGES = {
    "en": "Open Together to see an update.",
    "ru": "Откройте Together, чтобы посмотреть обновление.",
    "uk": "Відкрийте Together, щоб переглянути оновлення.",
    "pl": "Otwórz Together, aby zobaczyć aktualizację.",
}

class NativePush:
    def __init__(self) -> None:
        self.http = httpx.Client(http2=True, timeout=4)
        self.google = None
        self.apple: tuple[float, str] | None = None

    def send(self, platform: str, token: str, locale: str) -> str:
        # Keep lock-screen payloads free of names, locations, and activity.
        message = MESSAGES.get(locale, MESSAGES["en"])
        if platform == "ios":
            keyfile = os.getenv("APNS_KEY_FILE")
            private_key = os.getenv("APNS_KEY_P8")
            if not keyfile and not private_key:
                return "disabled"
            team, key_id, topic = (os.environ[key] for key in ("APNS_TEAM_ID", "APNS_KEY_ID", "APNS_TOPIC"))
            if not self.apple or time.time() - self.apple[0] >= 2700:
                stamp = int(time.time())
                key = private_key if private_key else Path(keyfile).read_text()
                self.apple = (stamp, jwt.encode({"iss": team, "iat": stamp}, key,
                                               algorithm="ES256", headers={"kid": key_id}))
            bearer = self.apple[1]
            api = "api.sandbox.push.apple.com" if os.getenv("APNS_SANDBOX") == "1" else "api.push.apple.com"
            result = self.http.post(f"https://{api}/3/device/{token}", headers={
                "authorization": f"bearer {bearer}", "apns-topic": topic,
                "apns-push-type": "alert", "apns-priority": "10",
                "apns-collapse-id": "together-update"
            }, json={"aps": {"alert": {"title": "Together", "body": message}, "sound": "default"}})
            if result.status_code == 410 or (result.status_code == 400 and result.json().get("reason") == "BadDeviceToken"):
                return "invalid"
        else:
            project = os.getenv("FCM_PROJECT")
            secret = os.getenv("FCM_SERVICE_ACCOUNT_JSON")
            if not project or not (secret or os.getenv("GOOGLE_APPLICATION_CREDENTIALS")):
                return "disabled"
            if self.google is None:
                scopes = ["https://www.googleapis.com/auth/firebase.messaging"]
                if secret:
                    self.google = Credentials.from_service_account_info(json.loads(secret), scopes=scopes)
                else:
                    self.google, _ = google.auth.default(scopes=scopes)
            if not self.google.valid:
                self.google.refresh(google.auth.transport.requests.Request())
            result = self.http.post(f"https://fcm.googleapis.com/v1/projects/{project}/messages:send",
                                    headers={"authorization": f"Bearer {self.google.token}"},
                                    json={"message": {"token": token, "android": {
                                        "collapse_key": "together", "priority": "normal",
                                        "notification": {"body": message, "title": "Together", "channel_id": "together"}
                                    }}})
            if result.status_code == 404:
                return "invalid"
        if result.is_success:
            return "sent"
        logger.warning("Push provider HTTP %s", result.status_code)
        return "retry"

def maintain() -> None:
    with pool.connection() as conn:
        lock(conn)
        for table in ("sessions", "login_codes", "invites"):
            conn.execute(f"DELETE FROM {table} WHERE expires<now()")
        conn.execute("DELETE FROM outbox WHERE created<now()-interval '30 minutes'")
        conn.execute("DELETE FROM observations WHERE category='test' AND received<now()-interval '1 day'")
        for owner in conn.execute("SELECT id,email,settings FROM users").fetchall():
            current = defaults(owner["settings"])
            cutoff = now() - timedelta(days=current["retention"])
            for table, field in (("observations", "occurred"), ("audit", "created")):
                conn.execute(f"DELETE FROM {table} WHERE owner=%s AND {field}<%s", (owner["id"], cutoff))
            if owner["email"] not in ALLOWED:
                continue
            link = conn.execute("SELECT * FROM pairs WHERE a=%s OR b=%s", (owner["id"], owner["id"])).fetchone()
            for category in ("activity", "location", "device"):
                if not link or not visible(current, category):
                    continue
                stamp = current.get("consented", {}).get(category)
                row = conn.execute("""SELECT MAX(received) AS stamp FROM observations WHERE owner=%s AND pair_id=%s
                    AND category=%s AND occurred>=%s""", (owner["id"], link["id"], category, stamp or link["created"])).fetchone()
                last = row["stamp"] or link["created"]
                if now() - last < STALE_AFTER:
                    continue
                tag = f"stale:{link['id']}:{category}"
                recent = conn.execute("SELECT 1 FROM audit WHERE owner=%s AND viewer=%s AND path=%s AND created>%s",
                                      (owner["id"], owner["id"], tag, last)).fetchone()
                if not recent:
                    notify(conn, link, owner["id"], category, "stale")
                    conn.execute("INSERT INTO audit(owner,viewer,path) VALUES (%s,%s,%s)", (owner["id"], owner["id"], tag))

def process(sender: NativePush) -> None:
    with pool.connection() as conn:
        lock(conn)
        task = conn.execute("SELECT * FROM outbox ORDER BY id LIMIT 1").fetchone()
        if task is None:
            return
        link = conn.execute("SELECT * FROM pairs WHERE id=%s", (task["pair_id"],)).fetchone()
        recipient = other(link, task["owner"])
        people = {row["id"]: row for row in conn.execute("SELECT * FROM users WHERE id IN (%s,%s)", (task["owner"], recipient))}
        owner, viewer = people[task["owner"]], people[recipient]
        settings = defaults(owner["settings"])
        allowed = (task["kind"] == "paused" and settings["paused"]) or (
            task["category"] != "control" and visible(settings, task["category"])
            and (task["kind"] != "app_opened" or settings["open_alerts"]))
        if allowed and {owner["email"], viewer["email"]} <= ALLOWED and defaults(viewer["settings"])["alerts"][task["kind"]]:
            devices = conn.execute("""SELECT p.* FROM push_tokens p JOIN sessions s ON p.session_id=s.id
                WHERE s.user_id=%s AND s.expires>now()""", (recipient,)).fetchall()
            retry = False
            for device in devices:
                data = unseal(device["payload"])
                outcome = sender.send(device["platform"], data["token"], data["locale"])
                if outcome == "invalid":
                    conn.execute("DELETE FROM push_tokens WHERE token_hash=%s", (device["token_hash"],))
                elif outcome == "retry":
                    retry = True
            if retry:
                return
        conn.execute("DELETE FROM outbox WHERE id=%s", (task["id"],))

async def serve() -> None:
    sender = NativePush()
    last = -300.0
    try:
        while True:
            try:
                if time.monotonic() - last >= 300:
                    await asyncio.to_thread(maintain)
                    last = time.monotonic()
                await asyncio.to_thread(process, sender)
            except Exception as error:
                logger.warning("Worker iteration failed (%s)", type(error).__name__)
            await asyncio.sleep(4)
    finally:
        sender.http.close()

if __name__ == "__main__":
    pool.open(wait=True)
    asyncio.run(serve())
