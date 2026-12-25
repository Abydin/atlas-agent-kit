"""DOM-derived clicks go through the bounds-checked path; secret fields are redacted."""

import contextlib
import importlib.machinery
import importlib.util
import json
import pathlib
import shutil
import subprocess
import sys
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_loader(
    "atlas_desktop_domclick", importlib.machinery.SourceFileLoader("atlas_desktop_domclick", str(ROOT / "desktop")))
desktop = importlib.util.module_from_spec(_spec)
sys.modules["atlas_desktop_domclick"] = desktop
_spec.loader.exec_module(desktop)


@contextlib.contextmanager
def env(metrics=None, top=40, left=0, dpr=1.0, backing=1.0):
    if metrics is None:
        metrics = {"dpr": dpr, "innerW": 400, "innerH": 260}
    clicks = []
    with contextlib.ExitStack() as s:
        p = lambda name, fn: s.enter_context(mock.patch.object(desktop, name, fn))  # noqa: E731
        p("_arc_window_geometry", lambda b: {"x": 100, "y": 100, "w": 400, "h": 300})
        p("_dom_window_metrics", lambda b: metrics)
        p("_check_js_geometry_against_ax", lambda m, f: (True, {}))
        p("resolve_window_display", lambda b: None)
        p("get_top_chrome", lambda *a: (top, True, "t", False))
        p("get_left_chrome", lambda *a: (left, True, "t", False))
        p("warn_if_uncalibrated", lambda *a: None)
        p("_screen_backing_scale_factor", lambda f: (backing, True, 0))
        p("run_jxa_ax", lambda *a, **k: {"ok": True})
        s.enter_context(mock.patch.object(
            desktop.PLATFORM, "click_xy", lambda x, y, **kw: clicks.append((x, y)) or {"ok": True}))
        s.enter_context(mock.patch.object(desktop.time, "sleep", lambda *_: None))
        yield clicks


def el(vx, vy, vw=10, vh=10):
    return {"tag": "BUTTON", "vx": vx, "vy": vy, "vw": vw, "vh": vh, "x": 999999, "y": 999999}


class DomClickBounds(unittest.TestCase):
    def test_click_uses_recomputed_point_not_the_stale_absolute_xy(self):
        with env() as clicks:
            out = desktop.click_dom_element_verified("Chrome", el(100, 50))
        self.assertTrue(out["ok"])
        self.assertEqual(clicks, [(100 + 105, 100 + 40 + 55)])

    def test_refuses_outside_viewport(self):
        for vx, vy in ((-20, 50), (1000, 50), (100, -30), (100, 5000)):
            with env() as clicks:
                out = desktop.click_dom_element_verified("Chrome", el(vx, vy))
            self.assertIn("error", out)
            self.assertEqual(out["reason"], "outside-viewport")
            self.assertEqual(clicks, [])

    def test_refuses_non_finite_and_non_numeric(self):
        for bad in (float("nan"), float("inf"), "abc", None):
            with env() as clicks:
                out = desktop.click_dom_element_verified("Chrome", el(bad, 10))
            self.assertIn("error", out, bad)
            self.assertEqual(clicks, [])

    def test_refuses_without_viewport_metrics(self):
        with env(metrics={"dpr": 1.0}) as clicks:
            out = desktop.click_dom_element_verified("Chrome", el(10, 10))
        self.assertEqual(out["reason"], "no-viewport-size")
        self.assertEqual(clicks, [])

    def test_refuses_element_without_viewport_rect(self):
        with env() as clicks:
            out = desktop.click_dom_element_verified("Chrome", {"tag": "A", "x": 5, "y": 5})
        self.assertIn("error", out)
        self.assertEqual(clicks, [])

    def test_absurd_zoom_is_clamped(self):
        # dpr 40 would scale a click 40x; the clamp keeps it at 5x and the bounds check refuses it
        with env(dpr=40.0) as clicks:
            out = desktop.click_dom_element_verified("Chrome", el(300, 200))
        self.assertEqual(out["reason"], "point-out-of-bounds")
        self.assertEqual(clicks, [])

    def test_wait_dom_click_and_macro_use_the_verified_path(self):
        src = (ROOT / "desktop").read_text()
        self.assertNotIn('click_xy(el["x"], el["y"])', src)
        self.assertEqual(src.count("click_dom_element_verified(browser, el)"), 3)  # def + 2 callers
        self.assertEqual(src, (ROOT / "src/atlas_desktop/cli.py").read_text())


@unittest.skipUnless(shutil.which("node"), "node is needed to run the extraction JS")
class DomRedaction(unittest.TestCase):
    def run_js(self, els, with_pointer):
        js = desktop._dom_element_extract_js("input,button", 50, include_pointer_scan=with_pointer)
        fake = """
        const mk = (o) => Object.assign({innerText:'', value:'', placeholder:'', type:'text',
            tagName:'INPUT', getAttribute(n){return this.attrs&&this.attrs[n]||null},
            getBoundingClientRect(){return {x:1,y:1,width:10,height:10}}}, o);
        const els = %s.map(mk);
        global.document = {querySelectorAll: () => els};
        global.window = {getComputedStyle: () => ({cursor: 'pointer'})};
        console.log(%s);
        """ % (json.dumps(els), js)
        r = subprocess.run(["node", "-e", fake], capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def check(self, with_pointer):
        out = self.run_js([
            {"type": "password", "value": "hunter2"},
            {"value": "visible", "attrs": {"autocomplete": "current-password"}},
            {"value": "n1", "attrs": {"autocomplete": "new-password"}},
            {"value": "123456", "attrs": {"autocomplete": "one-time-code"}},
            {"value": "4111", "attrs": {"autocomplete": "cc-number"}},
            {"value": "4111", "attrs": {"autocomplete": "section-pay cc-exp"}},
            {"value": "alice", "attrs": {"autocomplete": "username"}},
            {"tagName": "BUTTON", "innerText": "Sign in"},
        ], with_pointer)
        texts = [e["text"] for e in out]
        self.assertEqual(texts[:6], ["[redacted]"] * 6)
        self.assertEqual(texts[6], "alice")
        self.assertEqual(texts[7], "Sign in")
        for secret in ("hunter2", "123456", "4111", "n1"):
            self.assertNotIn(secret, json.dumps(out))

    def test_primary_branch(self):
        self.check(False)

    def test_pointer_scan_branch(self):
        self.check(True)


if __name__ == "__main__":
    unittest.main()
