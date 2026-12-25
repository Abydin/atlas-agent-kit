#!/usr/bin/env python3
"""Generate an image through OpenRouter. No local model, no extra install.

    python3 tools/gen_image/gen_image.py "a flat icon of a blue coffee cup" -o out.png
    python3 tools/gen_image/gen_image.py "..." --model google/gemini-3-pro-image -n 2 -o art.png
    python3 tools/gen_image/gen_image.py --credits
    python3 tools/gen_image/gen_image.py --list

The API key is read from the OPENROUTER_API_KEY environment variable only. It is
never printed, logged or written anywhere. Image generation costs money (about
4 cents per image on the default model at the time of writing): `--credits`
shows what is left, and the script prints the cost it was billed.

Output safety: files are written only to the path given with -o (with a
numeric suffix on the file name when more than one image is produced). The
extension must be .png, .jpg, .jpeg or .webp. Every final path is validated,
created with O_EXCL and O_NOFOLLOW (an existing file is never overwritten
unless you pass --force, and a symlink is never followed), the bytes must match
the extension (an SVG or HTML page saved as .png is rejected), and the model's
response is never used to choose a path.
"""
import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

API = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = "google/gemini-2.5-flash-image"
ALLOWED_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp")
MAX_N = 4


def load_key(environ=None):
    environ = os.environ if environ is None else environ
    key = (environ.get("OPENROUTER_API_KEY") or "").strip()
    if not key:
        sys.exit("OPENROUTER_API_KEY is not set. Export it in your shell or put it in .env and load it.")
    return key


def safe_out_path(raw):
    """Validate -o. Returns a Path, or raises ValueError."""
    if not raw or "\x00" in raw:
        raise ValueError("empty or invalid output path")
    p = Path(raw).expanduser()
    if p.suffix.lower() not in ALLOWED_SUFFIXES:
        raise ValueError(f"output must end in one of {', '.join(ALLOWED_SUFFIXES)}")
    if p.is_symlink():
        raise ValueError("output path is a symlink; refusing to write through it")
    if p.exists() and not p.is_file():
        raise ValueError("output path exists and is not a regular file")
    if p.parent.is_symlink():
        raise ValueError("output directory is a symlink; refusing")
    return p


def numbered(out, i, j, single):
    """File name for image j of request i, always next to `out`."""
    if single:
        return out
    return out.with_name(f"{out.stem}_{i}{j}{out.suffix}")


MAGIC = {
    ".png": (b"\x89PNG\r\n\x1a\n",),
    ".jpg": (b"\xff\xd8\xff",),
    ".jpeg": (b"\xff\xd8\xff",),
    ".webp": (b"RIFF",),
}


def bytes_match_suffix(data, suffix):
    """True if `data` starts like an image of the type the extension claims."""
    heads = MAGIC.get(suffix.lower())
    if not heads or not data.startswith(heads):
        return False
    if suffix.lower() == ".webp":
        return data[8:12] == b"WEBP"
    return True


def write_image(path, data, force=False):
    """Validate the final path, then create the file without following symlinks."""
    path = safe_out_path(str(path))
    if not bytes_match_suffix(data, path.suffix):
        raise ValueError(f"image bytes do not match the {path.suffix} extension (not writing)")
    flags = os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW
    flags |= os.O_TRUNC if force else os.O_EXCL
    try:
        fd = os.open(path, flags, 0o644)
    except FileExistsError:
        raise ValueError(f"{path} already exists; pass --force to overwrite") from None
    except OSError as e:
        raise ValueError(f"cannot create {path}: {e.strerror}") from None
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    return path


def decode_data_url(url):
    """Bytes from a `data:image/...;base64,` URL, or None if it is anything else."""
    if not url.startswith("data:image/") or ";base64," not in url:
        return None
    try:
        return base64.b64decode(url.split(",", 1)[1], validate=True)
    except ValueError:
        return None


def call(path, key, payload=None, opener=urllib.request.urlopen):
    req = urllib.request.Request(
        API + path,
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        method="POST" if payload is not None else "GET")
    try:
        return json.load(opener(req, timeout=180))
    except urllib.error.HTTPError as e:
        # Report the status and a short body, never the request headers.
        sys.exit(f"OpenRouter HTTP {e.code}: {e.read().decode(errors='replace')[:300]}")


def build_parser():
    ap = argparse.ArgumentParser(description="Generate images via OpenRouter.")
    ap.add_argument("prompt", nargs="?", help="what to draw")
    ap.add_argument("-o", "--out", default="image.png", help="output path (default image.png)")
    ap.add_argument("-m", "--model", default=DEFAULT_MODEL)
    ap.add_argument("-n", type=int, default=1, help=f"how many images to request (1 to {MAX_N})")
    ap.add_argument("--force", action="store_true", help="overwrite an existing output file")
    ap.add_argument("--credits", action="store_true", help="show remaining credit and exit")
    ap.add_argument("--list", action="store_true", help="list image-capable models and exit")
    return ap


def main(argv=None):
    ap = build_parser()
    a = ap.parse_args(argv)
    if not 1 <= a.n <= MAX_N:
        ap.error(f"-n must be between 1 and {MAX_N}")
    if not (a.credits or a.list):
        if not a.prompt:
            ap.error("a prompt is required unless you pass --credits or --list")
        try:
            out = safe_out_path(a.out)
        except ValueError as e:
            ap.error(str(e))
    key = load_key()

    if a.credits:
        d = call("/credits", key)["data"]
        left = d["total_credits"] - d["total_usage"]
        print(f"credit ${left:.2f} left of ${d['total_credits']:.2f}")
        return 0
    if a.list:
        d = json.load(urllib.request.urlopen(API + "/models", timeout=60))
        for m in d["data"]:
            outs = (m.get("architecture") or {}).get("output_modalities") or []
            if "image" in [str(x).lower() for x in outs]:
                print(" ", m["id"])
        return 0

    out.parent.mkdir(parents=True, exist_ok=True)
    total, written = 0.0, []
    for i in range(a.n):
        r = call("/chat/completions", key, {
            "model": a.model,
            "messages": [{"role": "user", "content": a.prompt}],
            "modalities": ["image", "text"]})
        total += (r.get("usage") or {}).get("cost", 0.0)
        imgs = r["choices"][0]["message"].get("images") or []
        if not imgs:
            txt = (r["choices"][0]["message"].get("content") or "")[:200]
            print(f"  no image returned. model said: {txt!r}", file=sys.stderr)
            continue
        for j, im in enumerate(imgs):
            data = decode_data_url(im.get("image_url", {}).get("url", ""))
            if data is None:
                print("  skipped a response entry that was not an inline image", file=sys.stderr)
                continue
            try:
                p = write_image(numbered(out, i, j, single=(a.n == 1 and len(imgs) == 1)), data, force=a.force)
            except ValueError as e:
                print(f"  not written: {e}", file=sys.stderr)
                continue
            written.append(p)
            print(f"  wrote {p}  ({len(data)} bytes)")
    if not written:
        sys.exit("no images were produced")
    print(f"cost ${total:.4f} for {len(written)} image(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
