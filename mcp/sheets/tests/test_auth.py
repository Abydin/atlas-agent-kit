"""Tests for token-path resolution and token file permissions.

Upstream wrote token.json to a CWD-relative path at mode 0644. Both are
audit findings: a relative path means the token can land wherever the
process happened to be launched from, and 0644 makes it world-readable.
These tests prove TOKEN_PATH is forced absolute and the token file/parent
dir land at 0700/0600 regardless of the umask.
"""

import stat

import pytest

from sheets_mcp.auth import _token_path, _write_token


class _FakeCreds:
    def to_json(self) -> str:
        return '{"token": "fake-not-a-real-secret"}'


def test_relative_token_path_env_is_rejected(monkeypatch):
    monkeypatch.setenv("TOKEN_PATH", "relative/token.json")
    with pytest.raises(ValueError):
        _token_path()


def test_default_token_path_absolute(monkeypatch):
    monkeypatch.delenv("TOKEN_PATH", raising=False)
    path = _token_path()
    assert path.is_absolute()


def test_absolute_token_path_env_is_honored(tmp_path, monkeypatch):
    target = tmp_path / "custom" / "token.json"
    monkeypatch.setenv("TOKEN_PATH", str(target))
    assert _token_path() == target


def test_write_token_creates_parent_0700_and_file_0600(tmp_path):
    token_path = tmp_path / "atlas" / "sheets-mcp" / "token.json"
    _write_token(_FakeCreds(), token_path)

    parent_mode = stat.S_IMODE(token_path.parent.stat().st_mode)
    file_mode = stat.S_IMODE(token_path.stat().st_mode)

    assert parent_mode == 0o700
    assert file_mode == 0o600
    assert token_path.read_text() == '{"token": "fake-not-a-real-secret"}'
