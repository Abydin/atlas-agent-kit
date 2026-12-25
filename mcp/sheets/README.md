# sheets-mcp

A small Google Sheets MCP server with a fail-closed spreadsheet allowlist. It is
included as a worked example of a fail-closed allowlist MCP server: it exposes three tools
(`sheets_read`, `sheets_write`, `sheets_list_tabs`) and refuses every
spreadsheet id that is not listed in `SHEETS_ALLOWLIST`.

## Configure

| Variable | Meaning |
|---|---|
| `SHEETS_ALLOWLIST` | Comma separated spreadsheet ids the server may touch. Empty or unset means everything is refused. |
| `GOOGLE_CREDENTIALS_PATH` | Absolute path to your OAuth client credentials JSON (never commit it). |
| `TOKEN_PATH` | Absolute path where the OAuth token is stored. |

Auth uses the spreadsheets-only scope, not the full Drive scope.

## Run the tests

```bash
cd mcp/sheets
python3 -m venv .venv && . .venv/bin/activate
pip install -e . pytest
pytest
```

See `../mcp.example.json` for how to register it with an MCP client.
