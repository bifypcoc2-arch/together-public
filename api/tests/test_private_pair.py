import os
from datetime import datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(os.getenv("TOGETHER_INTEGRATION_TESTS") != "1", reason="integration tests require PostgreSQL and Redis")

def test_access_and_activity_lifecycle(monkeypatch):
    from fastapi.testclient import TestClient
    from together import main
    from together.config import OWNER_EMAIL, PARTNER_EMAIL, pool
    monkeypatch.setattr(main, 'PASSWORD_AUTH', False)

    codes = {}
    monkeypatch.setattr(main, "send_code", lambda email, code: codes.update({email: code}))
    now = lambda: datetime.now(timezone.utc)
    with TestClient(main.app) as client:
        with pool.connection() as conn:
            conn.execute("TRUNCATE users,login_codes CASCADE")

        def sign_in(email):
            assert client.post("/auth/code", json={"email": email}).status_code == 202
            response = client.post("/auth/verify", json={"email": email, "code": codes[email]})
            assert response.status_code == 200
            assert client.post("/auth/verify", json={"email": email, "code": codes[email]}).status_code == 401
            return response.json()

        def auth(pair):
            return {"Authorization": f"Bearer {pair['access_token']}"}

        owner, partner = sign_in(OWNER_EMAIL), sign_in(PARTNER_EMAIL)
        ow, pa = auth(owner), auth(partner)
        assert client.get("/me", headers=ow).json()["role"] == "owner"
        assert client.get("/me", headers=pa).json()["role"] == "partner"
        assert client.post("/auth/code", json={"email": "someone@example.org"}).status_code == 202
        assert "someone@example.org" not in codes
        assert client.get("/data/dashboard", headers=pa).status_code == 404

        invite = client.post("/pair/invite", headers=ow).json()["code"]
        assert client.post("/pair/accept", headers=ow, json={"code": invite}).status_code == 403
        assert client.post("/pair/accept", headers=pa, json={"code": invite}).status_code == 200
        assert client.post("/pair/accept", headers=pa, json={"code": invite}).status_code == 404
        assert client.patch("/me", headers=pa, json={"share": {"activity": True}}).status_code == 403
        assert client.post("/device", headers=pa, json={"platform": "ios"}).status_code == 403
        assert client.post("/device", headers=ow, json={"platform": "android"}).status_code == 403

        device = client.post("/device", headers=ow, json={"platform": "ios"}).json()
        key = {"X-Device-Key": device["token"]}
        payload = {"event": "opened", "app_name": "Telegram", "timestamp": now().isoformat()}
        assert client.post("/ingest/activity", headers=key, json=payload).status_code == 403
        test = {"event": "activity_updated", "timestamp": now().isoformat(), "test": True}
        assert client.post("/ingest/activity", headers=key, json=test).json()["accepted"]
        assert client.get("/device/test", headers=ow).json()["received"]
        assert client.get("/data/dashboard", headers=pa).json()["activity"] is None
        assert client.patch("/me", headers=ow, json={"share": {"activity": True}}).status_code == 200

        opened = now()
        payload["timestamp"] = opened.isoformat()
        assert client.post("/ingest/activity", headers=key, json=payload).json()["accepted"]
        assert not client.post("/ingest/activity", headers=key, json=payload).json()["accepted"]
        close = {**payload, "event": "app_closed", "timestamp": (opened + timedelta(seconds=5)).isoformat()}
        assert client.post("/ingest/activity", headers=key, json=close).json()["accepted"]
        view = client.get("/data/dashboard", headers=pa).json()
        assert view["activity"]["app_name"] == "Telegram"
        assert view["duration"]["seconds"] == 5
        with client.websocket_connect("/socket", headers=pa) as socket:
            assert socket.receive_json() == {"type": "refresh"}

        zone = client.post("/zones", headers=ow, json={"name":"Home","latitude":52,"longitude":21,"radius":150}).json()
        assert client.delete("/zones/" + zone["id"], headers=pa).status_code == 404
        assert client.patch("/me", headers=ow, json={"share": {"location": True}}).status_code == 200
        for lat in (52.004, 52.0):
            assert client.post("/ingest/location", headers=key, json={
                "latitude": lat, "longitude": 21, "accuracy": 20, "timestamp": now().isoformat(),
            }).json()["accepted"]
        assert any(row["event"] == "zone_enter" and row["label"] == "Home"
                   for row in client.get("/data/dashboard", headers=pa).json()["feed"])
        assert client.patch("/me", headers=ow, json={"paused": True}).status_code == 200
        paused = client.get("/data/dashboard", headers=pa).json()
        assert paused["paused"] and paused["activity"] is None
        assert [x["event"] for x in paused["feed"]] == ["sharing_paused"]
        assert client.post("/ingest/activity", headers=key, json=payload).status_code == 403
        assert client.get("/data/dashboard?view=self", headers=ow).json()["activity"]
        assert client.get("/me/audit", headers=ow).json()
        during_pause = {**payload, "timestamp": now().isoformat()}
        assert client.patch("/me", headers=ow, json={"paused": False}).status_code == 200
        assert not client.post("/ingest/activity", headers=key, json=during_pause).json()["accepted"]
        assert client.get("/data/dashboard", headers=pa).json()["activity"]["app_name"] == "Telegram"

        rotated = client.post("/auth/refresh", json={"refresh_token": partner["refresh_token"]})
        assert rotated.status_code == 200
        assert client.post("/auth/refresh", json={"refresh_token": partner["refresh_token"]}).status_code == 401
        assert client.delete("/pair", headers=pa).status_code == 204
        assert client.get("/data/dashboard", headers=pa).status_code == 404
        assert client.post("/ingest/activity", headers=key, json=payload).status_code == 401
        assert any(row["category"] == "activity" for row in client.get("/me/export", headers=ow).json()["observations"])
        assert client.get("/me/export", headers=pa).json()["observations"] == []

        assert client.delete("/me", headers=ow).status_code == 204
        assert client.get("/me", headers=ow).status_code == 401
        assert client.post("/auth/logout-all", headers=pa).status_code == 204
        assert client.get("/me", headers=pa).status_code == 401
        verify_password_accounts(client, pool, monkeypatch)


