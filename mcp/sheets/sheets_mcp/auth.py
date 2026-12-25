"""OAuth credential loading, refresh, and storage.

Two audit findings from upstream drive this module's design:

1. It wrote token.json to a RELATIVE path (CWD-dependent) at mode 0644.
   A relative path means the token lands wherever the process happened to
   be launched from -- easy to lose track of, easy to accidentally commit,
   easy to end up somewhere world-readable. 0644 makes it group/world
   readable on top of that.
2. Credentials were never explicitly kept out of logs -- this module never
   logs or prints creds/token contents, full stop.

TOKEN_PATH (and GOOGLE_CREDENTIALS_PATH) must be absolute; we refuse a
relative value rather than silently resolving it against CWD. The token
file is written via os.open() with an explicit 0o600 mode and its parent
directory is created at 0o700, both independent of the process umask.
"""

from __future__ import annotations

import os
import pathlib

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow

from .allowlist import SCOPES

_DEFAULT_CONFIG_DIR = pathlib.Path.home() / ".config" / "atlas" / "sheets-mcp"
DEFAULT_TOKEN_PATH = _DEFAULT_CONFIG_DIR / "token.json"
DEFAULT_CREDENTIALS_PATH = _DEFAULT_CONFIG_DIR / "credentials.json"

_TOKEN_PATH_ENV_VAR = "TOKEN_PATH"
_CREDENTIALS_PATH_ENV_VAR = "GOOGLE_CREDENTIALS_PATH"


def _resolve_absolute_path_env(env_var: str, default: pathlib.Path) -> pathlib.Path:
    raw = os.environ.get(env_var)
    if not raw:
        return default
    path = pathlib.Path(raw).expanduser()
    if not path.is_absolute():
        raise ValueError(
            f"{env_var} must be an absolute path, got {raw!r}. "
            "A relative, CWD-dependent token path was an audit finding in "
            "the upstream server this replaces -- refusing rather than "
            "silently resolving it."
        )
    return path


def _token_path() -> pathlib.Path:
    return _resolve_absolute_path_env(_TOKEN_PATH_ENV_VAR, DEFAULT_TOKEN_PATH)


def _credentials_path() -> pathlib.Path:
    return _resolve_absolute_path_env(_CREDENTIALS_PATH_ENV_VAR, DEFAULT_CREDENTIALS_PATH)


def _write_token(creds, path: pathlib.Path) -> None:
    """Write the token as JSON at 0600, parent dir at 0700, atomically."""
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    data = creds.to_json().encode("utf-8")
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, data)
    finally:
        os.close(fd)
    os.replace(tmp_path, path)


def get_credentials() -> Credentials:
    """Load, refresh, or interactively obtain OAuth credentials.

    Never logs or prints credential/token contents.
    """
    token_path = _token_path()
    creds: Credentials | None = None
    if token_path.exists():
        creds = Credentials.from_authorized_user_file(str(token_path), SCOPES)

    if creds and creds.valid:
        return creds

    if creds and creds.expired and creds.refresh_token:
        creds.refresh(Request())
        _write_token(creds, token_path)
        return creds

    creds_path = _credentials_path()
    if not creds_path.exists():
        raise FileNotFoundError(
            f"No OAuth client credentials found at {creds_path}. "
            "Run the one-time setup described in README.md first."
        )
    flow = InstalledAppFlow.from_client_secrets_file(str(creds_path), SCOPES)
    creds = flow.run_local_server(port=0)
    _write_token(creds, token_path)
    return creds
