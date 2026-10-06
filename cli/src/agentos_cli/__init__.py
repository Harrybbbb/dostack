"""DoStack command-line client. Talks only to the DoStack API, never to the database."""

from importlib.metadata import PackageNotFoundError, version

try:
    __version__ = version("agentos-cli")
except PackageNotFoundError:  # pragma: no cover - running from a source tree without install
    __version__ = "0.0.0"
