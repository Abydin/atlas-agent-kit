"""Tests that the security boundary is WIRED IN, not merely present.

Why this file exists: mutation testing showed that two changes could slip in
while a suite that only exercised allowlist.py in isolation stayed green:

  M3  delete assert_allowed(...) from all three tools
  M7  add 'auth/drive' to SCOPES

Unit tests of allowlist.py alone cannot show that server.py actually calls it.
A boundary that is defined but never consulted by the read/write paths is
the classic way an allowlist silently stops working.

These tests fail on both mutations.
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from sheets_mcp import server
from sheets_mcp.allowlist import SCOPES, AllowlistError
from sheets_mcp.value_input_option import VALUE_INPUT_OPTION


def _fn(tool):
    """Reach the undecorated callable behind @mcp.tool()."""
    return getattr(tool, "fn", tool)


ALL_TOOL_CALLS = [
    pytest.param(lambda: _fn(server.sheets_read)("evil-id", "A1:B2"), id="sheets_read"),
    pytest.param(
        lambda: _fn(server.sheets_write)("evil-id", "A1:B2", [["x"]]), id="sheets_write"
    ),
    pytest.param(lambda: _fn(server.sheets_list_tabs)("evil-id"), id="sheets_list_tabs"),
]


@pytest.mark.parametrize("call", ALL_TOOL_CALLS)
def test_no_tool_reaches_the_api_without_passing_the_gate(call, monkeypatch):
    """Every tool must raise BEFORE any Google client is constructed.

    Catches mutation M3: removing assert_allowed() from the tools.
    """
    monkeypatch.setenv("SHEETS_ALLOWLIST", "some-other-sheet-id")
    with patch.object(server, "_service") as fake_service:
        with pytest.raises(AllowlistError):
            call()
        # The assertion that actually matters: we never even built a client.
        fake_service.assert_not_called()


@pytest.mark.parametrize("call", ALL_TOOL_CALLS)
def test_no_tool_reaches_the_api_when_allowlist_is_unset(call, monkeypatch):
    """Unset allowlist must fail closed for every tool, not allow-all."""
    monkeypatch.delenv("SHEETS_ALLOWLIST", raising=False)
    with patch.object(server, "_service") as fake_service:
        with pytest.raises(AllowlistError):
            call()
        fake_service.assert_not_called()


def test_scope_is_spreadsheets_only_and_never_drive():
    """Catches mutation M7: widening SCOPES to include Drive.

    The Drive scope would put every non-spreadsheet file in the account in
    reach. The spreadsheets scope cannot touch Docs or PDFs at all. That
    property is the point of the narrow scope and must be locked down.
    """
    assert SCOPES == ["https://www.googleapis.com/auth/spreadsheets"]
    assert not any("drive" in s for s in SCOPES), (
        "Drive scope reintroduced. It puts every non-spreadsheet file in the "
        "account in reach."
    )


def test_write_mode_is_raw_and_not_model_controllable():
    """RAW only, and no tool parameter a poisoned cell could talk us into."""
    assert VALUE_INPUT_OPTION == "RAW"

    import inspect

    params = inspect.signature(_fn(server.sheets_write)).parameters
    assert "value_input_option" not in params, (
        "sheets_write must not expose a write-mode parameter. The caller is "
        "the model, and the model is downstream of attacker-controlled cells."
    )


def test_tool_surface_is_exactly_three_tools():
    """No share/search/create/delete/copy/batchUpdate ever creeps back in.

    Asks the live FastMCP registry rather than inspecting module globals,
    so this reflects what a client can actually call.
    """
    import asyncio

    registered = {t.name for t in asyncio.run(server.mcp.list_tools())}
    assert registered == {"sheets_read", "sheets_write", "sheets_list_tabs"}, (
        f"unexpected tool surface: {sorted(registered)}. share_spreadsheet and "
        "search_spreadsheets were the upstream exfiltration path."
    )


def test_sheets_write_schema_exposes_no_write_mode_parameter():
    """The model-facing schema must not offer a formula-injection knob."""
    import asyncio

    tools = {t.name: t for t in asyncio.run(server.mcp.list_tools())}
    props = tools["sheets_write"].inputSchema.get("properties", {})
    assert "value_input_option" not in props, (
        f"sheets_write schema exposes a write-mode parameter: {sorted(props)}"
    )