def verify_password_accounts(client, pool, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from together import main
    from together.passwords import hash_password

    monkeypatch.setattr(main, 'PASSWORD_AUTH', True)
    password = 'Test-only password with spaces '
    with pool.connection() as conn:
        conn.execute('TRUNCATE users,login_codes,password_accounts CASCADE')
        for username, role in [('bohdan', 'owner'), ('karina', 'partner')]:
            conn.execute('INSERT INTO password_accounts(username,display_name,role,password_hash) VALUES (%s,%s,%s,%s)',
                         (username, username.capitalize(), role, hash_password(password)))

    def login(username, secret, supplied=password):
        return client.post('/auth/login', json={'username': username, 'password': supplied, 'device_secret': secret})

    assert client.post('/auth/code', json={'email': 'owner@example.org'}).status_code == 404
    assert client.post('/auth/verify', json={'email': 'owner@example.org', 'code': '123456'}).status_code == 404
    assert login('Karina', 'a' * 64, password.rstrip()).status_code == 401
    assert login('Unknown', 'a' * 64).status_code == 401
    with pool.connection() as conn:
        assert conn.execute('SELECT count(*) AS n FROM password_accounts WHERE device_binding IS NOT NULL').fetchone()['n'] == 0
    karina = login('KaRiNa', 'a' * 64)
    assert karina.status_code == 200
    assert login('Karina', 'b' * 64).status_code == 403
    headers = {'Authorization': 'Bearer ' + karina.json()['access_token']}
    profile = client.get('/me', headers=headers).json()
    assert profile['name'] == 'Karina' and profile['role'] == 'partner'
    assert client.post('/auth/logout', headers=headers).status_code == 204
    assert login('Karina', 'b' * 64).status_code == 403
    karina = login('Karina', 'a' * 64).json()
    refresh = {'refresh_token': karina['refresh_token']}
    assert client.post('/auth/refresh', json=refresh).status_code == 401
    assert client.post('/auth/refresh', json=refresh | {'device_secret': 'b' * 64}).status_code == 401
    assert client.post('/auth/refresh', json=refresh | {'device_secret': 'a' * 64}).status_code == 200
    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda secret: login('Bohdan', secret), ['c' * 64, 'd' * 64]))
    assert sorted(result.status_code for result in results) == [200, 403]
    successful = next(result.json() for result in results if result.status_code == 200)
    headers = {'Authorization': 'Bearer ' + successful['access_token']}
    profile = client.get('/me', headers=headers).json()
    assert profile['name'] == 'Bohdan' and profile['role'] == 'owner'
    with pool.connection() as conn:
        assert conn.execute('SELECT count(*) AS n FROM sessions').fetchone()['n'] == 2
