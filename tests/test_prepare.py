import fcntl
from hashlib import sha256
from pathlib import Path
import io
import json
import os
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import prepare


class HandoffReleaseTests(unittest.TestCase):
    def test_only_active_local_frames_publish_a_handoff_topic(self):
        source = b"\n".join(target for target, _ in prepare.HANDOFF_VIEW_PATCH)
        patched = prepare.add_handoff_view_markers(source)
        self.assertIn(b'c&&u.route.routeKind==="local-thread"', patched)
        self.assertIn(b'I&&x.route.routeKind==="local-thread"', patched)
        self.assertEqual(patched.count(b"data-cpn-active-topic"), 2)

    def test_unknown_native_view_contract_is_rejected(self):
        with self.assertRaises(prepare.ArchiveError):
            prepare.add_handoff_view_markers(b"unknown view")

    def test_mode_markers_are_published_only_by_active_views(self):
        source = b"\n".join(target for target, _ in prepare.HANDOFF_VIEW_PATCH)
        for view in (source, prepare.add_handoff_view_markers(source)):
            patched = prepare.add_pane_view_markers(view)
            self.assertIn(b'"data-cpn-route-kind":c?u.route.routeKind:void 0', patched)
            self.assertIn(b'"data-cpn-route-kind":I?x.route.routeKind:void 0', patched)
            self.assertEqual(patched.count(b"data-cpn-active-topic"), view.count(b"data-cpn-active-topic"))

    def test_native_unload_allows_the_same_project_topic_to_resume_again(self):
        source = b'updateConversationState(id,e=>{delete e.passiveTurnId,e.threadRuntimeStatus=a});'
        patched = prepare.mark_released_topics(source, b'"/work/project"', b"a")
        self.assertIn(b'e.threadRuntimeStatus=a;if("notLoaded"===a.type&&e.cwd==="/work/project")', patched)
        self.assertIn(b'e.resumeState="needs_resume"', patched)

    def test_isolate_product_mode_removes_cross_mode_guard_and_marks_mode(self):
        source = b"\n".join(target for target, _ in prepare.MODE_SWITCH_PATCH)
        patched = prepare.isolate_product_mode(source)
        self.assertNotIn(b'let g=e.get(D.o);', patched)
        self.assertIn(b'document.documentElement.dataset.cpnProductMode=r', patched)
        self.assertIn(b'document.documentElement.dataset.cpnSidebarMode!==O', patched)
        self.assertIn(b'cpnProductMode=cpnSidebarOverride==null||A||f?O:cpnNativeMode', patched)

    def test_workspace_native_new_chat_uses_explicit_composer_mode(self):
        _, patch = next(pair for pair in prepare.PANE_NAVIGATION_PATCH if b'function cpnWorkspaceNavigation(' in pair[1])
        navigation = patch[patch.index(b'function cpnWorkspaceNavigation('):patch.index(b'function dv()')]
        source = rb"""
import assert from 'node:assert/strict';
const window = new EventTarget();
const document = { documentElement: { dataset: { cpnFocusedMode: 'work' } } };
const dm = { l: 'mode' };
const df = { cpnSidebarOverride: 'sidebar' };
const values = new Map([[dm.l, 'codex']]);
const store = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
const calls = [];
const dp = { startNewConversation: (_store, options) => calls.push(options) };
let cleanup;
const p = { useLayoutEffect: callback => callback(), useEffect: callback => { cleanup = callback(); } };
""" + navigation + rb"""
cpnWorkspaceNavigation(store, () => {}, 'allowed', 'work');
assert.equal(document.documentElement.dataset.cpnHomeMode, 'work');
assert.equal(values.get('sidebar'), 'work');
window.dispatchEvent(new CustomEvent('cpn-pane-new-chat', { detail: 'work' }));
window.dispatchEvent(new CustomEvent('cpn-pane-new-chat', { detail: 'codex' }));
assert.deepEqual(calls, [
  { activeProject: null, cpnPaneHomeMode: 'work', selectChat: true },
  { activeProject: null, cpnPaneHomeMode: 'codex', selectChat: false },
]);
assert.equal(values.get(dm.l), 'codex');
window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
assert.equal(values.get('sidebar'), null);
cleanup();
window.dispatchEvent(new CustomEvent('cpn-pane-new-chat', { detail: 'work' }));
assert.equal(calls.length, 2);
"""
        subprocess.run(["node", "--input-type=module"], input=source, check=True)

    def test_workspace_history_patch_wraps_both_native_handlers_and_toolbar_flags(self):
        source = b"\n".join(target for target, _ in prepare.PANE_HISTORY_PATCH)
        updated = prepare.isolate_product_mode(source, prepare.PANE_HISTORY_PATCH)
        self.assertIn(b'requestPaneHistory("back",b)', updated)
        self.assertIn(b'requestPaneHistory("forward",x)', updated)
        self.assertIn(b'usePaneNavigationHandler(p,b,x,P)', updated)
        self.assertIn(b'[g,v]=usePaneHistoryControls(d,tR.L(s.W(tD.R,-1)),tR.L(s.W(tD.R,1)))', updated)

    def test_workspace_sidebar_patch_keeps_destinations_wired_to_native_router(self):
        source = b"\n".join(target for target, _ in prepare.PANE_SIDEBAR_PATCH)
        updated = prepare.isolate_product_mode(source, prepare.PANE_SIDEBAR_PATCH)
        self.assertIn(b'm=usePaneSidebarNavigate(d,u.Ic())', updated)
        self.assertIn(b'D=usePaneSidebarDestinations(d,cpnDestinations)', updated)
        self.assertIn(b'if(requestSidebarPage(o,t))rU.o(g,o,t)', updated)

    def test_split_mode_switch_changes_sidebar_without_changing_native_mode_or_route(self):
        original, handler = next(pair for pair in prepare.MODE_SWITCH_PATCH
                                 if pair[0] == prepare.MODE_SWITCH_HANDLER)
        self.assertTrue(original.endswith(b'c&&Q(e,Promise.resolve());return}'))
        source = rb"""
import assert from 'node:assert/strict';
const window = new EventTarget();
let listeners = 0;
const origAdd = window.addEventListener.bind(window);
window.addEventListener = (type, fn, opts) => { listeners++; return origAdd(type, fn, opts); };
const selections = [];
origAdd('cpn-sidebar-mode-selected', event => selections.push(event.detail));
let splitOpen = true;
const document = { documentElement: { matches: () => splitOpen } };
const cpnSidebarOverride = Symbol();
const cpnSidebarReset = new WeakSet();
const P = { l: Symbol() };
const values = new Map([[P.l, 'work'], [cpnSidebarOverride, null]]);
const store = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
const calls = [];
const U = { X: Symbol(), U: () => calls.push('change topic settings') };
const v = { x: Symbol() };
const l = { p: '/access' };
const Q = () => {};
""" + handler + rb"""
  calls.push('change native product mode');
}
function switchMode(currentMode, nextMode, codexLocalAccessStatus = 'allowed', openHome = false) {
  Y(store, { currentMode, nextMode, codexLocalAccessStatus, openHome,
    navigate: () => calls.push('navigate'), startNewConversation: () => calls.push('new chat') });
}
switchMode('work', 'codex');
assert.equal(values.get(cpnSidebarOverride), 'codex');
assert.equal(listeners, 1);
switchMode('codex', 'work');
assert.equal(values.get(cpnSidebarOverride), null);
switchMode('work', 'codex');
assert.equal(values.get(cpnSidebarOverride), 'codex');
assert.equal(listeners, 1);
// Second caller (df.H) passes native mode 'work' even while override is 'codex'
switchMode('work', 'work');
assert.equal(values.get(cpnSidebarOverride), null);
switchMode('work', 'codex');
switchMode('work', 'codex', 'denied');
assert.equal(values.get(cpnSidebarOverride), 'codex');
assert.deepEqual(selections, ['codex', 'work', 'codex', 'work', 'codex']);
assert.deepEqual(calls, []);
window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
assert.equal(values.get(cpnSidebarOverride), null);
switchMode('work', 'codex');
assert.equal(values.get(cpnSidebarOverride), 'codex');
assert.equal(listeners, 2);
window.dispatchEvent(new Event('cpn-reset-split-sidebar-mode'));
assert.equal(values.get(cpnSidebarOverride), null);
switchMode('work', 'codex', 'allowed', true);
assert.deepEqual(calls.splice(0), ['change topic settings', 'change native product mode']);
splitOpen = false;
switchMode('work', 'codex');
assert.deepEqual(calls, ['change topic settings', 'change native product mode']);
"""
        subprocess.run(["node", "--input-type=module"], input=source, check=True)

    def test_isolate_product_mode_rejects_unknown_bundle(self):
        with self.assertRaises(prepare.ArchiveError):
            prepare.isolate_product_mode(b"unknown mode switch")

    def test_scheme_a_labels_cloud_chatgpt_chats_as_desktop_usage(self):
        self.assertIn(b'"chatgpt"', Path(prepare.__file__).read_bytes())

