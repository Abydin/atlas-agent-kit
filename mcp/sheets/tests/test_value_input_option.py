"""The write mode is RAW, always, with no caller-influenced escape hatch.

Upstream hardcoded valueInputOption='USER_ENTERED', so any cell value
beginning with '=' (e.g. an attacker-controlled Google Form submission
piped into the QA bug tracker sheet) becomes a LIVE formula --
IMPORTDATA/IMPORTRANGE/IMAGE then exfiltrate via Google's own servers,
so nothing anomalous ever leaves this machine.

Rewritten 2026-08-04 after a security review. The previous version had a
test literally named test_explicit_user_entered_override_is_honored, which
asserted that the dangerous mode still worked: it was testing the
vulnerability, not the fix. The caller here is the MODEL, and the model
reads attacker-controlled cells, so an override it can set is an injection
path. The override is gone. These tests lock that in.
"""

import inspect

from sheets_mcp.value_input_option import (
    DEFAULT_VALUE_INPUT_OPTION,
    VALUE_INPUT_OPTION,
    resolve_value_input_option,
)


def test_write_mode_is_raw():
    assert resolve_value_input_option() == "RAW"


def test_constants_agree_and_are_raw():
    assert VALUE_INPUT_OPTION == "RAW"
    assert DEFAULT_VALUE_INPUT_OPTION == "RAW"


def test_resolver_takes_no_arguments():
    """There must be nothing for a caller to influence.

    A parameter here is the whole finding: "explicit caller intent" is not a
    security control when the caller sits downstream of hostile input.
    """
    assert list(inspect.signature(resolve_value_input_option).parameters) == []


def test_user_entered_is_not_reachable_from_the_resolver():
    """No code path returns USER_ENTERED."""
    assert "USER_ENTERED" not in inspect.getsource(resolve_value_input_option)
