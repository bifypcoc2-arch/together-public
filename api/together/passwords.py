"""Password hashing. Provision hashes separately from public source and builds."""
import hashlib
import secrets

ITERATIONS = 600_000

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, ITERATIONS)
    return f'pbkdf2_sha256${ITERATIONS}${salt.hex()}${derived.hex()}'

def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, rounds, salt, expected = encoded.split('$')
        if algorithm != 'pbkdf2_sha256' or int(rounds) != ITERATIONS:
            return False
        derived = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), ITERATIONS)
        return secrets.compare_digest(derived, bytes.fromhex(expected))
    except (ValueError, TypeError):
        return False

# Unknown usernames incur the same password derivation work as existing accounts.
DUMMY_HASH = hash_password(secrets.token_urlsafe(32))
