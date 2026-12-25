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


def js_reply(obj):
    return True, json.dumps(json.dumps(obj)), ""


@contextlib.contextmanager
def env(metrics=None, top=40, left=0, dpr=1.0, backing=1.0, under=True, page_elements=None):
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

        def fake_js(js, browser, *a, **k):
            if "elementFromPoint" in js:
                return js_reply({"ok": bool(under), "hit": "DIV" if not under else "BUTTON"})
            if "querySelectorAll" in js:
                return js_reply(page_elements or [])
            return js_reply({"outerW": 400, "outerH": 300, **metrics, "screenX": 100, "screenY": 100})
        p("_arc_execute_js", fake_js)
        p("_is_app_running", lambda b: True)
        yield clicks


def el(vx, vy, vw=10, vh=10):
    return {"tag": "BUTTON", "vx": vx, "vy": vy, "vw": vw, "vh": vh, "x": 999999, "y": 999999}


class DomClickBounds(unittest.TestCase):
    def test_click_lands_on_the_centre_not_the_corner(self):
        # dom_query's vx/vy are the element CENTRE; a 200x40 button centred at (150,60)
        with env() as clicks:
            out = desktop.click_dom_element_verified("Chrome", el(150, 60, vw=200, vh=40))
        self.assertTrue(out["ok"], out)
        self.assertEqual(clicks, [(100 + 150, 100 + 40 + 60)])

    def test_real_dom_query_output_large_and_small_element_click_at_centre(self):
        # raw page output in the shape _dom_element_extract_js produces (x,y are centres)
        page = [{"tag": "BUTTON", "text": "Big", "x": 160, "y": 90, "w": 200, "h": 40},
                {"tag": "BUTTON", "text": "Tiny", "x": 300, "y": 200, "w": 12, "h": 12}]
        with env(page_elements=page) as clicks:
            result = desktop.dom_query("Chrome", desktop.DEFAULT_DOM_SELECTOR, 50)
            self.assertNotIn("error", result)
            els = {e["text"]: e for e in result["elements"]}
            self.assertEqual((els["Big"]["vx"], els["Big"]["vy"], els["Big"]["vw"], els["Big"]["vh"]), (160, 90, 200, 40))
            for name, (cx, cy) in (("Big", (160, 90)), ("Tiny", (300, 200))):
                clicks.clear()
                out = desktop.click_dom_element_verified("Chrome", els[name])
                self.assertTrue(out["ok"], out)
                self.assertEqual(clicks, [(100 + cx, 100 + 40 + cy)], name)

    def test_refuses_when_another_element_is_under_the_point(self):
        with env(under=False) as clicks:
            out = desktop.click_dom_element_verified("Chrome", el(150, 60, vw=200, vh=40))
        self.assertEqual(out["reason"], "wrong-element-under-point")
        self.assertIn("error", out)
        self.assertEqual(clicks, [])

    def test_under_point_js_checks_tag_rect_and_ancestors(self):
        js = desktop._element_under_point_js("BUTTON", 150, 60, 200, 40)
        self.assertIn("elementFromPoint(cx,cy)", js)
        self.assertIn("parentElement", js)
        self.assertIn("n.tagName!==tag", js)

    def test_chrome_overrides_pass_through(self):
        seen = {}
        with env() as clicks:
            with mock.patch.object(desktop, "get_top_chrome",
                                   lambda b, f, m, override, *a: seen.update(top=override) or (40, True, "t", False)), \
                    mock.patch.object(desktop, "get_left_chrome",
                                      lambda b, f, m, override, *a: seen.update(left=override) or (0, True, "t", False)):
                desktop.click_dom_element_verified("Chrome", el(150, 60), top_chrome=55, left_chrome=7)
        self.assertEqual(seen, {"top": 55, "left": 7})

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
        self.assertEqual(src.count("click_dom_element_verified(browser, el, args.top_chrome"), 1)
        self.assertEqual(src.count("click_dom_element_verified(browser, el, action.get("), 1)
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


