from __future__ import annotations


class ApiError(Exception):
    """An API call failed. `status` is None when the API could not be reached."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None,
        code: str,
        request_id: str | None = None,
        field_errors: list[tuple[str, str]] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.request_id = request_id
        # (path, message) pairs from a 422 VALIDATION_FAILED response.
        self.field_errors = field_errors or []
