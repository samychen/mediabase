#!/usr/bin/env python3
"""studio_preview 与 studio_home 独立模块单元测试 + studio.py 兼容导出校验。"""

import os
import sys
import tempfile

STUDIO_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TOOLS_DIR = os.path.join(STUDIO_DIR, "tools")
sys.path.insert(0, TOOLS_DIR)

import studio  # noqa: E402
import studio_home  # noqa: E402
import studio_preview  # noqa: E402


def test_reexports():
    assert studio.MARK_BEGIN == studio_preview.MARK_BEGIN
    assert studio.MARK_END == studio_preview.MARK_END
    assert studio.ROOT_ASSET_PREFIX == studio_preview.ROOT_ASSET_PREFIX
    assert studio.EXTERNAL_ASSET_PREFIX == studio_preview.EXTERNAL_ASSET_PREFIX
    assert studio.build_chrome is studio_preview.build_chrome
    assert studio.rewrite_asset_srcs is studio_preview.rewrite_asset_srcs
    assert studio.inject is studio_preview.inject
    assert studio.home_html is studio_home.home_html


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

    # Re-injecting must be idempotent (no duplicate chrome blocks)
    out2 = studio_preview.inject(out1, for_http=False, mix_url="/api/preview-mix")
    assert out2.count(studio_preview.MARK_BEGIN) == 1
    assert out2.count(studio_preview.MARK_END) == 1
    assert "/api/preview-mix" in out2


def test_rewrite_asset_srcs():
    # Root asset inside STUDIO_DIR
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


if __name__ == "__main__":
    test_reexports()
    test_build_chrome_and_inject_idempotent()
    test_rewrite_asset_srcs()
    test_home_html()
    print("OK: studio_modules_smoke (4/4)")
