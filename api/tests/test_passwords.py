from together.passwords import hash_password, verify_password
from together.schemas import PasswordLogin

def test_salted_passwords_and_significant_whitespace():
    password = ' Test-only password '
    encoded = hash_password(password)
    assert encoded != hash_password(password)
    assert verify_password(password, encoded)
    assert not verify_password(password.strip(), encoded)
    assert not verify_password(password, 'malformed')
    body = PasswordLogin(username='Bohdan', password=password, device_secret='a' * 64)
    assert body.password == password
