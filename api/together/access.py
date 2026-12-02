from __future__ import annotations

import secrets
import smtplib
from datetime import timedelta
from email.message import EmailMessage
from os import getenv
from typing import Annotated, Any
from uuid import UUID, uuid4

import httpx
import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg.types.json import Jsonb

from .config import ALLOWED, OWNER_EMAIL, PARTNER_EMAIL, SECRET, digest, lock, now, pool, redis
from .passwords import DUMMY_HASH, verify_password

CATEGORIES = ("activity", "location", "device", "status")
ALERTS = ("zone_enter", "zone_exit", "battery", "paused", "stale", "status", "app_opened")
bearer = HTTPBearer(auto_error=False)

def fail(code: int, reason: str) -> None:
    raise HTTPException(code, reason)

def defaults(raw: dict[str, Any]) -> dict[str, Any]:
    return {"retention": 30, "paused": False, "open_alerts": False, **raw,
            "share": dict.fromkeys(CATEGORIES, False) | raw.get("share", {}),
            "alerts": dict.fromkeys(ALERTS, False) | raw.get("alerts", {})}

def tokens(user_id: UUID, sid: UUID, refresh: str) -> dict[str, str]:
    issued = now()
    return {"access_token": jwt.encode({"iss": "together", "aud": "together-mobile",
            "sub": str(user_id), "sid": str(sid), "iat": issued, "exp": issued + timedelta(minutes=10)},
            SECRET, algorithm="HS256"), "refresh_token": refresh}

def claims(token: str) -> tuple[UUID, UUID]:
    try:
        info = jwt.decode(token, SECRET, algorithms=["HS256"], audience="together-mobile",
                          issuer="together", options={"require": ["exp", "iat", "sub", "sid"]})
        return UUID(info["sub"]), UUID(info["sid"])
    except (jwt.PyJWTError, TypeError, ValueError):
        raise HTTPException(401, "session_expired") from None

def session_user(conn, identity: tuple[UUID, UUID]) -> dict:
    user = conn.execute("""SELECT u.*, s.id AS sid FROM users u JOIN sessions s ON s.user_id=u.id
        WHERE u.id=%s AND s.id=%s AND s.expires>now()""", identity).fetchone()
    if not user or user["email"] not in ALLOWED:
        fail(401, "session_expired")
    user["settings"] = defaults(user["settings"])
    return user

def transaction(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]):
    if not credentials:
        fail(401, "session_expired")
    identity = claims(credentials.credentials)
    with pool.connection() as conn:
        lock(conn)
        yield conn, session_user(conn, identity)

Access = Annotated[tuple[Any, dict], Depends(transaction, scope="function")]

def require_owner(user: dict) -> None:
    if user["email"] != OWNER_EMAIL:
        fail(403, "owner_only")

def pair(conn, user: UUID) -> dict | None:
    return conn.execute("SELECT id, a, b, created FROM pairs WHERE a=%s OR b=%s", (user, user)).fetchone()

def other(link: dict, user: UUID) -> UUID:
    return link["b"] if link["a"] == user else link["a"]

def subject(conn, viewer: dict, partner: bool) -> tuple[dict, dict | None]:
    link = pair(conn, viewer["id"])
    if not partner:
        return viewer, link
    if viewer["email"] == OWNER_EMAIL or link is None:
        fail(404, "not_paired")
    owner = conn.execute("SELECT * FROM users WHERE id=%s", (other(link, viewer["id"]),)).fetchone()
    if owner["email"] not in ALLOWED:
        fail(404, "not_paired")
    owner["settings"] = defaults(owner["settings"])
    return owner, link

def visible(settings: dict, category: str) -> bool:
    return not settings["paused"] and settings["share"][category]

async def limited(key: str, amount: int, seconds: int) -> None:
    result = await redis.eval("""
        local n = redis.call('INCR', KEYS[1])
        if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
        return n
    """, 1, f"limit:{key}", seconds)
    if result > amount:
        raise HTTPException(429, "rate_limit", headers={"Retry-After": str(seconds)})

def send_code(email: str, code: str) -> None:
    if api_key := getenv("BREVO_API_KEY"):
        result = httpx.post("https://api.brevo.com/v3/smtp/email", headers={"api-key": api_key}, json={
            "sender": {"name": "Together", "email": getenv("MAIL_FROM_ADDRESS")},
            "to": [{"email": email}], "subject": "Together sign-in / Вход в Together",
            "textContent": f"{code}\n\nValid for 10 minutes / Действует 10 минут.",
        }, timeout=10)
        result.raise_for_status()
        return
    msg = EmailMessage()
    msg["From"] = getenv("SMTP_FROM", "Together <together@localhost>")
    msg["To"] = email
    msg["Subject"] = "Together sign-in / Вход в Together"
    msg.set_content(f"{code}\n\nValid for 10 minutes / Действует 10 минут.")
    host, port = getenv("SMTP_HOST", "localhost"), int(getenv("SMTP_PORT", "587"))
    mode = getenv("SMTP_MODE", "starttls")
    import ssl
    context = ssl.create_default_context()
    client = smtplib.SMTP_SSL(host, port, timeout=10, context=context) if mode == "tls" else smtplib.SMTP(host, port, timeout=10)
    with client:
        if mode == "starttls":
            client.starttls(context=context)
        if getenv("SMTP_USER"):
            client.login(getenv("SMTP_USER"), getenv("SMTP_PASSWORD", ""))
        client.send_message(msg)

