from hashlib import sha256
from pathlib import Path
import io
import json
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import prepare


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

    def test_package_update_during_build_does_not_publish_a_mixed_cache(self):
        build = prepare.build

        def update_package(source, destination, archive, assets):
            build(source, destination, archive, assets)
            if archive == "app.asar":
                replacement = self.system / "replacement"
                replacement.write_bytes(self.stock["webview.asar"])
                replacement.replace(self.system / "webview.asar")

        with patch.object(prepare, "build", side_effect=update_package):
            with self.assertRaisesRegex(prepare.ArchiveError, "resources changed"):
                self.build()
        self.assertEqual(["prepare.lock"], [path.name for path in self.cache.iterdir()])
        self.assertTrue((self.build() / "webview.asar").is_file())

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
                    self.assertIn(b"restoreKaTeXForSearch(o,e,r,i(", search_updated)
                    self.assertEqual(sha256(updated).hexdigest(), entry["integrity"]["hash"])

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

    def test_incompatible_bootstrap_rejected(self):
        (self.system / "app.asar").write_bytes(fixture_archive({
            "package.json": b'{"main": "other.js"}',
        }))
        with self.assertRaisesRegex(prepare.ArchiveError, "entry point"):
            self.build()

    def test_invalid_header_rejected(self):
        with self.assertRaises(prepare.ArchiveError):
            prepare.read_header(io.BytesIO(b"garbage"))