scan_mounts = prepare.mounted_cache_names


def fixture_archive(entries):
    tree = {"files": {}}
    packed = bytearray()
    for name, data in entries.items():
        *parents, leaf = name.split("/")
        files = tree["files"]
        for part in parents:
            files = files.setdefault(part, {"files": {}})["files"]
        files[leaf] = {"offset": str(len(packed)), "size": len(data)}
        packed.extend(data)
    output = io.BytesIO()
    prepare.write_header(output, tree)
    output.write(packed)
    return output.getvalue()


class OverlayTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        # Fixture archives are only mounted by tests with explicit mountinfo.
        parent_mounts = patch.object(prepare, "mounted_cache_names", return_value=set())
        parent_mounts.start()
        self.addCleanup(parent_mounts.stop)
        self.system = self.root / "system"
        self.system.mkdir()
        self.cache = self.root / "cache"
        self.source = self.root / "source"
        shutil.copytree(prepare.SOURCE, self.source)
        self.stock = {
            "app.asar": fixture_archive({
                "package.json": json.dumps({"main": prepare.BOOTSTRAP}).encode(),
                prepare.BOOTSTRAP: b"// packaged bootstrap",
            }),
            "webview.asar": fixture_archive({
                "webview/index.html": b"<html><body><div id='root'></div></body></html>",
                "webview/detached-window.html": b"<html><body></body></html>",
                "webview/assets/stock.js": b"// packaged renderer",
            }),
        }
        for name, archive in self.stock.items():
            (self.system / name).write_bytes(archive)

    def build(self):
        return prepare.prepare(self.system, self.cache, self.source)

    def read(self, cache, archive, path):
        with (cache / archive).open("rb") as stream:
            tree, start = prepare.read_header(stream)
            member = tree
            for part in path.split("/"):
                member = member["files"][part]
            size = stream.seek(0, io.SEEK_END) - start
            data = prepare.read_entry(stream, start, size, member)
        return data, member

    def test_build_keeps_original_data_and_loads_named_entries(self):
        cache = self.build()
        package, _ = self.read(cache, "app.asar", "package.json")
        self.assertEqual(prepare.MAIN_ENTRY, json.loads(package)["main"])
        bootstrap, _ = self.read(cache, "app.asar", prepare.BOOTSTRAP)
        self.assertEqual(b"// packaged bootstrap", bootstrap)
        preload, entry = self.read(cache, "app.asar", prepare.PRELOAD_ENTRY)
        self.assertEqual((self.source / "electron/preload.cjs").read_bytes(), preload)
        self.assertEqual(sha256(preload).hexdigest(), entry["integrity"]["hash"])
        for page in ("index.html", "detached-window.html"):
            html, _ = self.read(cache, "webview.asar", f"webview/{page}")
            self.assertEqual(1, html.count(b"/assets/chat-pane-navigator/chat-pane-navigator.js"))
            self.assertIn(b"/assets/chat-pane-navigator/chat-pane-navigator.css", html)
        for asset in prepare.RENDERER_FILES:
            data, _ = self.read(cache, "webview.asar", f"webview/assets/{prepare.RENDERER_DIR}/{asset}")
            self.assertEqual((self.source / "renderer" / asset).read_bytes(), data)
        for name, original in self.stock.items():
            self.assertEqual(original, (self.system / name).read_bytes())
            _, source_start = prepare.read_header(io.BytesIO(original))
            derivative = (cache / name).read_bytes()
            _, cache_start = prepare.read_header(io.BytesIO(derivative))
            self.assertTrue(derivative[cache_start:].startswith(original[source_start:]))

    def test_existing_cache_is_reused_and_source_change_gets_a_new_pair(self):
        first = self.build()
        self.assertEqual(first, self.build())
        self.assertTrue(all((first / name).stat().st_mode & 0o077 == 0 for name in prepare.ARCHIVES))
        css = self.source / "renderer" / "chat-pane-navigator.css"
        css.write_bytes(css.read_bytes() + b"\n/* test change */\n")
        second = self.build()
        self.assertNotEqual(first, second)
        self.assertTrue(all((first / name).is_file() for name in prepare.ARCHIVES))
        current, _ = self.read(second, "webview.asar", f"webview/assets/{prepare.RENDERER_DIR}/{css.name}")
        self.assertTrue(current.endswith(b"/* test change */\n"))

    def test_running_archive_pair_keeps_its_native_helper_version(self):
        first = self.build()
        helper = self.source / "pane_geometry.py"
        original = helper.read_bytes()
        helper.write_bytes(original + b"\n# test change\n")
        second = self.build()
        self.assertNotEqual(first, second)
        self.assertEqual(original, (first / "runtime" / helper.name).read_bytes())
        self.assertEqual(helper.read_bytes(), (second / "runtime" / helper.name).read_bytes())

    def test_incomplete_cache_can_be_rebuilt_at_the_same_path(self):
        cache = self.build()
        (cache / "runtime" / "pane_geometry.py").unlink()
        (cache / "webview.asar").write_bytes(b"")
        self.assertEqual(cache, self.build())
        self.assertEqual((self.source / "pane_geometry.py").read_bytes(),
                         (cache / "runtime" / "pane_geometry.py").read_bytes())
        page, _ = self.read(cache, "webview.asar", "webview/index.html")
        self.assertIn(b"chat-pane-navigator.js", page)

    def test_manifest_rebuilds_nonempty_truncated_archive_and_same_size_tampered_helper(self):
        cache = self.build()
        manifest = json.loads((cache / "manifest.json").read_bytes())
        self.assertEqual(set(prepare.CACHE_ARTIFACTS), set(manifest))
        for relative in ("webview.asar", "runtime/pane_geometry.py"):
            with self.subTest(artifact=relative):
                path = cache / relative
                original = path.read_bytes()
                self.assertEqual({"size": len(original), "sha256": sha256(original).hexdigest()}, manifest[relative])
                corrupt = original[:len(original) // 2] if path.suffix == ".asar" else b"!" + original[1:]
                self.assertTrue(corrupt)
                path.write_bytes(corrupt)
                self.assertEqual(cache, self.build())
                self.assertEqual(original, path.read_bytes())
        with patch.object(prepare, "build", side_effect=AssertionError("valid cache was rebuilt")):
            self.assertEqual(cache, self.build())

    def test_symlinked_cache_target_and_artifacts_are_rebuilt_without_traversing_them(self):
        cache = self.build()
        for path in (cache / "app.asar", cache / "runtime" / "split.py", cache / "runtime",
                     cache / "manifest.json", cache):
            with self.subTest(path=path):
                outside = self.root / "linked-entry"
                path.rename(outside)
                path.symlink_to(outside, target_is_directory=outside.is_dir())
                marker = outside if outside.is_file() else outside / next(iter(outside.iterdir())).name
                if marker.is_dir():
                    marker = next(marker.iterdir())
                original = marker.read_bytes()
                self.assertEqual(cache, self.build())
                self.assertFalse(path.is_symlink())
                self.assertEqual(original, marker.read_bytes())
                if outside.is_dir():
                    shutil.rmtree(outside)
                else:
                    outside.unlink()

    def test_cache_root_must_be_owned_private_and_not_symlinked(self):
        outside = self.root / "outside-cache"
        outside.mkdir(mode=0o700)
        self.cache.symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(prepare.ArchiveError, "private cache entry"):
            self.build()
        self.assertEqual([], list(outside.iterdir()))
        self.cache.unlink()
        self.cache.mkdir(mode=0o700)
        for mode in (0o755, 0o770, 0o777):
            with self.subTest(mode=oct(mode)):
                self.cache.chmod(mode)
                with self.assertRaisesRegex(prepare.ArchiveError, "private cache entry"):
                    self.build()
                self.assertEqual([], list(self.cache.iterdir()))
        self.cache.chmod(0o700)
        with patch.object(prepare.os, "geteuid", return_value=os.geteuid() + 1):
            with self.assertRaisesRegex(prepare.ArchiveError, "owned by the current user"):
                self.build()
        self.assertTrue((self.build() / "manifest.json").is_file())

    def test_symlinked_cache_lock_is_refused(self):
        self.cache.mkdir(mode=0o700)
        outside = self.root / "other-lock"
        outside.write_text("unchanged")
        (self.cache / "prepare.lock").symlink_to(outside)
        with self.assertRaises(OSError):
            self.build()
        self.assertEqual("unchanged", outside.read_text())

    def test_legacy_group_writable_cache_lock_is_tightened(self):
        self.cache.mkdir(mode=0o700)
        lock = self.cache / "prepare.lock"
        lock.write_text("")
        lock.chmod(0o664)
        self.assertTrue((self.build() / "app.asar").is_file())
        self.assertEqual(0o600, stat.S_IMODE(lock.lstat().st_mode))

    def test_relative_xdg_cache_uses_home_cache(self):
        home = self.root / "home"
        cwd = Path.cwd()
        try:
            os.chdir(self.root)
            with patch.dict(os.environ, {"HOME": str(home), "XDG_CACHE_HOME": "relative-cache"}):
                cache = prepare.prepare(self.system, source_dir=self.source)
        finally:
            os.chdir(cwd)
        self.assertEqual(home / ".cache" / prepare.RENDERER_DIR, cache.parent)
        self.assertFalse((self.root / "relative-cache").exists())

    def test_prunes_abandoned_builds_and_old_versions_but_keeps_mounted_and_leased_versions(self):
        self.cache = self.root / "cache with space"
        current = self.build()
        stale, mounted_root, mounted_point, leased, recent, latest = [
            self.cache / (letter * 64) for letter in "012345"
        ]
        abandoned = self.cache / ".build-abandoned"
        for age, path in enumerate((stale, mounted_root, mounted_point, leased, recent, latest, abandoned)):
            path.mkdir(mode=0o700)
            (path / "marker").write_text("fixture")
            os.utime(path, (age, age))
        proc = self.root / "proc"
        pid = proc / "1234"
        pid.mkdir(parents=True)
        mount_root = str(mounted_root / "app.asar").replace(" ", r"\040")
        mount_point = str(mounted_point / "runtime").replace(" ", r"\040")
        (pid / "mountinfo").write_text(
            f"1 0 0:1 {mount_root} /usr/lib/chatgpt/resources/app.asar ro - tmpfs tmpfs ro\n"
            f"2 0 0:1 /other/root {mount_point} ro - tmpfs tmpfs ro\n"
        )
        lease = os.open(leased, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(lease, fcntl.LOCK_SH)
            with patch.object(prepare, "mounted_cache_names", side_effect=lambda root: scan_mounts(root, proc)):
                self.assertEqual(current, self.build())
        finally:
            os.close(lease)
        self.assertFalse(stale.exists())
        self.assertFalse(abandoned.exists())
        for path in (current, mounted_root, mounted_point, leased, recent, latest):
            self.assertTrue(path.is_dir(), path)
        with patch.object(prepare, "mounted_cache_names", side_effect=lambda root: scan_mounts(root, proc)):
            self.assertEqual(current, self.build())
        self.assertFalse(leased.exists())
        self.assertTrue(mounted_root.is_dir())
        self.assertTrue(mounted_point.is_dir())

    def test_corrupted_mounted_target_is_kept_until_it_can_be_rebuilt(self):
        cache = self.build()
        (cache / "app.asar").write_bytes(b"valid length is insufficient")
        with patch.object(prepare, "mounted_cache_names", return_value={cache.name}):
            with self.assertRaisesRegex(prepare.ArchiveError, "may be mounted"):
                self.build()
        self.assertEqual(b"valid length is insufficient", (cache / "app.asar").read_bytes())
        self.assertEqual(cache, self.build())
        self.assertTrue(prepare.valid_cache(cache))

    def test_package_update_during_build_does_not_publish_a_mixed_cache(self):
        build = prepare.build

        def update_package(source, destination, archive, assets, account_patch=None):
            build(source, destination, archive, assets, account_patch)
            if archive == "app.asar":
                replacement = self.system / "replacement"
                replacement.write_bytes(self.stock["webview.asar"])
                replacement.replace(self.system / "webview.asar")

        with patch.object(prepare, "build", side_effect=update_package):
            with self.assertRaisesRegex(prepare.ArchiveError, "resources changed"):
                self.build()
        self.assertEqual(["prepare.lock"], [path.name for path in self.cache.iterdir()])
        self.assertTrue((self.build() / "webview.asar").is_file())

    def test_resource_update_during_cache_validation_rejects_the_old_pair(self):
        cache = self.build()
        validate = prepare.valid_cache

        def validate_and_update(target):
            result = validate(target)
            replacement = self.system / "replacement"
            replacement.write_bytes(self.stock["webview.asar"])
            replacement.replace(self.system / "webview.asar")
            return result

        with (patch.object(prepare, "valid_cache", side_effect=validate_and_update),
              self.assertRaisesRegex(prepare.ArchiveError, "resources changed")):
            self.build()
        self.assertNotEqual(cache, self.build())

    def test_editor_font_patch_requires_matching_bundle(self):
        editor_path = f"webview/assets/async/{prepare.CODEMIRROR_ASSET}"
        original = b"function enter(){" + prepare.EDITOR_FONT_READY + b"}"
        package = self.system / "webview.asar"
        digest = sha256(original).hexdigest()
        for suffix in (b"", b"\n// different build"):
            with self.subTest(suffix=suffix), patch.object(prepare, "CODEMIRROR_DIGEST", digest):
                packaged = original + suffix
                source = fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    editor_path: packaged,
                })
                package.write_bytes(source)
                editor, entry = self.read(self.build(), "webview.asar", editor_path)
                if suffix:
                    self.assertEqual(packaged, editor)
                else:
                    self.assertIn(b'../chat-pane-navigator/editor-fonts.js', editor)
                    self.assertIn(b'refreshEditorFonts(this)', editor)
                    self.assertNotIn(prepare.EDITOR_FONT_READY, editor)
                    self.assertEqual(sha256(editor).hexdigest(), entry['integrity']['hash'])
                self.assertEqual(source, package.read_bytes())

    def test_reading_anchor_patch_requires_matching_bundle(self):
        path = f"webview/assets/async/{prepare.READING_ANCHOR_ASSET}"
        original = prepare.READING_ANCHOR_UPDATE
        digest = sha256(original).hexdigest()
        for suffix in (b"", b"\n// different build"):
            with self.subTest(suffix=suffix), patch.object(prepare, "READING_ANCHOR_DIGEST", digest):
                packaged = original + suffix
                (self.system / "webview.asar").write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: packaged,
                }))
                renderer, _ = self.read(self.build(), "webview.asar", path)
                if suffix:
                    self.assertEqual(packaged, renderer)
                else:
                    self.assertIn(b"../chat-pane-navigator/reading-anchor.js", renderer)
                    self.assertIn(b"scheduleReadingAnchor(rb,c.signal", renderer)
                    self.assertEqual(2, renderer.count(prepare.READING_ANCHOR_ALLOWED))
                    self.assertNotIn(prepare.READING_ANCHOR_UPDATE, renderer)

    def test_math_patch_targets_the_recognized_markdown_renderer(self):
        path = f"webview/assets/async/{prepare.REPLY_MATH_ASSET}"
        call = prepare.REPLY_MATH_RENDER + b"options)"
        original = call + b";" + call
        source = fixture_archive({
            "webview/index.html": b"<html><body></body></html>",
            path: original,
            "webview/assets/async/katex.js": b"// generic library",
        })
        package = self.system / "webview.asar"
        package.write_bytes(source)
        digest = sha256(original).hexdigest()
        with patch.object(prepare, "REPLY_MATH_DIGEST", digest):
            overlay = self.build()
        renderer, _ = self.read(overlay, "webview.asar", path)
        self.assertEqual(2, renderer.count(b"renderConversationMath(N.default,T,"))
        self.assertIn(b"../chat-pane-navigator/conversation-math.js", renderer)
        katex, _ = self.read(overlay, "webview.asar", "webview/assets/async/katex.js")
        self.assertEqual(b"// generic library", katex)
        self.assertEqual(source, package.read_bytes())

    def test_read_only_math_patch_keeps_native_search_available(self):
        path = f"webview/assets/async/{prepare.DISPLAY_MATH_ASSET}"
        search_path = f"webview/assets/async/{prepare.MATH_SEARCH_ASSET}"
        original = prepare.DISPLAY_MATH_RENDER
        search = b"\n".join(marker for marker, _ in prepare.MATH_SEARCH_PATCH)
        package = self.system / "webview.asar"
        variant = b"\n// changed vendor build"
        for data, search_data in ((original, search), (original + variant, search), (original, search + variant)):
            with self.subTest(renderer=len(data), search=len(search_data)):
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: data,
                    search_path: search_data,
                }))
                with patch.object(prepare, "DISPLAY_MATH_DIGEST", sha256(original).hexdigest()), \
                        patch.object(prepare, "MATH_SEARCH_DIGEST", sha256(search).hexdigest()):
                    updated, entry = self.read(self.build(), "webview.asar", path)
                    search_updated, _ = self.read(self.build(), "webview.asar", search_path)
                if data != original or search_data != search:
                    self.assertEqual(data, updated)
                    self.assertEqual(search_data, search_updated)
                else:
                    self.assertIn(b"../chat-pane-navigator/conversation-math.js", updated)
                    self.assertIn(b"renderConversationMath(n.default,e,{...i(t),throwOnError:a},true)", updated)
                    self.assertIn(
                        b'restoreKaTeXForSearch(o,e,r,i(null!=e.querySelector(".katex-display")),cpnSignal)',
                        search_updated,
                    )
                    self.assertNotIn(b"cpnObserver.takeRecords()", search_updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed to exercise the patched observer")
    def test_math_search_preserves_streaming_records_and_filters_expansion_and_abort(self):
        display_path = f"webview/assets/async/{prepare.DISPLAY_MATH_ASSET}"
        search_path = f"webview/assets/async/{prepare.MATH_SEARCH_ASSET}"
        start, restore, observe = (marker for marker, _ in prepare.MATH_SEARCH_PATCH)
        search = b"""
import assert from "node:assert/strict";
const controller = new AbortController();
const original = {kind: "MathML"}, rendered = {kind: "KaTeX"}, streamed = {};
const K = {current: {}}, z = {};
const element = {childNodes: [original], dataset: {mathSource: "x"},
    querySelector(selector) { return selector === ".conversation-mathml" ? original : null; }};
const n = () => ({katex: {}, mathOptions: () => ({})});
n.e = async () => {};
n.abort = () => controller.abort();
const m = node => node;
const seen = [];
const c = {m(records) { seen.push(...records); }};
class MutationObserver {
    records = [];
    constructor(callback) { this.callback = callback; }
    takeRecords() { return this.records.splice(0); }
    deliver() { this.callback(this.takeRecords()); }
}
let r, v;
function restoreKaTeXForSearch(katex, target, source, options, signal) {
    assert.equal(signal, controller.signal);
    const children = target.childNodes;
    const swap = addedNodes => {
        const removedNodes = target.childNodes;
        target.childNodes = addedNodes;
        r.records.push({target, type: "childList", addedNodes, removedNodes});
    };
    swap([rendered]);
    signal.addEventListener("abort", () => swap(children), {once: true});
    return rendered;
}
""" + start + b"return (" + restore + b";return u})(element,[{}]);};\n" + observe + b""" {}
});
const streamedRecord = {target: streamed, type: "childList", addedNodes: [{}], removedNodes: []};
const otherMathRecord = {target: element, type: "childList", addedNodes: [{}], removedNodes: []};
r.records.push(streamedRecord, otherMathRecord);
assert.equal(await v(controller.signal, r), rendered);
assert.equal(r.records.length, 3);
r.deliver();
assert.deepEqual(seen, [streamedRecord, otherMathRecord]);
assert.equal(controller.signal.aborted, true);
assert.deepEqual(element.childNodes, [original]);
assert.equal(r.records.length, 1);
r.deliver();
assert.deepEqual(seen, [streamedRecord, otherMathRecord]);
"""
        display = prepare.DISPLAY_MATH_RENDER
        (self.system / "webview.asar").write_bytes(fixture_archive({
            "webview/index.html": b"<html><body></body></html>",
            display_path: display,
            search_path: search,
        }))
        with (patch.object(prepare, "DISPLAY_MATH_DIGEST", sha256(display).hexdigest()),
              patch.object(prepare, "MATH_SEARCH_DIGEST", sha256(search).hexdigest())):
            patched, _ = self.read(self.build(), "webview.asar", search_path)
        imported, script = patched.split(b"\n", 1)
        self.assertIn(b'import { restoreKaTeXForSearch }', imported)
        result = subprocess.run(["node", "--input-type=module"], input=script, capture_output=True, timeout=10)
        self.assertEqual(0, result.returncode, result.stderr.decode())

    def test_chart_patch_preserves_native_box_props_and_skips_different_builds(self):
        path = f"webview/assets/async/{prepare.CHAT_CHART_ASSET}"
        props = b"let{data:t=[],series:n=[],...eR}=i.c(e)"
        original = b"function H(e){" + props + b",eD=w&&E;return eD}"
        digest = sha256(original).hexdigest()
        package = self.system / "webview.asar"
        for suffix in (b"", b"\n// different build"):
            with self.subTest(suffix=suffix), patch.object(prepare, "CHAT_CHART_DIGEST", digest):
                packaged = original + suffix
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: packaged,
                }))
                chart, entry = self.read(self.build(), "webview.asar", path)
                if suffix:
                    self.assertEqual(packaged, chart)
                else:
                    self.assertIn(b"../chat-pane-navigator/chart-visibility.js", chart)
                    self.assertEqual(2, chart.count(props))
                    self.assertIn(b"height:eK,minHeight:eT,...eR", chart)
                    self.assertEqual(sha256(chart).hexdigest(), entry["integrity"]["hash"])

    def test_axis_patch_keeps_native_width_calculation_for_observed_bounds(self):
        path = f"webview/assets/async/{prepare.CHART_AXIS_ASSET}"
        original = b"\n".join(marker for marker, _ in prepare.CHART_AXIS_PATCH)
        source = fixture_archive({
            "webview/index.html": b"<html><body></body></html>",
            path: original,
        })
        package = self.system / "webview.asar"
        package.write_bytes(source)
        with patch.object(prepare, "CHART_AXIS_DIGEST", sha256(original).hexdigest()):
            updated, entry = self.read(self.build(), "webview.asar", path)
        self.assertIn(b'import { measureChartAxis }', updated)
        self.assertIn(b'getCalculatedWidth:(cpnRead=e=>e.getBoundingClientRect().width)', updated)
        self.assertIn(b'var l=r?cpnRead(r):0', updated)
        self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])
        self.assertEqual(source, package.read_bytes())

    def test_code_preview_patch_keeps_the_streaming_and_editor_properties(self):
        path = f"webview/assets/async/{prepare.CHAT_CODE_ASSET}"
        original = b"\n".join((prepare.CHAT_CODE_EDITOR, prepare.CHAT_CODE_FALLBACK, prepare.CHAT_CODE_RENDER))
        package = self.system / "webview.asar"
        for suffix in (b"", b"\n// different native build"):
            with self.subTest(suffix=suffix):
                packaged = original + suffix
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: packaged,
                }))
                with patch.object(prepare, "CHAT_CODE_DIGEST", sha256(original).hexdigest()):
                    updated, entry = self.read(self.build(), "webview.asar", path)
                if suffix:
                    self.assertEqual(packaged, updated)
                else:
                    self.assertIn(b'const cpnCodeEditor=createNearCodeEditor(u,Q)', updated)
                    self.assertIn(b'anchor:k,eager:f', updated)
                    self.assertIn(b'editorStateRef:x,wrapLines:b,onChange:w,onBlur:y', updated)
                    self.assertIn(b'f?A:(0,n.jsx)("div",{className:"cpn-code-editor-preview",children:A})', updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])

    def test_open_menu_presence_uses_inline_none_and_keeps_the_live_styles(self):
        path = f"webview/assets/async/{prepare.POPOVER_SIZE_ASSET}"
        original = b"\n".join((prepare.POPOVER_SIZE_READ, prepare.MENU_PRESENCE_REF))
        package = self.system / "webview.asar"
        for suffix in (b"", b"\n// different vendor build"):
            with self.subTest(suffix=suffix):
                packaged = original + suffix
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: packaged,
                }))
                with patch.object(prepare, "POPOVER_SIZE_DIGEST", sha256(original).hexdigest()):
                    updated, entry = self.read(self.build(), "webview.asar", path)
                if suffix:
                    self.assertEqual(packaged, updated)
                else:
                    self.assertIn(b'a.current=t;', updated)
                    self.assertIn(b'e.hasAttribute("data-radix-menu-content")&&e.getAttribute("data-state")==="open"', updated)
                    self.assertIn(b'e.style.animationName==="none"?"none":p(t)', updated)
                    self.assertIn(b'else a.current=null;n(e)', updated)
                    self.assertIn(prepare.DIL_SIZE_SCOPE, updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])

    def test_portal_zoom_uses_the_scoped_helper_for_the_recognized_asset(self):
        path = f"webview/assets/async/{prepare.PORTAL_ZOOM_ASSET}"
        original = prepare.PORTAL_ZOOM_EFFECT
        package = self.system / "webview.asar"
        for suffix in (b"", b"\n// different vendor build"):
            with self.subTest(suffix=suffix):
                data = original + suffix
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: data,
                }))
                with patch.object(prepare, "PORTAL_ZOOM_DIGEST", sha256(original).hexdigest()):
                    updated, entry = self.read(self.build(), "webview.asar", path)
                if suffix:
                    self.assertEqual(data, updated)
                else:
                    self.assertIn(b"../chat-pane-navigator/portal-zoom.js", updated)
                    self.assertIn(b"watchPortalZoom(j,e);if(release)return release;e();", updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])

    def test_text_render_and_attribute_builder_are_patched_together(self):
        path = f"webview/assets/async/{prepare.DIL_RESPONSIVE_ASSET}"
        original = prepare.DIL_TEXT_PROPS + b"\n" + prepare.DIL_TEXT_RENDER
        digest = sha256(original).hexdigest()
        package = self.system / "webview.asar"
        cases = (
            (original, digest, True),
            (original + b"\n// different native build", digest, False),
            (prepare.DIL_TEXT_RENDER, sha256(prepare.DIL_TEXT_RENDER).hexdigest(), False),
        )
        for packaged, expected_digest, applies in cases:
            with self.subTest(size=len(packaged), applies=applies):
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: packaged,
                }))
                with patch.object(prepare, "DIL_RESPONSIVE_DIGEST", expected_digest):
                    updated, entry = self.read(self.build(), "webview.asar", path)
                if applies:
                    self.assertIn(b"k,ref,children)", updated)
                    self.assertIn(b"return{ref,children,className:", updated)
                    self.assertIn(b"(0,r.jsxs)(e.as,s(e,n,t,[", updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])
                else:
                    self.assertEqual(packaged, updated)

    def test_sidebar_context_menu_scrollbar_patch_requires_the_full_native_chain(self):
        path = f"webview/assets/async/{prepare.SIDEBAR_MENU_ASSET}"
        original = b"\n".join(marker for marker, _ in prepare.SIDEBAR_MENU_PATCH)
        digest = sha256(original).hexdigest()
        incomplete = original.rsplit(b"\n", 1)[0]
        cases = (
            (original, digest, True),
            (original + b"\n// different native build", digest, False),
            (incomplete, sha256(incomplete).hexdigest(), False),
        )
        for packaged, expected_digest, applies in cases:
            with self.subTest(size=len(packaged), applies=applies):
                (self.system / "webview.asar").write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    path: packaged,
                }))
                with patch.object(prepare, "SIDEBAR_MENU_DIGEST", expected_digest):
                    updated, entry = self.read(self.build(), "webview.asar", path)
                if applies:
                    self.assertIn(b'closest?.("#app-shell-sidebar .sidebar-item")', updated)
                    self.assertIn(b"cpnRemoveScrollBar:!o.cpnSidebarTrigger.current", updated)
                    self.assertIn(b"allowPinchZoom:!0,removeScrollBar:cpnRemoveScrollBar", updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])
                else:
                    self.assertEqual(packaged, updated)

    def test_widget_patches_match_the_recognized_resources_and_keep_animation_tail(self):
        cases = (
            (prepare.FLUID_ANIMATION_ASSET, "FLUID_ANIMATION_DIGEST", prepare.FLUID_ANIMATION_PATCH,
             b"p=c&&(f||l);(0,h.useLayoutEffect)(()=>{if(r&&p)"),
            (prepare.DIL_SVG_ASSET, "DIL_SVG_DIGEST", prepare.DIL_SVG_PATCH,
             b'(cpnSvgDocument??=document.implementation.createHTMLDocument("")).createElementNS(tT,"svg")'),
        )
        for asset, digest_name, replacements, expected in cases:
            path = f"webview/assets/async/{asset}"
            original = b"\n".join(marker for marker, _ in replacements)
            for suffix in (b"", b"\n// changed asset"):
                with self.subTest(asset=asset, suffix=suffix):
                    packaged = original + suffix
                    (self.system / "webview.asar").write_bytes(fixture_archive({
                        "webview/index.html": b"<html><body></body></html>",
                        path: packaged,
                    }))
                    with patch.object(prepare, digest_name, sha256(original).hexdigest()):
                        result, entry = self.read(self.build(), "webview.asar", path)
                    if suffix:
                        self.assertEqual(packaged, result)
                    else:
                        self.assertIn(expected, result)
                        self.assertEqual(sha256(result).hexdigest(), entry["integrity"]["hash"])

    def test_svg_deferral_and_carousel_batching_share_the_widget_bundle(self):
        path = f"webview/assets/async/{prepare.DIL_SVG_ASSET}"
        markers = prepare.DIL_SVG_PATCH + prepare.SVG_VISIBILITY_PATCH
        original = b"\n".join(marker for marker, _ in markers) + b"\n" + prepare.DIL_CAROUSEL_WATCH
        (self.system / "webview.asar").write_bytes(fixture_archive({
            "webview/index.html": b"<html><body></body></html>",
            path: original,
        }))
        with patch.object(prepare, "DIL_SVG_DIGEST", sha256(original).hexdigest()):
            patched, entry = self.read(self.build(), "webview.asar", path)
        self.assertIn(b'import { watchNearConversation }', patched)
        self.assertIn(b'if(t||l||permitted||!f.aspectRatio||f.viewBox!==e.props.viewBox', patched)
        self.assertIn(b'f.height!==e.props.height)return void draw()', patched)
        self.assertIn(b'cpnPermit.current=e;cpnResume()', patched)
        self.assertIn(b'import { watchCarouselEdges }', patched)
        self.assertIn(b'const stop=watchCarouselEdges(t,O,r);if(stop)return stop;let i=', patched)
        self.assertEqual(sha256(patched).hexdigest(), entry["integrity"]["hash"])

    def test_reply_size_patches_are_scoped_and_hash_every_archive_block(self):
        popover_path = f"webview/assets/async/{prepare.POPOVER_SIZE_ASSET}"
        responsive_path = f"webview/assets/async/{prepare.DIL_RESPONSIVE_ASSET}"
        popover = prepare.POPOVER_SIZE_READ + b" " * prepare.ASAR_BLOCK_SIZE
        responsive = prepare.DIL_RESPONSIVE_INIT + b"\n" + prepare.DIL_RESPONSIVE_OBSERVER
        package = self.system / "webview.asar"
        for suffix in (b"", b"\n// different native build"):
            with self.subTest(suffix=suffix):
                package.write_bytes(fixture_archive({
                    "webview/index.html": b"<html><body></body></html>",
                    popover_path: popover + suffix,
                    responsive_path: responsive + suffix,
                }))
                with (patch.object(prepare, "POPOVER_SIZE_DIGEST", sha256(popover).hexdigest()),
                      patch.object(prepare, "DIL_RESPONSIVE_DIGEST", sha256(responsive).hexdigest())):
                    overlay = self.build()
                updated_size, entry = self.read(overlay, "webview.asar", popover_path)
                updated_breakpoints, _ = self.read(overlay, "webview.asar", responsive_path)
                if suffix:
                    self.assertEqual(popover + suffix, updated_size)
                    self.assertEqual(responsive + suffix, updated_breakpoints)
                else:
                    scope = b'"main .thread-scroll-container [data-dil-response]"'
                    self.assertIn(b'!e.closest(' + scope + b')', updated_size)
                    self.assertIn(b'e?.closest(' + scope + b')', updated_breakpoints)
                    self.assertIn(b'if(first){first=false;read()}else t()', updated_breakpoints)
                    size = entry["integrity"]["blockSize"]
                    self.assertEqual(entry["integrity"]["blocks"], [
                        sha256(updated_size[:size]).hexdigest(), sha256(updated_size[size:]).hexdigest(),
                    ])

    def test_failed_webview_build_publishes_no_incomplete_installation(self):
        broken = fixture_archive({
            "webview/index.html": b"unrecognized document",
            "webview/assets/stock.js": b"",
        })
        (self.system / "webview.asar").write_bytes(broken)
        with self.assertRaises(prepare.ArchiveError):
            self.build()
        self.assertFalse(any(path.is_dir() for path in self.cache.iterdir()))

    def test_html_injection_uses_the_real_mixed_case_body_end_in_both_pages(self):
        fake_end_tags = (
            b'<!-- </body> -->\n<script>const fake = "</body>";</script>\n'
            b'<STYLE>body::after{content:"</BODY>"}</STYLE><textarea></body></textarea>\n'
        )
        before = b"<html><body>" + fake_end_tags + "<p>中文</p>".encode()
        closing = b"</BODY >\n</html>"
        (self.system / "webview.asar").write_bytes(fixture_archive({
            "webview/index.html": before + closing,
            "webview/detached-window.html": before + closing,
            "webview/assets/stock.js": b"",
        }))
        cache = self.build()
        for name in ("index.html", "detached-window.html"):
            with self.subTest(page=name):
                data, _ = self.read(cache, "webview.asar", f"webview/{name}")
                self.assertEqual(before, data[:len(before)])
                self.assertTrue(data.endswith(closing))
                injected = data[len(before):-len(closing)]
                self.assertIn(b"/assets/chat-pane-navigator/chat-pane-navigator.js", injected)

    def test_incompatible_bootstrap_rejected(self):
        (self.system / "app.asar").write_bytes(fixture_archive({
            "package.json": b'{"main": "other.js"}',
        }))
        with self.assertRaisesRegex(prepare.ArchiveError, "entry point"):
            self.build()

    def test_invalid_header_rejected(self):
        with self.assertRaises(prepare.ArchiveError):
            prepare.read_header(io.BytesIO(b"garbage"))

    def test_asar_pickle_requires_alignment_and_the_full_header_payload(self):
        payload = b'{"files":{}} '
        self.assertNotEqual(0, len(payload) % 4)
        misaligned = struct.pack("<IIII", 4, len(payload) + 8, len(payload) + 4, len(payload)) + payload
        with self.assertRaisesRegex(prepare.ArchiveError, "Unsupported ASAR header"):
            prepare.read_header(io.BytesIO(misaligned))
        archive = self.stock["app.asar"]
        _, start = prepare.read_header(io.BytesIO(archive))
        with self.assertRaisesRegex(prepare.ArchiveError, "header payload"):
            prepare.read_header(io.BytesIO(archive[:start - 1]))

    def test_desktop_bootstrap_must_be_a_complete_in_bounds_packed_entry(self):
        original = self.stock["app.asar"]
        for fields, error in (
            ({"offset": "1000000000"}, "outside the packed data"),
            ({"size": 1000000000}, "outside the packed data"),
            ({"offset": True}, "invalid packed ASAR member"),
            ({"size": "12"}, "invalid packed ASAR member"),
            ({"unpacked": True}, "expected a packed ASAR member"),
        ):
            with self.subTest(fields=fields):
                tree, start = prepare.read_header(io.BytesIO(original))
                tree["files"][".vite"]["files"]["build"]["files"]["early-bootstrap.js"].update(fields)
                updated = io.BytesIO()
                prepare.write_header(updated, tree)
                updated.write(original[start:])
                (self.system / "app.asar").write_bytes(updated.getvalue())
                with self.assertRaisesRegex(prepare.ArchiveError, f"(?i){error}"):
                    self.build()
        with self.assertRaisesRegex(prepare.ArchiveError, "Truncated packed ASAR member"):
            prepare.read_entry(io.BytesIO(b"12"), 0, 3, {"offset": "0", "size": 3})
