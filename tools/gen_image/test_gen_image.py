import base64
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
import gen_image as gi  # noqa: E402


class OutPath(unittest.TestCase):
    def test_accepts_image_suffixes(self):
        with tempfile.TemporaryDirectory() as td:
            for n in ("a.png", "a.JPG", "a.jpeg", "a.webp"):
                self.assertEqual(gi.safe_out_path(os.path.join(td, n)).name, n)

    def test_rejects_other_suffixes_and_empty(self):
        for bad in ("", "out", "out.sh", "out.png.sh", "~/.zshrc", "out.txt"):
            with self.assertRaises(ValueError):
                gi.safe_out_path(bad)

    def test_rejects_symlinks_and_directories(self):
        with tempfile.TemporaryDirectory() as td:
            target = Path(td) / "real.png"
            target.write_bytes(b"x")
            link = Path(td) / "link.png"
            link.symlink_to(target)
            with self.assertRaises(ValueError):
                gi.safe_out_path(str(link))
            d = Path(td) / "dir.png"
            d.mkdir()
            with self.assertRaises(ValueError):
                gi.safe_out_path(str(d))
            ld = Path(td) / "linkdir"
            ld.symlink_to(Path(td))
            with self.assertRaises(ValueError):
                gi.safe_out_path(str(ld / "x.png"))

    def test_numbered_stays_next_to_out(self):
        out = Path("/tmp/x/art.png")
        self.assertEqual(gi.numbered(out, 0, 0, True), out)
        self.assertEqual(gi.numbered(out, 1, 2, False), Path("/tmp/x/art_12.png"))
        self.assertEqual(gi.numbered(out, 0, 0, False).parent, out.parent)

    def test_number_cannot_escape_via_name(self):
        p = gi.numbered(Path("/tmp/x/..%2f.png"), 0, 1, False)
        self.assertEqual(p.parent, Path("/tmp/x"))


PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 8


class Write(unittest.TestCase):
    def test_writes_and_refuses_overwrite_without_force(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "a.png"
            gi.write_image(p, PNG)
            self.assertEqual(p.read_bytes(), PNG)
            with self.assertRaises(ValueError):
                gi.write_image(p, PNG + b"x")
            self.assertEqual(p.read_bytes(), PNG)
            gi.write_image(p, PNG + b"x", force=True)
            self.assertEqual(p.read_bytes(), PNG + b"x")

    def test_symlink_at_numbered_path_is_not_followed(self):
        with tempfile.TemporaryDirectory() as td:
            victim = Path(td) / "victim.txt"
            victim.write_text("keep")
            (Path(td) / "out_00.png").symlink_to(victim)
            for force in (False, True):
                with self.assertRaises(ValueError):
                    gi.write_image(Path(td) / "out_00.png", PNG, force=force)
            self.assertEqual(victim.read_text(), "keep")

    def test_rejects_bytes_that_do_not_match_extension(self):
        with tempfile.TemporaryDirectory() as td:
            for data in (b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"<html></html>", b"MZ..."):
                with self.assertRaises(ValueError):
                    gi.write_image(Path(td) / "a.png", data)
            with self.assertRaises(ValueError):
                gi.write_image(Path(td) / "a.webp", b"RIFF0000AVI ")
            gi.write_image(Path(td) / "ok.webp", b"RIFF\x00\x00\x00\x00WEBPxxxx")
            gi.write_image(Path(td) / "ok.jpg", b"\xff\xd8\xff\xe0")
            self.assertEqual(sorted(os.listdir(td)), ["ok.jpg", "ok.webp"])


class FakeApi(unittest.TestCase):
    def run_n(self, td, n, extra=()):
        data = "data:image/png;base64," + base64.b64encode(PNG).decode()
        resp = {"choices": [{"message": {"images": [{"image_url": {"url": data}}]}}], "usage": {"cost": 0.01}}
        orig = gi.call
        gi.call = lambda *a, **k: resp
        os.environ["OPENROUTER_API_KEY"] = "test-key-not-real"
        try:
            return gi.main(["a cat", "-o", os.path.join(td, "out.png"), "-n", str(n), *extra])
        finally:
            gi.call = orig
            del os.environ["OPENROUTER_API_KEY"]

    def test_n_greater_than_one_writes_numbered_files_only_next_to_out(self):
        with tempfile.TemporaryDirectory() as td:
            self.assertEqual(self.run_n(td, 3), 0)
            self.assertEqual(sorted(os.listdir(td)), ["out_00.png", "out_10.png", "out_20.png"])

    def test_numbered_symlink_is_skipped_not_followed(self):
        with tempfile.TemporaryDirectory() as td:
            victim = Path(td) / "victim.txt"
            victim.write_text("keep")
            (Path(td) / "out_00.png").symlink_to(victim)
            self.run_n(td, 2)
            self.assertEqual(victim.read_text(), "keep")
            self.assertTrue((Path(td) / "out_10.png").exists())

    def test_existing_output_is_kept_without_force(self):
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "out.png").write_bytes(b"old")
            with self.assertRaises(SystemExit):
                self.run_n(td, 1)
            self.assertEqual((Path(td) / "out.png").read_bytes(), b"old")
            self.assertEqual(self.run_n(td, 1, ["--force"]), 0)


class Data(unittest.TestCase):
    def test_decode_data_url(self):
        good = "data:image/png;base64," + base64.b64encode(b"abc").decode()
        self.assertEqual(gi.decode_data_url(good), b"abc")
        for bad in ("http://example.com/a.png", "file:///etc/passwd", "data:text/html;base64,AAAA",
                    "data:image/png;base64,@@@", "data:image/png,raw"):
            self.assertIsNone(gi.decode_data_url(bad))


class Key(unittest.TestCase):
    def test_key_comes_from_env_only(self):
        self.assertEqual(gi.load_key({"OPENROUTER_API_KEY": " k "}), "k")
        with self.assertRaises(SystemExit):
            gi.load_key({})

    def test_missing_key_message_has_no_value(self):
        try:
            gi.load_key({"OPENROUTER_API_KEY": ""})
        except SystemExit as e:
            self.assertNotIn("sk-", str(e))


class Cli(unittest.TestCase):
    def run_main(self, argv, env_key=None):
        old = os.environ.pop("OPENROUTER_API_KEY", None)
        if env_key:
            os.environ["OPENROUTER_API_KEY"] = env_key
        try:
            return gi.main(argv)
        finally:
            os.environ.pop("OPENROUTER_API_KEY", None)
            if old is not None:
                os.environ["OPENROUTER_API_KEY"] = old

    def test_validation_happens_before_any_network_or_key(self):
        for argv in (["prompt", "-o", "x.sh"], ["prompt", "-n", "0"], ["prompt", "-n", "99"], []):
            with self.assertRaises(SystemExit) as cm:
                self.run_main(argv)
            self.assertEqual(cm.exception.code, 2)

    def test_no_key_exits_without_network(self):
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(SystemExit) as cm:
                self.run_main(["a cat", "-o", os.path.join(td, "a.png")])
            self.assertIn("OPENROUTER_API_KEY", str(cm.exception))
            self.assertEqual(os.listdir(td), [])


if __name__ == "__main__":
    unittest.main()
