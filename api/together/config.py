from __future__ import annotations

import hashlib
import hmac
import json
import os
from datetime import datetime, timezone
from typing import Any

from cryptography.fernet import Fernet, MultiFernet
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from redis.asyncio import Redis

UTC = timezone.utc

def now() -> datetime:
    return datetime.now(UTC)

SECRET = os.environ["JWT_SECRET"]
if len(SECRET) < 32:
    raise RuntimeError("JWT_SECRET must be at least 32 characters")
FERNET = MultiFernet([Fernet(key) for key in os.environ["DATA_KEYS"].split(",")])
OWNER_EMAIL = os.environ["OWNER_EMAIL"].strip().lower()
PARTNER_EMAIL = os.environ["PARTNER_EMAIL"].strip().lower()
ALLOWED = {OWNER_EMAIL, PARTNER_EMAIL}
if len(ALLOWED) != 2 or any("@" not in value for value in ALLOWED):
    raise RuntimeError("Set distinct OWNER_EMAIL and PARTNER_EMAIL")
PUBLIC_URL = os.environ["PUBLIC_URL"].rstrip("/")
if not PUBLIC_URL.startswith("https://") and os.getenv("ALLOW_INSECURE_LOCAL") != "1":
    raise RuntimeError("Configure an HTTPS PUBLIC_URL")

pool = ConnectionPool(os.environ["DATABASE_URL"], min_size=1, max_size=8,
                      open=False, kwargs={"row_factory": dict_row})
redis = Redis.from_url(os.environ["REDIS_URL"], decode_responses=True, socket_connect_timeout=4, socket_timeout=12)

def seal(value: Any) -> bytes:
    return FERNET.encrypt(json.dumps(value, ensure_ascii=False).encode())

def unseal(data: bytes) -> Any:
    return json.loads(FERNET.decrypt(bytes(data)))

def digest(purpose: str, value: str) -> str:
    return hmac.new(SECRET.encode(), f"{purpose}:{value}".encode(), hashlib.sha256).hexdigest()

def lock(conn: Any) -> None:
    # Single household. Serialize consent and membership changes with reads and writes.
    conn.execute("SELECT pg_advisory_xact_lock(682704952)")
