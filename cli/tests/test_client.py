from __future__ import annotations

import httpx
import pytest

from agentos_cli.api.client import ApiClient
from agentos_cli.api.errors import ApiError
from tests.conftest import health_body


def client_for(handler: httpx.MockTransport) -> ApiClient:
    return ApiClient("http://api.test", transport=handler)


def test_parses_health() -> None:
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json=health_body()))
    with client_for(transport) as client:
        result = client.health()
    assert result.status == "ok"
    assert result.checks.workers.count == 1


def test_503_health_is_data_not_an_error() -> None:
    transport = httpx.MockTransport(lambda _: httpx.Response(503, json=health_body("down", db="down")))
    with client_for(transport) as client:
        assert client.health().checks.database.error == "unreachable"


def test_maps_error_envelope() -> None:
    body = {"error": {"code": "FORBIDDEN", "message": "Nope", "requestId": "req-1"}}
    transport = httpx.MockTransport(lambda _: httpx.Response(403, json=body))
    with client_for(transport) as client, pytest.raises(ApiError) as caught:
        client.health()
    assert (caught.value.status, caught.value.code, caught.value.request_id) == (403, "FORBIDDEN", "req-1")


def test_non_envelope_errors_get_a_generic_code() -> None:
    transport = httpx.MockTransport(lambda _: httpx.Response(502, text="<html>bad gateway</html>"))
    with client_for(transport) as client, pytest.raises(ApiError) as caught:
        client.health()
    assert caught.value.code == "HTTP_502"


def test_unexpected_shape_is_rejected() -> None:
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json={"status": "fine"}))
    with client_for(transport) as client, pytest.raises(ApiError) as caught:
        client.health()
    assert caught.value.code == "INVALID_RESPONSE"


def test_connection_failure_has_no_status() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with client_for(httpx.MockTransport(refuse)) as client, pytest.raises(ApiError) as caught:
        client.health()
    assert (caught.value.status, caught.value.code) == (None, "NETWORK_ERROR")


def test_timeout_is_reported() -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    with client_for(httpx.MockTransport(slow)) as client, pytest.raises(ApiError) as caught:
        client.health()
    assert caught.value.code == "TIMEOUT"
