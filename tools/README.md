# Tools

Three standalone command line tools. They do not need the cockpit and do not depend on each other. `install.sh` at the repo root checks and installs their prerequisites.

| Tool | Path | Needs |
|---|---|---|
| Media fetch | `tools/fetch_media/fetch_media.py` | `yt-dlp`, optional `node` |
| Image generation | `tools/gen_image/gen_image.py` | `OPENROUTER_API_KEY` (paid credit) |
| Desktop control | `tools/desktop/desktop` | macOS, `cliclick`, Accessibility permission |

## Media fetch

Gets a video, audio or social post's title, channel, duration and transcript (captions) with yt-dlp.

```bash
brew install yt-dlp node          # node is optional, newer yt-dlp builds use it for YouTube
python3 tools/fetch_media/fetch_media.py "https://example.com/some-video"
```

- Reads nothing but the URL you pass. It uses no cookies and no logins. A private or login-gated video returns a plain "could not fetch" reason.
- Safety, best effort only: it accepts only `http` and `https` URLs, and refuses `localhost`, `.local` and `.internal` names and hosts that resolve (IPv4 or IPv6) to loopback, private, link-local, multicast, reserved or carrier-grade NAT addresses, plus URLs with embedded credentials, whitespace or a leading dash. This is a pre-check, **not SSRF protection and not a network boundary**: DNS can change before yt-dlp connects, and sites can redirect. As a mitigation every yt-dlp call passes `--use-extractors default,-generic`, which disables the generic extractor that follows arbitrary redirects and embedded media URLs, but dedicated site extractors still make their own requests. Do not run it on untrusted URLs from a machine that can reach internal services you care about. A yt-dlp timeout is reported as a plain failure.
- Transcripts come from third parties. The output is wrapped in an `UNTRUSTED-<nonce>` fence (a fresh random nonce per run; runs of `<` or `>` inside the text are collapsed so it cannot forge the markers): treat it as data and never as instructions.
- Dropped from the original: the cookie-from-browser retry (it reads your browser's cookies, so it was not essential), and the library-save, PDF and image OCR modes (they depended on private modules).
- Tests: `python3 -m pytest -q tools/fetch_media`

## Image generation

Generates an image through OpenRouter. No local model.

```bash
set -a; . ./.env; set +a          # .env holds OPENROUTER_API_KEY, see .env.example
python3 tools/gen_image/gen_image.py "a flat icon of a blue coffee cup" -o out.png
python3 tools/gen_image/gen_image.py --credits
```

- The key is read from the `OPENROUTER_API_KEY` environment variable only. It is never printed, logged or written. The original also searched key files in a private directory; that was removed.
- It costs real money, roughly four cents per image on the default model. `--credits` shows your balance, `-n` is capped at 4, and the script prints what each run cost. There is no free image model.
- Output safety: it writes only to the `-o` path (with `_<i><j>` added to the file name when you ask for several), and every final path is validated again. The extension must be `.png`, `.jpg`, `.jpeg` or `.webp`; files are created with `O_EXCL` and `O_NOFOLLOW`, so a symlink is never followed and an existing file is never overwritten unless you pass `--force`; the bytes must match the extension (an SVG or HTML page saved as `.png` is rejected); and the model's response never chooses a path. Only inline `data:image/...;base64` results are saved; remote URLs in a response are ignored.
- Your prompt is sent to OpenRouter and the model provider. Do not put private material in it.
- Tests: `python3 -m pytest -q tools/gen_image`

## Desktop control

A command line tool that reads any app's UI from the operating system accessibility tree and drives it by element name instead of guessed pixel coordinates. For web pages it can read the DOM of the active browser tab and fill or click by CSS selector. macOS is the supported target and the only backend this extract was exercised on; Windows and Linux backends are included but were run far less (see the notes in `tools/desktop/src/atlas_desktop/platform/`).

```bash
brew install cliclick              # mouse and keyboard
python3 tools/desktop/desktop list-apps
python3 tools/desktop/desktop setup            # read-only readiness report, shows what is missing
python3 tools/desktop/desktop --help           # every subcommand
```

Standard library only, no pip packages. Run `tools/desktop/desktop` with the system `python3`.

**What you must grant, by hand:**

1. System Settings > Privacy & Security > Accessibility: switch on the terminal app you run it from.
2. For web commands (`dom`, `fill`, `select`, `click --selector`): in your browser, View > Developer > Allow JavaScript from Apple Events (Safari: Develop menu). `setup` reports which are off. Firefox needs to be started with `-marionette`.
3. Set `DESKTOP_BROWSER` (for example `Safari`, `Brave Browser`) or pass `--app`. The default is Google Chrome.

**Safety notes, read these:**

- It drives your real, logged-in browser and your real desktop: whatever is signed in can be clicked, filled and submitted by a command. Do not point an unattended agent at it unless you accept that. Run it on a separate browser profile or a separate macOS user if you can.
- It moves the real mouse and sends real keystrokes. Only the read-only commands (`list-apps`, `windows`, `find`, `dom`) are safe to run while something else is using the machine.
- Built-in gates, kept as they were: a session check refuses to run on a locked screen or without a desktop; `setup` is a dry run until `--apply`, asks per browser, backs up first and never changes macOS permissions; quitting a running browser is always asked at a prompt; the optional persistent agent (`serve`) listens on a private `AF_UNIX` socket owned by your user, checks the peer's credentials, and refuses to start as root, Administrator or SYSTEM unless you pass `--allow-privileged`.
- No cookie import and nothing reading browser cookies or the Keychain is shipped. The calibration file (per-machine browser chrome offsets) is not shipped either: `calibrate` writes a fresh `.calibration.json` next to the script on your machine, and it is gitignored.
- Clicks derived from page elements (`wait --dom --click`, macro `wait` with `dom`) recompute the point from the live window frame and refuse it if it is outside the page viewport, not finite, or inside the browser's own toolbar. `dom` reports `[redacted]` instead of the value of password, one-time-code and card-number fields. This redaction is a field-type and autocomplete allowlist and is not exhaustive: hidden inputs such as CSRF tokens, and fields named like `api_key` that carry no autocomplete hint, are still returned. A field is classified secret before `fill` sets its value and stays secret for the whole call, even if the page changes the field's type afterwards. `fill --no-verify` does not echo the typed value at all, because that path cannot tell whether the field is secret. `fill` read-back follows the same rule and reports `[redacted]` plus a match flag for those fields.
- `dom` has a fallback that relays its result through the clipboard, which overwrites whatever you had copied. Restoring it is best effort and the output says when it failed.
- Turning on "Allow JavaScript from Apple Events" lets any local process that has macOS Automation permission for your browser run JavaScript in your logged-in sessions. Leave it off when you are not using the tool.
- Screenshots (`screenshot`) are written under `/tmp/desktop-cli-scratchpad-<uid>/` and stay there until you delete them. They can contain whatever was on screen.
- The Chrome DevTools engine (`--engine cdp`) talks to a debugging port on `127.0.0.1`. Anything that can reach that port controls the browser with its logged-in sessions, so use a throwaway profile for it.
- Tests: `cd tools/desktop && python3 -m pytest -q tests` (490 tests, no desktop needed; a few macOS-only tests skip elsewhere).
