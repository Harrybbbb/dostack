from pathlib import Path

import pytest

from agentos_cli.config import ENV_CONFIG_HOME, config_dir


@pytest.fixture
def xdg(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.delenv(ENV_CONFIG_HOME, raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    return tmp_path


def test_new_installs_use_the_dostack_folder(xdg: Path) -> None:
    assert config_dir() == xdg / "dostack"


def test_an_existing_agentos_folder_keeps_working(xdg: Path) -> None:
    (xdg / "agentos").mkdir()
    assert config_dir() == xdg / "agentos"
    (xdg / "dostack").mkdir()
    assert config_dir() == xdg / "dostack"
