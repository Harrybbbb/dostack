"""Local CLI configuration: where it lives, how values resolve, and how it is saved."""

from __future__ import annotations

import os
import re
import tomllib
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from urllib.parse import urlparse

DEFAULT_API_URL = "http://localhost:4000"
ENV_API_URL = "AGENTOS_API_URL"
ENV_CONFIG_HOME = "AGENTOS_CONFIG_HOME"

# Settable keys, as typed on the command line, mapped to their TOML key.
SETTABLE_KEYS = {"api-url": "api_url", "workspace": "workspace", "hotkey": "hotkey"}
WORKSPACE_SLUG = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,46})[a-z0-9]$")


class ConfigError(Exception):
    """Invalid configuration value or unreadable configuration file."""


class Source(StrEnum):
    FLAG = "--api-url flag"
    ENV = f"{ENV_API_URL} environment variable"
    FILE = "config file"
    DEFAULT = "default"


@dataclass(frozen=True)
class Resolved:
    value: str
    source: Source


def config_dir() -> Path:
    override = os.environ.get(ENV_CONFIG_HOME)
    if override:
        return Path(override)
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg) if xdg else Path.home() / ".config"
    # The product was called AgentOS; keep using an existing folder so nobody is logged out by the rename.
    legacy = base / "agentos"
    current = base / "dostack"
    return legacy if legacy.is_dir() and not current.exists() else current


def config_path() -> Path:
    return config_dir() / "config.toml"


def validate_api_url(value: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ConfigError(f"Invalid API URL {value!r}: expected an http(s) URL such as {DEFAULT_API_URL}.")
    if parsed.username or parsed.password:
        raise ConfigError("The API URL must not contain credentials.")
    return value.rstrip("/")


def load_file() -> dict[str, str]:
    path = config_path()
    if not path.exists():
        return {}
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as error:
        raise ConfigError(f"Could not read {path}: {error}") from error
    return {key: value for key, value in data.items() if isinstance(value, str)}


def save_value(key: str, value: str) -> Path:
    """Persists one key. The file is created with owner-only permissions."""
    if key not in SETTABLE_KEYS:
        raise ConfigError(f"Unknown key {key!r}. Settable keys: {', '.join(sorted(SETTABLE_KEYS))}.")
    if key == "api-url":
        value = validate_api_url(value)
    if key == "workspace" and not WORKSPACE_SLUG.match(value):
        raise ConfigError(f"Invalid workspace slug {value!r}.")
    if key == "hotkey":
        from agentos_cli.hotkey.shortcut import parse_shortcut

        try:
            parse_shortcut(value)
        except ValueError as error:
            raise ConfigError(str(error)) from error
        value = value.strip().lower()
    data = load_file()
    data[SETTABLE_KEYS[key]] = value

    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    body = "".join(f"{k} = {_toml_string(v)}\n" for k, v in sorted(data.items()))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(body)
    return path


def saved_hotkey() -> str | None:
    """The voice shortcut chosen with `dostack hotkey --keys` (or `config set hotkey`), if any."""
    return load_file().get("hotkey")


def current_workspace() -> str | None:
    """The default workspace slug set with `dostack workspace use`."""
    return load_file().get("workspace")


def resolve_api_url(flag: str | None = None) -> Resolved:
    """Precedence: --api-url flag, then AGENTOS_API_URL, then config file, then default."""
    if flag:
        return Resolved(validate_api_url(flag), Source.FLAG)
    env = os.environ.get(ENV_API_URL)
    if env:
        return Resolved(validate_api_url(env), Source.ENV)
    stored = load_file().get("api_url")
    if stored:
        return Resolved(validate_api_url(stored), Source.FILE)
    return Resolved(DEFAULT_API_URL, Source.DEFAULT)


def _toml_string(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'
