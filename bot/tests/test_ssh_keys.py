import base64
import hashlib

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa

from server_access_bot.ssh_keys import SshKeyError, parse_public_key


def openssh_line(key: object, comment: str = "") -> str:
    line = key.public_key().public_bytes(  # type: ignore[attr-defined]
        serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH
    ).decode()
    return f"{line} {comment}".strip()


ED25519_LINE = openssh_line(ed25519.Ed25519PrivateKey.generate(), "alice@laptop")


def test_ed25519_key_is_parsed_with_the_ssh_keygen_fingerprint() -> None:
    key = parse_public_key(f"  {ED25519_LINE}\n")

    blob = ED25519_LINE.split()[1]
    digest = hashlib.sha256(base64.b64decode(blob)).digest()
    assert key.key_type == "ssh-ed25519"
    assert key.blob == blob
    assert key.comment == "alice@laptop"
    assert key.fingerprint == "SHA256:" + base64.b64encode(digest).decode().rstrip("=")
    assert key.line == ED25519_LINE
    assert key.label == "ED25519"


def test_key_without_comment_keeps_two_fields() -> None:
    line = " ".join(ED25519_LINE.split()[:2])

    assert parse_public_key(line).line == line


def test_comment_cannot_carry_anything_but_a_plain_label() -> None:
    line = " ".join(ED25519_LINE.split()[:2]) + ' my "laptop"; rm -rf ~ <b>'

    key = parse_public_key(line)

    assert key.comment == "my_laptop_rm_-rf_b"
    assert key.line.count(" ") == 2


def test_rsa_key_must_be_at_least_2048_bits() -> None:
    weak = openssh_line(rsa.generate_private_key(public_exponent=65537, key_size=1024))
    strong = openssh_line(
        rsa.generate_private_key(public_exponent=65537, key_size=2048)
    )

    with pytest.raises(SshKeyError, match="короче 2048"):
        parse_public_key(weak)
    assert parse_public_key(strong).label == "RSA"


def test_private_key_is_refused_with_a_warning() -> None:
    private = ed25519.Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.OpenSSH,
        serialization.NoEncryption(),
    )

    with pytest.raises(SshKeyError, match="приватный ключ"):
        parse_public_key(private.decode())


@pytest.mark.parametrize(
    "text",
    [
        "",
        "   ",
        "hello world",
        # authorized_keys options must never come from a user
        f'command="id" {ED25519_LINE}',
        f'no-pty,command="/bin/sh" {ED25519_LINE}',
        # two keys at once
        f"{ED25519_LINE}\n{ED25519_LINE}",
        "ssh-ed25519 not-base64!! alice",
        "ssh-ed25519 AAAA alice",
        # declared type differs from the one inside the key
        "ssh-rsa " + ED25519_LINE.split()[1],
        # truncated copy
        "ssh-ed25519 " + ED25519_LINE.split()[1][:40],
        "ssh-dss AAAAB3NzaC1kc3MAAACB alice",
    ],
)
def test_text_that_is_not_one_plain_public_key_is_refused(text: str) -> None:
    with pytest.raises(SshKeyError):
        parse_public_key(text)
