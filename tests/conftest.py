from __future__ import annotations

import importlib.util
import os
import re
from pathlib import Path

import pytest

# ---------------------------------------------------------------------------
# Legacy packaging-tooling guard
# ---------------------------------------------------------------------------
# The retired Python incident engine (and the large legacy test suite that
# exercised it) has been deleted; the shipping runtime is the Rust workspace
# under ``src/``. A few CLI-contract and Windows-service packaging tests still
# import the ``inferra_legacy`` developer-tooling package, which is not part of
# a fresh checkout (it only exists on machines where the legacy tooling is
# installed). Skip collection of those modules when the package is unavailable
# so ``pytest tests`` collects and runs cleanly everywhere.
#
# Set ``INFERRA_SKIP_LEGACY_TOOLING_TESTS=1`` to force the guard on even when
# ``inferra_legacy`` is importable locally (reproduces CI / fresh-checkout
# behavior).


def _legacy_tooling_available() -> bool:
    if os.environ.get("INFERRA_SKIP_LEGACY_TOOLING_TESTS", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }:
        return False
    return importlib.util.find_spec("inferra_legacy") is not None


_LEGACY_TOOLING_AVAILABLE = _legacy_tooling_available()

_LEGACY_IMPORT_RE = re.compile(r"^\s*(?:from|import)\s+inferra_legacy\b", re.MULTILINE)


def _imports_legacy_tooling(path: Path) -> bool:
    try:
        source = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return False
    return bool(_LEGACY_IMPORT_RE.search(source))


def pytest_ignore_collect(collection_path: Path, config: pytest.Config) -> bool | None:
    if _LEGACY_TOOLING_AVAILABLE:
        return None
    path = Path(collection_path)
    if path.is_file() and path.suffix == ".py" and path.name != "conftest.py":
        if _imports_legacy_tooling(path):
            return True
    return None


@pytest.fixture(autouse=True)
def _clear_argcomplete_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COMP_LINE", raising=False)
    monkeypatch.delenv("COMP_POINT", raising=False)
