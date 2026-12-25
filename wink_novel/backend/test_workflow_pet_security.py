"""Origin protection for in-project workflow pet asset APIs."""

from __future__ import annotations

import asyncio

from fastapi import Request, Response

from backend.main import protect_workflow_pet_origin


def _request(method: str, origin: str) -> Request:
    headers = [(b"origin", origin.encode("utf-8"))] if origin else []
    return Request({
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": "/api/workflow-pet",
        "raw_path": b"/api/workflow-pet",
        "query_string": b"",
        "headers": headers,
        "client": ("127.0.0.1", 12345),
        "server": ("127.0.0.1", 8000),
    })


async def _allowed_response(_request: Request) -> Response:
    return Response(status_code=200, content="ok")


def test_remote_origin_cannot_mutate_workflow_pet() -> None:
    response = asyncio.run(
        protect_workflow_pet_origin(
            _request("PUT", "https://evil.example"),
            _allowed_response,
        )
    )
    assert response.status_code == 403


def test_localhost_origin_can_read_workflow_pet() -> None:
    response = asyncio.run(
        protect_workflow_pet_origin(
            _request("GET", "http://127.0.0.1:5173"),
            _allowed_response,
        )
    )
    assert response.status_code == 200
