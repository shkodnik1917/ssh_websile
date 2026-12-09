"""OpenSSH public keys that users upload through the mini app.

The bot checks a key before it stores it and the cluster checks it again with
ssh-keygen before it installs it. Only the plain "type base64 comment" form is
accepted: an authorized_keys line may start with options such as command="...",
and those must never come from a user.
"""

import base64
import binascii
import hashlib
import re
import struct
from dataclasses import dataclass

MAX_KEYS_PER_USER = 10
MAX_KEY_TEXT_LENGTH = 3000
MAX_COMMENT_LENGTH = 64
RSA_MIN_BITS = 2048
ED25519_KEY_BYTES = 32
KEY_TYPES = frozenset(
    {
        "ssh-ed25519",
        "ssh-rsa",
        "ecdsa-sha2-nistp256",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp521",
        "sk-ssh-ed25519@openssh.com",
        "sk-ecdsa-sha2-nistp256@openssh.com",
    }
)
KEY_TYPE_LABELS = {
    "ssh-ed25519": "ED25519",
    "ssh-rsa": "RSA",
    "ecdsa-sha2-nistp256": "ECDSA",
    "ecdsa-sha2-nistp384": "ECDSA",
    "ecdsa-sha2-nistp521": "ECDSA",
    "sk-ssh-ed25519@openssh.com": "ED25519-SK",
    "sk-ecdsa-sha2-nistp256@openssh.com": "ECDSA-SK",
}
_COMMENT_UNSAFE_RE = re.compile(r"[^A-Za-z0-9@._+:=/-]+")


class SshKeyError(ValueError):
    pass


@dataclass(frozen=True)
class SshPublicKey:
    key_type: str
    blob: str
    comment: str
    fingerprint: str

    @property
    def line(self) -> str:
        """The key as one authorized_keys line, without options."""
        return " ".join(part for part in (self.key_type, self.blob, self.comment) if part)

    @property
    def label(self) -> str:
        return KEY_TYPE_LABELS[self.key_type]


def _read_string(data: bytes, offset: int) -> tuple[bytes, int]:
    if offset + 4 > len(data):
        raise SshKeyError("Ключ повреждён: скопируйте файл .pub целиком.")
    (length,) = struct.unpack_from(">I", data, offset)
    end = offset + 4 + length
    if end > len(data):
        raise SshKeyError("Ключ повреждён: скопируйте файл .pub целиком.")
    return data[offset + 4 : end], end


def _clean_comment(comment: str) -> str:
    return _COMMENT_UNSAFE_RE.sub("_", comment.strip()).strip("_")[:MAX_COMMENT_LENGTH]


def parse_public_key(text: str) -> SshPublicKey:
    text = text.strip()
    if not text:
        raise SshKeyError("Вставьте публичный ключ или выберите файл .pub.")
    if "PRIVATE KEY" in text:
        raise SshKeyError(
            "Это приватный ключ. Его нельзя никому отправлять: раз он попал в "
            "форму, создайте новую пару ключей и загрузите файл с расширением .pub."
        )
    if len(text) > MAX_KEY_TEXT_LENGTH or "\n" in text or "\r" in text:
        raise SshKeyError(
            "Нужен один публичный ключ одной строкой: содержимое файла .pub."
        )
    parts = text.split(None, 2)
    if len(parts) < 2 or parts[0] not in KEY_TYPES:
        raise SshKeyError(
            "Это не похоже на публичный ключ OpenSSH. Строка должна начинаться "
            "с типа ключа, например ssh-ed25519."
        )
    key_type, blob = parts[0], parts[1]
    try:
        raw = base64.b64decode(blob, validate=True)
    except (binascii.Error, ValueError) as error:
        raise SshKeyError(
            "Ключ повреждён: скопируйте файл .pub целиком."
        ) from error
    embedded_type, offset = _read_string(raw, 0)
    if embedded_type != key_type.encode():
        raise SshKeyError("Ключ повреждён: тип в строке не совпадает с содержимым.")
    if key_type == "ssh-ed25519":
        public, offset = _read_string(raw, offset)
        if len(public) != ED25519_KEY_BYTES or offset != len(raw):
            raise SshKeyError("Ключ повреждён: скопируйте файл .pub целиком.")
    elif key_type == "ssh-rsa":
        _exponent, offset = _read_string(raw, offset)
        modulus, offset = _read_string(raw, offset)
        if offset != len(raw):
            raise SshKeyError("Ключ повреждён: скопируйте файл .pub целиком.")
        if int.from_bytes(modulus, "big").bit_length() < RSA_MIN_BITS:
            raise SshKeyError(
                f"RSA-ключ короче {RSA_MIN_BITS} бит. Создайте новый: "
                "ssh-keygen -t ed25519"
            )
    digest = hashlib.sha256(raw).digest()
    fingerprint = "SHA256:" + base64.b64encode(digest).decode().rstrip("=")
    # Re-encoded, so the stored text is exactly the key and nothing else.
    return SshPublicKey(
        key_type=key_type,
        blob=base64.b64encode(raw).decode(),
        comment=_clean_comment(parts[2]) if len(parts) == 3 else "",
        fingerprint=fingerprint,
    )
