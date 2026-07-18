from __future__ import annotations

import os
import re
import sys
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[1]

# ---------------------------------------------------------------------------
# Retired Python engine quarantine
# ---------------------------------------------------------------------------
# Inferra's incident engine was originally implemented in Python under
# ``deprecated/python_packages`` (top-level packages: config, core, reasoning,
# runtime, storage, ai, collectors, web). That engine has been retired and
# reimplemented in the Rust workspace under ``src/``. The Python package tree is
# no longer shipped (it is removed / gitignored), so the large body of legacy
# Python tests that import those modules can no longer execute.
#
# These legacy tests are intentionally NOT deleted, but they must not masquerade
# as a live suite. We detect whether the retired package tree is actually
# present: when it is absent we skip collection of any test module that imports
# one of the retired top-level packages, so ``pytest`` collects and runs cleanly
# against the Rust-facing tests that remain live (e.g.
# ``tests/unit/test_rust_packaging_contracts.py`` and
# ``tests/integration/test_rust_api.py``). If the Python engine tree is ever
# restored, those tests become collectable again automatically.
_LEGACY_PY_PACKAGES = _REPO_ROOT / "deprecated" / "python_packages"
# Top-level packages that made up the retired Python engine (the directories
# under ``deprecated/python_packages``). Any test importing one of these targets
# the retired engine.
_RETIRED_TOP_LEVEL_PACKAGES = (
    "ai",
    "analysis",
    "cli_core",
    "collectors",
    "config",
    "core",
    "events",
    "explanation",
    "normalization",
    "reasoning",
    "runtime",
    "storage",
    "web",
)


def _legacy_engine_available() -> bool:
    """Return True only if the retired Python engine package tree is present.

    Set ``INFERRA_QUARANTINE_LEGACY_PY_TESTS=1`` to force the quarantine on even
    when a local copy of the retired tree happens to be present (useful for
    reproducing the CI / fresh-checkout behavior, where ``deprecated/`` is
    gitignored and therefore absent).
    """
    if os.environ.get("INFERRA_QUARANTINE_LEGACY_PY_TESTS", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }:
        return False
    if not _LEGACY_PY_PACKAGES.is_dir():
        return False
    return any((_LEGACY_PY_PACKAGES / pkg).is_dir() for pkg in _RETIRED_TOP_LEVEL_PACKAGES)


_LEGACY_ENGINE_AVAILABLE = _legacy_engine_available()

# Only wire the legacy import root onto sys.path when the retired engine is
# genuinely present. Inserting it unconditionally (as this file used to do)
# pointed at a deleted tree and made a dead suite look importable.
if _LEGACY_ENGINE_AVAILABLE and str(_LEGACY_PY_PACKAGES) not in sys.path:
    sys.path.insert(0, str(_LEGACY_PY_PACKAGES))


_LEGACY_IMPORT_RE = re.compile(
    r"^\s*(?:from|import)\s+(?:" + "|".join(_RETIRED_TOP_LEVEL_PACKAGES) + r")\b",
    re.MULTILINE,
)


def _imports_retired_engine(path: Path) -> bool:
    try:
        source = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return False
    return bool(_LEGACY_IMPORT_RE.search(source))


def pytest_ignore_collect(collection_path: Path, config: pytest.Config) -> bool | None:
    """Quarantine tests targeting the retired Python engine.

    When the legacy package tree is absent, any test module that imports one of
    the retired top-level packages is skipped at collection time so it does not
    surface as a spurious import error.
    """
    if _LEGACY_ENGINE_AVAILABLE:
        return None
    path = Path(collection_path)
    if path.is_file() and path.suffix == ".py" and path.name != "conftest.py":
        if _imports_retired_engine(path):
            return True
    return None


@pytest.fixture(autouse=True)
def _clear_argcomplete_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COMP_LINE", raising=False)
    monkeypatch.delenv("COMP_POINT", raising=False)
