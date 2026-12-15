#!/usr/bin/env python3
"""Studio 拆分模块单元测试 + StudioServer 继承与 studio.py 兼容导出校验。"""

import os
import sys
import tempfile

STUDIO_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TOOLS_DIR = os.path.join(STUDIO_DIR, "tools")
sys.path.insert(0, TOOLS_DIR)

import studio  # noqa: E402
import studio_agent_chat  # noqa: E402
import studio_brand  # noqa: E402
import studio_home  # noqa: E402
import studio_http  # noqa: E402
import studio_media  # noqa: E402
import studio_preview  # noqa: E402
import studio_projects  # noqa: E402


def test_reexports_and_inheritance():
    assert studio.MARK_BEGIN == studio_preview.MARK_BEGIN
    assert studio.MARK_END == studio_preview.MARK_END
    assert studio.ROOT_ASSET_PREFIX == studio_preview.ROOT_ASSET_PREFIX
    assert studio.EXTERNAL_ASSET_PREFIX == studio_preview.EXTERNAL_ASSET_PREFIX
    assert studio.THUMBS_PREFIX == studio_media.THUMBS_PREFIX
    assert studio.THUMB_EXTS == studio_media.THUMB_EXTS
    assert studio._ff_env is studio_media._ff_env
    assert studio.MAX_UPLOAD_BYTES == studio_http.MAX_UPLOAD_BYTES
    assert studio.BUILTIN_LOTTIE_TEMPLATE == studio_http.BUILTIN_LOTTIE_TEMPLATE
    assert studio.make_handler is studio_http.make_handler
    assert studio.studio_ui is studio_http.studio_ui
    assert studio.build_chrome is studio_preview.build_chrome
    assert studio.rewrite_asset_srcs is studio_preview.rewrite_asset_srcs
    assert studio.inject is studio_preview.inject
    assert studio.home_html is studio_home.home_html
    assert issubclass(studio.StudioServer, studio_media.MediaAssetMixin)
    assert issubclass(studio.StudioServer, studio_brand.BrandKitMixin)
    assert issubclass(studio.StudioServer, studio_agent_chat.AgentChatMixin)
    assert issubclass(studio.StudioServer, studio_projects.ProjectLifecycleMixin)


def test_build_chrome_and_inject_idempotent():
    sample = (
        "<!doctype html><html><body>"
        '<section id="s1" data-start="0" data-duration="3000"><h1>Hello</h1></section>'
        '<section id="s2" data-start="3000" data-duration="2000"><h2>World</h2></section>'
        "</body></html>"
    )
    out1 = studio_preview.inject(sample, for_http=False)
    assert studio_preview.MARK_BEGIN in out1
    assert studio_preview.MARK_END in out1
    assert "__mcStudioAPI" in out1
    assert out1.count(studio_preview.MARK_BEGIN) == 1
    assert out1.count(studio_preview.MARK_END) == 1

    out2 = studio_preview.inject(out1, for_http=False, mix_url="/api/preview-mix")
    assert out2.count(studio_preview.MARK_BEGIN) == 1
    assert out2.count(studio_preview.MARK_END) == 1
    assert "/api/preview-mix" in out2


def test_rewrite_asset_srcs():
    existing_root_file = os.path.join(TOOLS_DIR, "studio_preview.py")
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tf:
        ext_path = os.path.realpath(tf.name)
    try:
        html = (
            f'<img src="{existing_root_file}">'
            f'<video src="{ext_path}"></video>'
            '<img src="relative/logo.png">'
            '<img src="data:image/png;base64,AAAA">'
            '<img src="/nonexistent/unregistered/file.png">'
        )
        rewritten = studio_preview.rewrite_asset_srcs(html, external_files={ext_path})
        assert f'src="{studio_preview.ROOT_ASSET_PREFIX}tools/studio_preview.py"' in rewritten
        assert f'src="{studio_preview.EXTERNAL_ASSET_PREFIX}' in rewritten
        assert 'src="relative/logo.png"' in rewritten
        assert 'src="data:image/png;base64,AAAA"' in rewritten
        assert 'src="/nonexistent/unregistered/file.png"' in rewritten
    finally:
        if os.path.exists(ext_path):
            os.unlink(ext_path)


