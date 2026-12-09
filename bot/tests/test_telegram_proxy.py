"""Telegram through a proxy: needed where api.telegram.org does not answer directly."""

import asyncio

import pytest
from aiohttp_socks import ProxyConnector
from python_socks import ProxyType

from server_access_bot.app import telegram_session
from server_access_bot.config import Settings


@pytest.mark.parametrize("value", ["", "   "])
def test_without_a_proxy_the_bot_connects_directly(value: str) -> None:
    assert telegram_session(value) is None


@pytest.mark.parametrize("scheme", ["socks5", "socks5h"])
def test_proxy_is_given_the_host_name_to_resolve(scheme: str) -> None:
    session = telegram_session(f"{scheme}://lab:p%40ss%3Aword@203.0.113.7:1080")

    assert session is not None
    assert session._connector_type is ProxyConnector
    assert session._connector_init == {
        "proxy_type": ProxyType.SOCKS5,
        "host": "203.0.113.7",
        "port": 1080,
        "username": "lab",
        "password": "p@ss:word",
        "rdns": True,
    }


def test_connector_leaves_name_lookup_to_the_proxy() -> None:
    async def lookup() -> tuple[object, list[dict[str, object]]]:
        session = telegram_session("socks5://lab:secret@203.0.113.7:1080")
        assert session is not None
        client = await session.create_session()
        try:
            connector = client.connector
            assert isinstance(connector, ProxyConnector)
            return connector._rdns, await connector._resolver.resolve(
                "api.telegram.org", 443
            )
        finally:
            await session.close()

    rdns, answer = asyncio.run(lookup())

    assert rdns is True
    # The "address" is still the name: nothing was looked up on this machine,
    # and the name is what the proxy will be asked to open.
    assert [(item["hostname"], item["host"]) for item in answer] == [
        ("api.telegram.org", "api.telegram.org")
    ]


@pytest.mark.parametrize(
    "value",
    [
        "203.0.113.7:1080",
        "https://lab:hunter2@203.0.113.7:1080",
        "socks5://lab:hunter2@:1080",
        "socks5://lab:hunter2@203.0.113.7",
        "socks5://lab:hunter2@203.0.113.7:port",
    ],
)
def test_bad_address_is_reported_without_the_password(value: str) -> None:
    with pytest.raises(ValueError) as error:
        telegram_session(value)

    assert "ACCESS_BOT_TELEGRAM_PROXY" in str(error.value)
    assert "hunter2" not in str(error.value)
    assert error.value.__cause__ is None
    assert error.value.__suppress_context__ is True


def test_proxy_address_comes_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ACCESS_BOT_TOKEN", "1:token")
    monkeypatch.setenv("ACCESS_BOT_ENCRYPTION_KEY", "MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=")
    monkeypatch.delenv("ACCESS_BOT_TELEGRAM_PROXY", raising=False)

    assert Settings.from_env().telegram_proxy == ""

    monkeypatch.setenv("ACCESS_BOT_TELEGRAM_PROXY", " socks5://lab:secret@203.0.113.7:1080 ")

    assert Settings.from_env().telegram_proxy == "socks5://lab:secret@203.0.113.7:1080"
