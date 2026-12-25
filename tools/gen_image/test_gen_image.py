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
