"""Tests for the spreadsheet allowlist gate.

The upstream server this replaces (xing5/mcp-google-sheets) had a
DRIVE_FOLDER_ID that looked like a sandbox boundary but was never actually
checked by the read/write tools. These tests exist to prove our replacement
does not repeat that mistake: every tool must go through assert_allowed(),
and an empty/unset allowlist must refuse everything (fail closed), never
default to "allow all".
"""

import pytest

from sheets_mcp.allowlist import AllowlistError, assert_allowed


ALLOWED_ID = "example-spreadsheet-id-0001"
OTHER_ID = "some-other-spreadsheet-id"


def test_allowlisted_id_is_accepted():
    # Should not raise.
    assert_allowed(ALLOWED_ID, allowlist=frozenset({ALLOWED_ID}))


def test_unlisted_id_is_rejected():
    with pytest.raises(AllowlistError):
        assert_allowed(OTHER_ID, allowlist=frozenset({ALLOWED_ID}))


def test_empty_allowlist_fails_closed():
    """An empty allowlist must reject everything, not allow everything."""
    with pytest.raises(AllowlistError):
        assert_allowed(ALLOWED_ID, allowlist=frozenset())


def test_unset_allowlist_env_fails_closed(monkeypatch):
    monkeypatch.delenv("SHEETS_ALLOWLIST", raising=False)
    with pytest.raises(AllowlistError):
        assert_allowed(ALLOWED_ID)


def test_allowlist_env_is_parsed_and_honored(monkeypatch):
    monkeypatch.setenv("SHEETS_ALLOWLIST", f"{ALLOWED_ID}, {OTHER_ID}")
    assert_allowed(ALLOWED_ID)
    assert_allowed(OTHER_ID)


def test_empty_spreadsheet_id_is_rejected():
    with pytest.raises(AllowlistError):
        assert_allowed("", allowlist=frozenset({ALLOWED_ID}))