def test_home_html():
    projects = [
        {
            "name": "demo-launch",
            "scenes": 4,
            "arc": "launch",
            "updated": "2026-12-15 10:00",
            "message": "Product launch trailer",
        }
    ]
    html = studio_home.home_html(projects)
    assert "<!doctype html>" in html.lower() or "<html" in html.lower()
    assert "/project/demo-launch" in html
    assert "4 场景" in html
    assert "Product launch trailer" in html
    assert "/api/project/create" in html


def test_media_mixin_waveform_and_env():
    env = studio_media._ff_env()
    assert "LD_LIBRARY_PATH" not in env
    wav_src = os.path.join(STUDIO_DIR, "tests", "testdata", "tts", "narr_sample_1.wav")
    assert os.path.isfile(wav_src), f"missing test wav: {wav_src}"
    peaks = studio_media.MediaAssetMixin()._peaks_from_wav(wav_src, 16, 0.0, 2.0)
    assert peaks and len(peaks) == 16
    assert all(0.0 <= p <= 1.0 for p in peaks)
    assert max(peaks) > 0.05


def test_agent_chat_mixin_helpers():
    mixin = studio_agent_chat.AgentChatMixin()
    before_scenes = [{"type": "title", "text": "A", "duration": 2}]
    after_scenes = [
        {"type": "title", "text": "B", "duration": 3},
        {"type": "outro", "text": "End", "duration": 2},
    ]
    diff = mixin._spec_diff_summary(before_scenes, after_scenes)
    assert isinstance(diff, list) and "场景数 1 → 2" in diff
    assert any("镜1.text" in item for item in diff)
    kind, label = studio_agent_chat.AgentChatMixin._classify_tool_step("read_file")
    assert kind == "read" and "read_file" in label
    kind2, _ = studio_agent_chat.AgentChatMixin._classify_tool_step("xmedia_recompose")
    assert kind2 == "tool"


def test_brand_mixin_helpers():
    mixin = studio_brand.BrandKitMixin()
    with tempfile.TemporaryDirectory(prefix="brand_smoke_") as tmp:
        old = os.environ.get("XMEDIA_BRAND_DIR")
        os.environ["XMEDIA_BRAND_DIR"] = tmp
        try:
            assert mixin._brands_dir() == tmp
            assert mixin._brands_list() == {"brands": []}
        finally:
            if old is None:
                os.environ.pop("XMEDIA_BRAND_DIR", None)
            else:
                os.environ["XMEDIA_BRAND_DIR"] = old


def test_projects_and_http_modules():
    mixin = studio_projects.ProjectLifecycleMixin()
    with tempfile.TemporaryDirectory(prefix="proj_smoke_") as tmp:
        old = os.environ.get("XMEDIA_STUDIO_PROJECTS")
        os.environ["XMEDIA_STUDIO_PROJECTS"] = tmp
        try:
            assert mixin._projects_root() == tmp
            assert mixin._projects_list() == []
        finally:
            if old is None:
                os.environ.pop("XMEDIA_STUDIO_PROJECTS", None)
            else:
                os.environ["XMEDIA_STUDIO_PROJECTS"] = old

    ui_html = studio_http.studio_ui()
    assert "<!doctype html>" in ui_html.lower() or "<html" in ui_html.lower()
    handler_cls = studio_http.make_handler(None)
    assert hasattr(handler_cls, "do_GET") and hasattr(handler_cls, "do_POST")


if __name__ == "__main__":
    test_reexports_and_inheritance()
    test_build_chrome_and_inject_idempotent()
    test_rewrite_asset_srcs()
    test_home_html()
    test_media_mixin_waveform_and_env()
    test_agent_chat_mixin_helpers()
    test_brand_mixin_helpers()
    test_projects_and_http_modules()
    print("OK: studio_modules_smoke (8/8)")
