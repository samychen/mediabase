#!/usr/bin/env python3
"""Unit tests for studio_ai.py (all 5 AI optimization pillars + StudioServer wiring)."""

import json
import os
import sys
import tempfile
import unittest
from unittest import mock

TOOLS_DIR = os.path.abspath(os.path.join(
    os.path.dirname(__file__), "..", "..", "tools"))
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

import studio_ai  # noqa: E402


class StudioAiTests(unittest.TestCase):
    def test_01_brand_distill_heuristic_and_contrast(self):
        raw_brand = {
            "name": "acme",
            "source_url": "https://acme.example.com",
            "background": "#101828",
            "text_color": "#182230",  # deliberately low contrast
            "palette": ["#00aeec", "#fb7299"],
            "css_var_colors": [
                {"hex": "#00aeec", "var": "--brand-primary", "role": "primary"},
            ],
            "site_summary": {
                "hero_title": "Acme Creative Cloud",
                "hero_subtitle": "Deterministic video workflows for modern teams",
                "bullets": ["10x faster rendering", "Zero drift brand kits"],
            },
        }
        distilled, meta = studio_ai.distill_brand_kit(raw_brand, None, llm_cfg=None)
        self.assertEqual(meta["mode"], "heuristic")
        self.assertGreaterEqual(
            studio_ai.contrast_ratio(distilled["background"], distilled["text_color"]),
            4.5,
        )
        self.assertTrue(distilled["voice"]["tagline"])
        self.assertTrue(distilled["rules"]["dos"])
        self.assertTrue(distilled["rules"]["donts"])

    def test_02_brand_distill_and_plan_video_with_mock_llm(self):
        raw_brand = {
            "name": "nova",
            "palette": ["#3b82f6", "#f43f5e"],
            "background": "#0f172a",
            "text_color": "#f8fafc",
            "site_summary": {"hero_title": "Nova Studio"},
        }
        fake_llm_resp = {
            "description": "Nova Studio 是一站式视频创作引擎",
            "background": "#0f172a",
            "text_color": "#f8fafc",
            "colors": [
                {"hex": "#3b82f6", "role": "primary", "var": "--nova-blue"},
                {"hex": "#f43f5e", "role": "accent", "var": "--nova-rose"},
            ],
            "voice": {
                "tone": "专业锐利",
                "tagline": "一帧定调，全片同频",
                "positioning": "面向创作者的确定性视频工具",
                "say": ["确定性交付", "秒级成片"],
                "never_say": ["行业最强"],
            },
            "rules": {"dos": ["保持大留白"], "donts": ["禁止霓虹渐变堆砌"]},
        }
        llm_cfg = {"configured": True, "endpoint": "https://api.example.com/v1", "model": "test-model", "api_key": "k"}
        with mock.patch.object(studio_ai, "call_llm_json", return_value=(fake_llm_resp, "llm")):
            distilled, meta = studio_ai.distill_brand_kit(raw_brand, None, llm_cfg=llm_cfg)
        self.assertEqual(meta["mode"], "llm")
        self.assertEqual(distilled["voice"]["tagline"], "一帧定调，全片同频")
        self.assertEqual(distilled["voice"]["never_say"], ["行业最强"])

        fake_plan = {
            "scenes": [
                {"type": "title", "kicker": "NOVA", "text": "一帧定调", "duration": 3.0, "bg": "#0f172a", "text_color": "#f8fafc", "narration": "欢迎来到 Nova Studio"},
                {"type": "list", "text": "核心优势", "items": ["确定性交付", "秒级成片"], "duration": 4.0, "bg": "#3b82f6", "text_color": "#ffffff"},
                {"type": "outro", "text": "立即体验 Nova", "duration": 2.5, "bg": "#0f172a", "text_color": "#f8fafc"},
            ]
        }
        with mock.patch.object(studio_ai, "call_llm_json", return_value=(fake_plan, "llm")):
            scenes, pmeta = studio_ai.plan_brand_video(distilled, fmt="16:9", topic="新品发布", llm_cfg=llm_cfg)
        self.assertEqual(pmeta["mode"], "llm")
        self.assertEqual(len(scenes), 3)
        self.assertEqual(scenes[0]["text"], "一帧定调")

    def test_03_visual_qa_and_apply_patches(self):
        spec = {
            "background": "#111111",
            "scenes": [
                {
                    "type": "title",
                    "text": "低对比度与超长口播测试",
                    "bg": "#111111",
                    "text_color": "#222222",
                    "duration": 2.0,
                    "narration": "这是一段非常非常长的中文口播文案，用来测试在两秒钟之内根本不可能念完的节奏冲突检测。",
                },
            ],
        }
        qa = studio_ai.visual_qa_storyboard(spec, frames_dir=None, llm_cfg=None)
        self.assertTrue(qa["ok"])
        cats = {i["category"] for i in qa["issues"]}
        self.assertIn("contrast", cats)
        self.assertIn("pacing", cats)
        self.assertTrue(qa["patches"])

        patched, applied = studio_ai.apply_visual_qa_patches(spec, qa["patches"])
        self.assertGreaterEqual(applied, 2)
        sc0 = patched["scenes"][0]
        self.assertGreaterEqual(studio_ai.contrast_ratio(sc0["bg"], sc0["text_color"]), 4.5)
        self.assertGreater(sc0["duration"], 5.0)

    def test_04_enhance_reference_preserves_durations(self):
        spec = {
            "scenes": [
                {"type": "title", "text": "old 0", "duration": 2.4},
                {"type": "text", "text": "old 1", "duration": 3.1},
                {"type": "outro", "text": "old 2", "duration": 1.9},
            ]
        }
        out, meta = studio_ai.enhance_reference_spec(spec, {"shots": 3}, topic="AI 视频工作流", llm_cfg=None)
        self.assertEqual([s["duration"] for s in out["scenes"]], [2.4, 3.1, 1.9])
        self.assertEqual(out["scenes"][0]["text"], "AI 视频工作流")
        self.assertGreaterEqual(meta["rewritten"], 2)

    def test_05_polish_captions_and_sync_narration(self):
        segs = [
            {"start": 0.0, "end": 5.0, "text": "嗯，我们今天来看看这个全新升级的确定性视频制作工作台，效果真的非常惊艳。"},
        ]
        res = studio_ai.polish_captions(segs, llm_cfg=None, max_chars=16)
        self.assertGreaterEqual(len(res["segments"]), 2)
        self.assertFalse(res["segments"][0]["text"].startswith("嗯"))
        self.assertTrue(res["highlights"])

        spec = {
            "scenes": [
                {"type": "title", "text": "S1", "duration": 2.0, "narration": "欢迎使用全新视频创作引擎。"},
                {"type": "outro", "text": "S2", "duration": 2.0, "narration": "现在就开始你的第一支品牌短片。"},
            ]
        }
        synced, meta = studio_ai.sync_narration_to_duration(spec, target_seconds=10.0, llm_cfg=None)
        self.assertAlmostEqual(meta["total_duration"], 10.0, delta=0.5)
        self.assertEqual(len(synced["scenes"]), 2)

    def test_06_match_media_to_scenes(self):
        spec = {
            "scenes": [
                {"type": "title", "kicker": "LAUNCH", "text": "Product Demo", "duration": 3.0},
                {"type": "text", "text": "Dashboard overview", "duration": 3.5},
            ]
        }
        media = ["assets/demo_clip.mp4", "assets/dashboard_ui.png"]
        matched, meta = studio_ai.match_media_to_scenes(spec, media, root_dir="", llm_cfg=None)
        self.assertEqual(len(meta["assignments"]), 2)
        self.assertEqual(matched["scenes"][0]["video"], "assets/demo_clip.mp4")
        self.assertEqual(matched["scenes"][1]["image"]["src"], "assets/dashboard_ui.png")


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(StudioAiTests)
    result = unittest.TextTestRunner(verbosity=1).run(suite)
    if not result.wasSuccessful():
        sys.exit(1)
    print(f"OK: studio_ai_smoke ({result.testsRun}/{result.testsRun})")
