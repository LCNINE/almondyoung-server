"""대응표 — 고객 코드 ↔ 이름·번호, 그리고 코드를 만드는 비밀 키. 암호 하나로 잠근 파일 하나다.

파일: MAGIC(8) + salt(16) + nonce(12) + AES-256-GCM(JSON). 열쇠는 암호에서 scrypt 로 만든다.
이 파일을 잃거나 새로 만들면 키가 달라져, 이미 서버에 실은 줄의 코드와 어긋난다.
"""
import base64
import json
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

MAGIC = b'LEDGERV1'


class WrongPassphrase(Exception):
    pass


def _derive(passphrase: str, salt: bytes) -> bytes:
    return Scrypt(salt=salt, length=32, n=2**15, r=8, p=1).derive(passphrase.encode())


class Vault:
    def __init__(self, path: str, passphrase: str, key: bytes, entries: dict):
        self.path = path
        self._passphrase = passphrase
        self.key = key
        self._entries = entries

    @classmethod
    def create(cls, path: str, passphrase: str) -> 'Vault':
        """새 비밀 키를 뽑아 바로 파일로 남긴다 — 키가 디스크에 없는 채로 코드가 만들어지지 않게."""
        made = cls(path, passphrase, os.urandom(32), {})
        made.save()
        return made

    @classmethod
    def open(cls, path: str, passphrase: str) -> 'Vault':
        with open(path, 'rb') as f:
            blob = f.read()
        if blob[:8] != MAGIC:
            raise ValueError('대응표 파일이 아니다: ' + path)
        salt, nonce, sealed = blob[8:24], blob[24:36], blob[36:]
        try:
            plain = AESGCM(_derive(passphrase, salt)).decrypt(nonce, sealed, MAGIC)
        except InvalidTag:
            raise WrongPassphrase('대응표 암호가 틀렸다') from None
        data = json.loads(plain)
        return cls(path, passphrase, base64.b64decode(data['key']), data['entries'])

    def __len__(self) -> int:
        return len(self._entries)

    def get(self, code: str):
        return self._entries.get(code)

    def put(self, code: str, name: str, phone: str, last_order_on: str) -> None:
        """같은 코드는 가장 늦은 주문의 이름으로 남긴다."""
        old = self._entries.get(code)
        if old and old['phone'] != phone:
            raise ValueError(f'고객 코드 {code} 가 서로 다른 번호에서 나왔다 — 싣지 말고 원인을 볼 것')
        if old and old['last_order_on'] >= last_order_on:
            return
        self._entries[code] = {'name': name, 'phone': phone, 'last_order_on': last_order_on}

    def save(self) -> None:
        salt, nonce = os.urandom(16), os.urandom(12)
        plain = json.dumps({'key': base64.b64encode(self.key).decode(), 'entries': self._entries}, ensure_ascii=False).encode()
        blob = MAGIC + salt + nonce + AESGCM(_derive(self._passphrase, salt)).encrypt(nonce, plain, MAGIC)
        tmp = self.path + '.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'wb') as f:
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
        try:
            os.replace(tmp, self.path)
        except BaseException:
            os.unlink(tmp)
            raise
