#!/usr/bin/env python3
"""agent LLM 路径增强 smoke：原生多轮 / 自修复重试 / multistep 风格延续 /
SSE 流式（delta 回调 + 回退兼容）。全程 mock，无网络。

运行: python3 tests/unit/agent_llm_smoke.py
"""
import json
import os
import sys


def main():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(
        os.path.dirname(os.path.abspath(__file__)))), "tools"))
    import agent

    real_llm = agent._call_llm_json   # 保存真实现供流式单测使用
    calls = []

    def fake_llm(messages, llm_config=None, **kw):
        calls.append(messages)
        return fake_llm.responses.pop(0)

    fake_llm.responses = []
    agent._call_llm_json = fake_llm
    llm_cfg = {"endpoint": "http://mock", "model": "mock"}

    base_spec = {"schema_version": "1.0",
                 "composition": {"id": "main", "format": "16:9", "fps": 30},
                 "scenes": [{"type": "title", "kicker": "K", "text": "T",
                             "duration": 3, "bg": "#101418",
                             "animation": "fade_in", "transition": "fade"},
                            {"type": "list", "kicker": "L", "text": "要点",
                             "items": ["a", "b"], "duration": 3,
                             "bg": "#101418", "animation": "fade_in",
                             "transition": "fade"}]}

    # ---------- 1. 原生多轮: 历史以 user/assistant 消息对注入 ----------
    history = [{"user": "把背景改成深蓝", "assistant": "已把背景改为深蓝。"},
               {"user": "再加一个数据卡", "assistant": "已加数据卡。"}]
    fake_llm.responses = [{"reply": "好", "spec": base_spec}]
    out = agent.handle("让这支视频更有电影质感", base_spec,
                          llm_config=llm_cfg, history=history)
    assert out["mode"] == "llm", out.get("mode")
    msgs = calls[-1]
    assert msgs[0]["role"] == "system", "system 提示词应在首位"
    pairs = [(m["role"], m["content"]) for m in msgs]
    assert ("user", "把背景改成深蓝") in pairs, "历史 user 消息应原生注入"
    assert ("assistant", "已把背景改为深蓝。") in pairs, "历史 assistant 消息应原生注入"
    assert msgs[-1]["role"] == "user" and "更有电影质感" in msgs[-1]["content"], \
        "当前指令应为最后一条 user 消息"
    print("  ok[1] 原生多轮消息注入")

    # ---------- 2. 自修复重试: 首轮坏 spec → 带错误反馈重试 → 通过 ----------
    bad_spec = {"schema_version": "1.0",
                "composition": {"id": "main", "format": "16:9", "fps": 30},
                "scenes": []}   # 空场景 → 校验失败
    fake_llm.responses = [
        {"reply": "改好了", "spec": bad_spec},                 # 首轮: 坏
        {"reply": "已修正", "spec": base_spec},                # 重试: 好
    ]
    calls.clear()
    out = agent.handle("让这支视频更有电影质感", base_spec,
                          llm_config=llm_cfg)
    assert out["mode"] == "llm" and out.get("spec"), out.get("mode")
    assert len(calls) == 2, f"应恰好重试一次，实际 {len(calls)} 次"
    retry_payload = calls[1][-1]["content"]
    assert "未通过校验" in retry_payload, "重试载荷应包含校验错误反馈"
    print("  ok[2] 校验失败自修复重试（含错误反馈）")

    # ---------- 3. 重试仍失败 → 退回帮助文案（不炸） ----------
    fake_llm.responses = [
        {"reply": "改好了", "spec": bad_spec},
        {"reply": "又改", "spec": bad_spec},
        {"reply": "还改", "spec": bad_spec},
        {"reply": "再改", "spec": bad_spec},
    ]
    out = agent.handle("让这支视频更有电影质感", base_spec,
                          llm_config=llm_cfg)
    assert out["mode"] == "help" and "未能应用" in out["reply"], out
    print("  ok[3] 重试耗尽退回帮助文案")

    # ---------- 4. multistep 风格延续: 计划载荷带历史方向与设计特征 ----------
    fake_llm.responses = [
        {"reply": "方案", "scenes": [{"title": "开场", "duration": 3}]},   # plan
        {"html": "<div class='wrap'>hi</div>",
         "css": ".wrap{color:#fff}"},                                      # scene
    ]
    calls.clear()
    out = agent.handle("照这个感觉重做一条品牌介绍", base_spec,
                          llm_config=llm_cfg, history=history)
    assert out["mode"] == "llm-multistep", out.get("mode")
    plan_msgs = calls[0]
    plan_payload = plan_msgs[-1]["content"]
    assert "照这个感觉重做一条品牌介绍" in plan_payload \
        and "recent_directions" in plan_payload, "计划载荷应包含近期方向"
    assert "把背景改成深蓝" in plan_payload, "近期指令应进入风格延续上下文"
    print("  ok[4] multistep 计划载荷带风格延续上下文")

    # ---------- 5. SSE 流式: delta 实时回调 + 完整 JSON 解析 ----------
    def _sse(piece):
        return ("data: " + json.dumps(
            {"choices": [{"delta": {"content": piece}}]}) + "\n\n").encode()

    class _FakeStream:
        def __init__(self, lines):
            self._lines = lines

        def __iter__(self):
            return iter(self._lines)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    class _FakeResp:
        def __init__(self, body):
            self._b = body

        def read(self):
            return self._b

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    sse_lines = [_sse('{"reply": "hi"'), _sse(', "spec": null}'),
                 b"data: [DONE]\n\n"]
    real_urlopen = agent.urllib.request.urlopen
    seen_payloads = []
    try:
        agent.urllib.request.urlopen = \
            lambda req, timeout=None: seen_payloads.append(req) \
            or _FakeStream(sse_lines)
        deltas = []
        out = real_llm([{"role": "user", "content": "x"}],
                       llm_config=llm_cfg, on_delta=deltas.append)
        assert out == {"reply": "hi", "spec": None}, out
        assert len(deltas) == 2, f"应有 2 次 delta 回调，实际 {len(deltas)}"
        assert any(b'"stream": true' in r.data for r in seen_payloads), \
            "流式请求应带 stream:true"
        print("  ok[5] SSE 流式: delta 回调 + JSON 拼接解析")
    finally:
        agent.urllib.request.urlopen = real_urlopen

    # ---------- 6. 无 on_delta → 保持非流式请求 ----------
    nonstream_body = json.dumps(
        {"choices": [{"message": {"content": '{"reply": "x"}'}}]}).encode()
    try:
        agent.urllib.request.urlopen = \
            lambda req, timeout=None: seen_payloads.append(req) \
            or _FakeResp(nonstream_body)
        out = real_llm([{"role": "user", "content": "x"}], llm_config=llm_cfg)
        assert out == {"reply": "x"}, out
        assert b'"stream"' not in seen_payloads[-1].data, \
            "无 on_delta 时不应带 stream:true"
        print("  ok[6] 无 on_delta 保持非流式兼容")
    finally:
        agent.urllib.request.urlopen = real_urlopen

    # ---------- 7. 点停止立即中止（should_cancel 贯穿流式/多步） ----------
    try:
        called = []
        agent.urllib.request.urlopen = \
            lambda req, timeout=None: called.append(req) or _FakeStream(sse_lines)
        try:
            real_llm([{"role": "user", "content": "x"}], llm_config=llm_cfg,
                     on_delta=lambda p: None,
                     should_cancel=lambda: True)
            raise AssertionError("取消后仍发起了请求")
        except agent.AgentCancelled:
            pass
        assert not called, "should_cancel=True 时不应发起网络请求"
        # 流式进行中取消：收到第一条 delta 后立刻中止
        state = {"n": 0}
        deltas2 = []

        def _cancel_after_first(piece):
            state["n"] += 1
            deltas2.append(piece)

        try:
            real_llm([{"role": "user", "content": "x"}], llm_config=llm_cfg,
                     on_delta=_cancel_after_first,
                     should_cancel=lambda: state["n"] >= 1)
            raise AssertionError("流式中止未生效")
        except agent.AgentCancelled:
            pass
        assert len(deltas2) == 1, f"应只收到 1 条增量，实际 {len(deltas2)}"
        print("  ok[7] 点停止：请求前/流式增量中均立即中止")
    finally:
        agent.urllib.request.urlopen = real_urlopen

    # ---------- 8. 取消穿透 multistep / handle，不会被兜底吞掉 ----------
    calls.clear()
    try:
        agent.handle("照这个感觉重做一条品牌介绍", base_spec,
                        llm_config=llm_cfg, should_cancel=lambda: True)
        raise AssertionError("multistep 取消未生效")
    except agent.AgentCancelled:
        pass
    assert not calls, "取消后不应继续调用 LLM"
    print("  ok[8] 取消穿透 multistep / handle")

    # ---------- 9. 单镜头项目下的普通提问不触发 multistep 分镜规划 ----------
    single_scene_spec = {
        "schema_version": "1.0",
        "composition": {"id": "main", "format": "16:9", "fps": 30},
        "scenes": [{"type": "title", "text": "空白项目", "duration": 3}],
    }
    for q in ("你是什么大模型", "你是谁，现在用的是什么模型", "怎么做一个宣传片？", "你能帮我做视频吗"):
        assert not agent._is_full_creation_intent(q, single_scene_spec), \
            f"普通提问不应触发 multistep: {q}"
    for req in ("照这个感觉重做一条品牌介绍", "做一个介绍 Rust 的短视频", "帮我规划一套分镜", "0-1 建片"):
        assert agent._is_full_creation_intent(req, single_scene_spec), \
            f"明确建片指令应触发 multistep: {req}"
    calls.clear()
    fake_llm.responses = [{"reply": "我是 DeepSeek V4.1 Flash 模型。"}]
    qa_out = agent.handle("你是什么大模型", single_scene_spec, llm_config=llm_cfg)
    assert qa_out["mode"] == "llm" and "spec" not in qa_out, qa_out
    assert "DeepSeek" in qa_out["reply"], qa_out
    assert len(calls) == 1, f"普通提问应只调用一次 _llm_complete，实际 {len(calls)} 次"
    print("  ok[9] 单镜头项目普通提问直出文字回答，不触发分镜规划")

    # ---------- 10. 轻量问答快路径: 发送紧凑项目摘要而非几十 KB HTML spec ----------
    heavy_spec = {
        "schema_version": "1.0",
        "composition": {"id": "main", "format": "16:9", "fps": 30},
        "design": "midnight-glow",
        "scenes": [{"type": "html", "name": "hero", "duration": 4,
                    "html": "<div>" + ("X" * 20000) + "</div>",
                    "css": ".wrap{color:#fff}"}],
    }
    assert agent._is_lightweight_qa("你是什么大模型"), "普通问答应命中轻量快路径"
    assert agent._is_lightweight_qa("这个工具怎么用？"), "使用咨询应命中轻量快路径"
    assert not agent._is_lightweight_qa("把第1个场景背景改成红色"), "编辑指令不应命中轻量快路径"
    assert not agent._is_lightweight_qa("帮我把标题文案改短一点"), "修改文案不应命中轻量快路径"
    calls.clear()
    fake_llm.responses = [{"reply": "我是 Studio AI 助手。"}]
    qa_fast = agent.handle("你是什么大模型", heavy_spec, llm_config=llm_cfg)
    assert qa_fast["mode"] == "llm" and "spec" not in qa_fast, qa_fast
    sent_qa_payload = calls[-1][-1]["content"]
    assert "project_summary" in sent_qa_payload and "current_spec" not in sent_qa_payload, \
        "轻量问答应仅发送 project_summary 而非完整 current_spec"
    assert len(sent_qa_payload) < 1000, f"轻量问答载荷应 <1KB，实际 {len(sent_qa_payload)}B"
    print("  ok[10] 轻量问答快路径发送紧凑摘要（<1KB），屏蔽大体积 HTML spec")

    # ---------- 11. OpenCode CLI 非阻塞看门狗: 立即响应取消与超时 ----------
    import stat
    import tempfile
    real_find_oc = agent._find_opencode_bin
    with tempfile.TemporaryDirectory() as td:
        fake_oc = os.path.join(td, "opencode")
        with open(fake_oc, "w", encoding="utf-8") as f:
            f.write("#!/bin/sh\nsleep 30\n")
        os.chmod(fake_oc, os.stat(fake_oc).st_mode | stat.S_IEXEC)
        agent._find_opencode_bin = lambda: fake_oc
        try:
            # 11a: should_cancel 立即中止挂起的 CLI 子进程
            import time
            t0 = time.monotonic()
            try:
                agent._call_opencode_cli_text(
                    [{"role": "user", "content": "hi"}],
                    model="deepseek-v4.1-flash-free",
                    timeout=15,
                    should_cancel=lambda: True,
                )
                raise AssertionError("挂起 CLI 未响应取消")
            except agent.AgentCancelled:
                pass
            assert time.monotonic() - t0 < 2.0, "取消挂起 CLI 应在 2s 内返回"
            # 11b: timeout 硬墙钟截止
            t1 = time.monotonic()
            try:
                agent._call_opencode_cli_text(
                    [{"role": "user", "content": "hi"}],
                    model="deepseek-v4.1-flash-free",
                    timeout=5,
                )
                raise AssertionError("挂起 CLI 未触发超时")
            except agent.LlmUnavailable as e:
                assert "超时" in str(e) or "无响应" in str(e), str(e)
            assert time.monotonic() - t1 < 8.0, "挂起 CLI 超时应在 8s 内返回"
            print("  ok[11] OpenCode CLI 非阻塞看门狗（取消 + 硬超时均不卡死）")
        finally:
            agent._find_opencode_bin = real_find_oc

    print("agent llm smoke: ALL PASS")


if __name__ == "__main__":
    main()