def issue_login(email: str) -> str | None:
    if email not in ALLOWED:
        return None
    code = f"{secrets.randbelow(1000000):06d}"
    with pool.connection() as conn:
        conn.execute("""INSERT INTO login_codes(email,digest,expires) VALUES (%s,%s,%s)
            ON CONFLICT(email) DO UPDATE SET digest=EXCLUDED.digest,expires=EXCLUDED.expires,attempts=0""",
            (email, digest("otp", f"{email}:{code}"), now() + timedelta(minutes=10)))
    return code

def password_login(username: str, password: str, device_secret: str) -> dict:
    username = username.lower()
    with pool.connection() as conn:
        account = conn.execute("SELECT password_hash FROM password_accounts WHERE username=%s", (username,)).fetchone()
    encoded = account['password_hash'] if account else DUMMY_HASH
    valid = verify_password(password, encoded)
    if not valid or not account:
        fail(401, 'invalid_credentials')
    with pool.connection() as conn:
        lock(conn)
        account = conn.execute("SELECT * FROM password_accounts WHERE username=%s FOR UPDATE", (username,)).fetchone()
        if not account or not secrets.compare_digest(account['password_hash'], encoded):
            fail(401, 'invalid_credentials')
        binding = digest('installation', device_secret)
        if account['device_binding'] and not secrets.compare_digest(account['device_binding'], binding):
            fail(403, 'device_bound')
        user_id = account['user_id']
        if user_id is None:
            email = OWNER_EMAIL if account['role'] == 'owner' else PARTNER_EMAIL
            user_id = conn.execute("""INSERT INTO users(id,email,name) VALUES (%s,%s,%s)
                ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name RETURNING id""",
                (uuid4(), email, account['display_name'])).fetchone()['id']
        conn.execute("""UPDATE password_accounts SET user_id=%s,device_binding=%s,
            bound_at=COALESCE(bound_at,now()) WHERE username=%s""", (user_id, binding, username))
        # A re-login replaces the previous session without releasing the binding.
        conn.execute('DELETE FROM sessions WHERE user_id=%s', (user_id,))
        sid, refresh = uuid4(), secrets.token_urlsafe(48)
        conn.execute('INSERT INTO sessions VALUES (%s,%s,%s,%s)',
                     (sid, user_id, digest('refresh', refresh), now() + timedelta(days=30)))
        return tokens(user_id, sid, refresh)

def finish_login(email: str, code: str) -> dict | None:
    with pool.connection() as conn:
        lock(conn)
        row = conn.execute("SELECT * FROM login_codes WHERE email=%s FOR UPDATE", (email,)).fetchone()
        if not row or email not in ALLOWED or row["attempts"] >= 5 or row["expires"] < now():
            return None
        if not secrets.compare_digest(row["digest"], digest("otp", f"{email}:{code}")):
            conn.execute("UPDATE login_codes SET attempts=attempts+1 WHERE email=%s", (email,))
            return None
        conn.execute("DELETE FROM login_codes WHERE email=%s", (email,))
        user = conn.execute("""INSERT INTO users(id,email,name) VALUES (%s,%s,%s)
            ON CONFLICT(email) DO UPDATE SET email=EXCLUDED.email RETURNING id""",
            (uuid4(), email, email.split("@")[0][:40])).fetchone()
        refresh, sid = secrets.token_urlsafe(48), uuid4()
        conn.execute("INSERT INTO sessions VALUES (%s,%s,%s,%s)",
                     (sid, user["id"], digest("refresh", refresh), now() + timedelta(days=30)))
        return tokens(user["id"], sid, refresh)

def unpair(conn, link: dict) -> None:
    conn.execute("UPDATE observations SET pair_id=NULL WHERE pair_id=%s", (link["id"],))
    conn.execute("DELETE FROM devices WHERE pair_id=%s", (link["id"],))
    for uid in (link["a"], link["b"]):
        conn.execute("UPDATE users SET settings=settings || %s WHERE id=%s",
                     (Jsonb({"share": {}, "consented": {}, "open_alerts": False, "paused": False, "resumed_at": None}), uid))
        conn.execute("DELETE FROM zone_states WHERE zone IN (SELECT id FROM zones WHERE owner=%s)", (uid,))
        conn.execute("DELETE FROM invites WHERE creator=%s", (uid,))
    conn.execute("DELETE FROM pairs WHERE id=%s", (link["id"],))