@unittest.skipUnless(shutil.which("node"), "node is needed to run the page JS")
class FillReadRedaction(unittest.TestCase):
    def read(self, wanted, **el):
        js = desktop._fill_read_js(wanted)
        fake = """
        const parent = {querySelector: () => null};
        const el = Object.assign({value: '', type: 'text', tagName: 'INPUT', parentElement: parent,
            getAttribute(n){return (this.attrs && this.attrs[n]) || null},
            closest(){return null},
            getBoundingClientRect(){return {x:1,y:1,width:10,height:10}}}, %s);
        global.document = {querySelector: () => el, getElementById: () => null};
        console.log(%s);
        """ % (json.dumps(el), js)
        r = subprocess.run(["node", "-e", fake], capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def test_plain_field_returns_value_and_match(self):
        out = self.read("alice", value="alice")
        self.assertEqual((out["value"], out["matches"], out["secret"]), ("alice", True, False))
        out = self.read("alice", value=" alice ")
        self.assertTrue(out["matches"])
        out = self.read("alice", value="bob")
        self.assertEqual((out["value"], out["matches"]), ("bob", False))

    def test_secret_fields_never_return_their_value(self):
        cases = [
            {"type": "password"},
            {"attrs": {"autocomplete": "current-password"}},
            {"attrs": {"autocomplete": "new-password"}},
            {"attrs": {"autocomplete": "one-time-code"}},
            {"attrs": {"autocomplete": "cc-number"}},
            {"attrs": {"autocomplete": "section-pay cc-exp"}},
        ]
        for extra in cases:
            out = self.read("hunter2", value="hunter2", **extra)
            self.assertEqual(out["value"], "[redacted]", extra)
            self.assertTrue(out["matches"], extra)
            self.assertTrue(out["secret"], extra)
            miss = self.read("hunter2", value="other-secret", **extra)
            self.assertEqual(miss["value"], "[redacted]")
            self.assertFalse(miss["matches"])
            self.assertNotIn("other-secret", json.dumps(miss))

    def test_wanted_text_is_embedded_safely(self):
        tricky = "a');process.exit(3);('"
        out = self.read(tricky, value=tricky)
        self.assertTrue(out["matches"])


class FillEnvelopeRedaction(unittest.TestCase):
    def run_fill(self, read_obj, wanted="hunter2"):
        def fake_js(js, browser, *a, **k):
            if "status:'read'" in js:
                return js_reply(read_obj)
            if "status:'set'" in js:
                return js_reply({"status": "set", "tag": "INPUT", "errorTextBefore": "",
                                 "rect": {"vx": 1, "vy": 1, "vw": 2, "vh": 2}})
            return js_reply({"status": "ok", "text": "Password"})
        with mock.patch.object(desktop, "_arc_execute_js", fake_js), \
                mock.patch.object(desktop, "_is_app_running", lambda b: True), \
                mock.patch.object(desktop.time, "sleep", lambda *_: None):
            return desktop.fill("Chrome", "input", None, 0, wanted)

    def test_success_on_a_secret_field_shows_no_value(self):
        out = self.run_fill({"status": "read", "value": "[redacted]", "matches": True, "secret": True,
                             "errorText": "", "rect": {"vx": 1, "vy": 1, "vw": 2, "vh": 2}})
        self.assertTrue(out["ok"])
        self.assertNotIn("hunter2", json.dumps(out))
        self.assertEqual(out["value"]["readback"], "[redacted]")

    def test_mismatch_on_a_secret_field_shows_no_value(self):
        out = self.run_fill({"status": "read", "value": "[redacted]", "matches": False, "secret": True,
                             "errorText": "", "rect": {"vx": 1, "vy": 1, "vw": 2, "vh": 2}})
        self.assertFalse(out["ok"])
        self.assertNotIn("hunter2", json.dumps(out))

    def test_plain_field_mismatch_still_reports_both_values(self):
        out = self.run_fill({"status": "read", "value": "bob", "matches": False, "secret": False,
                             "errorText": "", "rect": {"vx": 1, "vy": 1, "vw": 2, "vh": 2}}, wanted="alice")
        self.assertFalse(out["ok"])
        self.assertIn("bob", json.dumps(out))


if __name__ == "__main__":
    unittest.main()
