from __future__ import annotations

import httpx
import pytest

from agentos_cli.api.client import ApiClient
from agentos_cli.api.models import DeviceCodeResponse
from agentos_cli.auth.login import DeviceLogin, LoginError

CODE = DeviceCodeResponse(
    device_code="dev", user_code="ABCD1234", verification_uri="http://web/device", expires_in=600, interval=5
)


def scripted(responses: list[httpx.Response]) -> tuple[DeviceLogin, list[float]]:
    queue = list(responses)
    sleeps: list[float] = []
    now = [0.0]

    def handler(_: httpx.Request) -> httpx.Response:
        return queue.pop(0)

    def sleep(seconds: float) -> None:
        sleeps.append(seconds)
        now[0] += seconds

    client = ApiClient("http://api", transport=httpx.MockTransport(handler))
    return DeviceLogin(client, sleep=sleep, clock=lambda: now[0]), sleeps


def pending(error: str) -> httpx.Response:
    return httpx.Response(400, json={"error": error, "error_description": error})


def test_polls_until_approved() -> None:
    flow, sleeps = scripted(
        [
            pending("authorization_pending"),
            pending("authorization_pending"),
            httpx.Response(200, json={"access_token": "tok", "token_type": "Bearer", "expires_in": 600}),
        ]
    )
    assert flow.wait_for_token(CODE) == "tok"
    assert sleeps == [5, 5, 5]


def test_backs_off_on_slow_down() -> None:
    flow, sleeps = scripted(
        [pending("slow_down"), httpx.Response(200, json={"access_token": "t", "token_type": "Bearer"})]
    )
    flow.wait_for_token(CODE)
    assert sleeps == [5, 10]


@pytest.mark.parametrize(
    ("error", "code"), [("access_denied", "ACCESS_DENIED"), ("expired_token", "EXPIRED")]
)
def test_terminal_errors(error: str, code: str) -> None:
    flow, _ = scripted([pending(error)])
    with pytest.raises(LoginError) as caught:
        flow.wait_for_token(CODE)
    assert caught.value.code == code


def test_gives_up_after_the_code_expires() -> None:
    short = CODE.model_copy(update={"expires_in": 12})
    flow, _ = scripted([pending("authorization_pending")] * 5)
    with pytest.raises(LoginError, match="expired"):
        flow.wait_for_token(short)


def test_token_is_not_in_repr() -> None:
    from agentos_cli.api.models import DeviceTokenResponse

    assert "secret-token" not in repr(DeviceTokenResponse(access_token="secret-token", token_type="Bearer"))
