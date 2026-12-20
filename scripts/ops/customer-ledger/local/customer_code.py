"""고객 코드 — 번호에 로컬 비밀 키를 섞은 값. 키 없이는 번호로 되돌릴 수 없다."""
import base64
import hashlib
import hmac


def customer_code(key: bytes, phone: str) -> str:
    digest = hmac.new(key, phone.encode(), hashlib.sha256).digest()
    return 'C-' + base64.b32encode(digest).decode()[:12]
