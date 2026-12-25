"""Spreadsheet allowlist gate.

This is the single boundary every tool in this server MUST call before
touching the Sheets API. The upstream server this replaces
(xing5/mcp-google-sheets) had a DRIVE_FOLDER_ID env var that *looked* like a
sandbox boundary but was only ever used as a listing default -- the actual
read/write tools never checked it, so any spreadsheet_id the model was
handed (including one injected via prompt injection from sheet content
itself) could be read or written. That is the specific mistake this module
exists to make structurally impossible: assert_allowed() is the only path
into the API client, and it fails closed.
"""

from __future__ import annotations

import os

# Spreadsheets-only scope. Deliberately NOT the Drive scope
# (https://www.googleapis.com/auth/drive) that upstream hardcoded --
# Drive scope would let this server (or anything that compromises it via
# a prompt-injection chain) reach Docs/PDFs/other files in the account,
# e.g. resumes and NDAs that have nothing to do with spreadsheets.
SPREADSHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets"
SCOPES = [SPREADSHEETS_SCOPE]

_ALLOWLIST_ENV_VAR = "SHEETS_ALLOWLIST"


class AllowlistError(PermissionError):
    """Raised when a spreadsheet_id is not on the SHEETS_ALLOWLIST boundary."""


def _parse_allowlist(raw: str | None) -> frozenset[str]:
    if not raw:
        return frozenset()
    return frozenset(item.strip() for item in raw.split(",") if item.strip())


def get_allowlist() -> frozenset[str]:
    """Read and parse SHEETS_ALLOWLIST from the environment."""
    return _parse_allowlist(os.environ.get(_ALLOWLIST_ENV_VAR))


def assert_allowed(spreadsheet_id: str, allowlist: frozenset[str] | None = None) -> None:
    """Raise AllowlistError unless spreadsheet_id is explicitly allowlisted.

    Fail closed: an empty or unset allowlist means NOTHING is permitted,
    never "allow all". Callers must not bypass this by calling the Sheets
    API client directly.
    """
    ids = get_allowlist() if allowlist is None else allowlist
    if not ids:
        raise AllowlistError(
            f"{_ALLOWLIST_ENV_VAR} is empty or unset -- refusing all "
            "spreadsheet access (fail closed by design)."
        )
    if not spreadsheet_id or spreadsheet_id not in ids:
        raise AllowlistError(
            f"spreadsheet_id {spreadsheet_id!r} is not in {_ALLOWLIST_ENV_VAR}."
        )
