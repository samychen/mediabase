"""xmedia Studio AI 编排与流式对话 Mixin（规则引擎、LLM 流式、Agent CLI 任务管理）。

从 studio.py 拆出，供 StudioServer 继承复用。
"""

import copy
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)


class AgentChatMixin:
    def _effective_llm_config(self):
        with self._lock:
            cfg = dict(self._llm_config)
        # 三级回退: 内存 → 环境变量 → 持久化文件（~/.xmedia/llm.json）
        if not cfg.get("endpoint"):
            cfg = {"endpoint": str(cfg.get("endpoint") or "")}
            cfg_path = os.path.expanduser("~/.xmedia/llm.json")
            try:
                with open(cfg_path, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
            except (OSError, ValueError):
                pass
        ep = str(cfg.get("endpoint") or os.environ.get(
            "XMEDIA_LLM_ENDPOINT", "") or os.environ.get(
            "XMEDIA_LLM_BASE", "")).strip()
        key = str(cfg.get("api_key") or os.environ.get(
            "XMEDIA_LLM_API_KEY", "") or os.environ.get(
            "XMEDIA_LLM_KEY", "")).strip()
        # 模型设置公用宿主配置：不再内置 DeepSeek 默认型号，未配置即为空，
        # 由 agent 层在调用时给出明确的「未配置模型名」错误。
        model = str(cfg.get("model") or os.environ.get(
            "XMEDIA_LLM_MODEL", "")).strip()
        return {"endpoint": ep, "api_key": key, "model": model,
                "configured": bool(ep and model)}


    def _run_agent(self, message, context=None, on_step=None, on_phase=None,
                   should_cancel=None):
        import agent
        with self._lock:
            before_scenes = copy.deepcopy(
                (self.current_spec or {}).get("scenes") or [])
            cur_spec = copy.deepcopy(self.current_spec)
            spec_root = self._spec_root()
            llm_cfg = self._effective_llm_config()
            hist = self._chat_history_tail()
        result = agent.handle(
            message, cur_spec, spec_root, context=context,
            history=hist, llm_config=llm_cfg, on_step=on_step,
            on_phase=on_phase, should_cancel=should_cancel)
        out = {"reply": result.get("reply", ""), "mode": result.get("mode"),
               "action": result.get("action"),
               "suggestions": result.get("suggestions") or [],
               "choices": result.get("choices") or []}
        if "spec" in result:
            self._record_run(message, result.get("mode") or "api")
            out["composed"] = self._apply_spec(result["spec"])
            out["spec"] = self.current_spec
            out["diff"] = self._spec_diff_summary(
                before_scenes, (self.current_spec or {}).get("scenes") or [])
        action, args = result.get("action"), result.get("args") or {}
        try:
            if action == "tts":
                out["tts"] = self._run_tts()
                out["composed"] = self._compose()
            elif action == "bake":
                out["job"] = self._start_bake()
            elif action == "import":
                out["import"] = self._run_import(args)
            elif action == "asr":
                out["asr"] = self._run_asr(args)
            elif action == "reference":
                out["reference"] = self._run_reference(args)
            elif action == "digital_human":
                out["digital_human"] = self._start_digital_human(args)
            elif action == "recompose":
                out["composed"] = self._compose()
        except Exception as e:
            emsg = str(e)
            if action == "import" and emsg.startswith("素材目录不存在"):
                out["reply"] = emsg
                out["mode"] = "help"
            else:
                out["error"] = emsg
                out.setdefault("reply", "")
                out["reply"] += f"（动作执行失败：{emsg}）"
        steps = [{"kind": "think", "label": "解析指令并匹配处理规则",
                  "status": "done"}]
        if "spec" in result:
            steps.append({"kind": "edit",
                          "label": "应用 spec 变更并热重组预览",
                          "status": "done"})
        if action:
            steps.append({"kind": "check", "label": f"执行动作：{action}",
                          "status": "done"})
        if out.get("error"):
            steps.append({"kind": "stop", "label": "动作执行失败",
                          "status": "done"})
        out["steps"] = steps
        self._chat_log(message, out.get("reply", ""), out.get("mode") or "rule",
                       diff=out.get("diff"), suggestions=out.get("suggestions"),
                       choices=out.get("choices"), steps=steps)
        return out


    @staticmethod
    def _agent_probe():
        """本地 agent CLI 探测：
        1. XMEDIA_AGENT_CMD 环境变量（最高优先）——任意 agent CLI 接入：
           JSON 数组（'["codebuddy","-p"]'）或 shell 串（'codebuddy -p'）。
           约定：CLI 收到【prompt 作为最后一个参数】，输出纯文本回复
           （claude 的 --output-format json 解析仅对 cli=="claude" 生效）。
           XMEDIA_AGENT_NAME 可选显示名（默认取可执行文件名）。
        2. 内置探测：claude/codebuddy -p --output-format stream-json
           （逐行 JSON 事件流——assistant text 实时进 tail，进程退出 =
           真完成）→ codex exec。"""
        custom = os.environ.get("XMEDIA_AGENT_CMD")
        if custom:
            cmd = None
            try:
                parsed = json.loads(custom)
                if isinstance(parsed, list):
                    cmd = [str(x) for x in parsed]
            except (json.JSONDecodeError, ValueError):
                cmd = None
            if cmd is None:
                cmd = shlex.split(custom)
            if cmd:
                name = (os.environ.get("XMEDIA_AGENT_NAME")
                        or os.path.basename(cmd[0]))
                return {"cli": name, "cmd": cmd, "custom": True}
        for name, cmd in (("claude", ["claude", "-p", "--output-format",
                                      "stream-json", "--verbose"]),
                          ("codebuddy", ["codebuddy", "-p",
                                         "--output-format", "stream-json",
                                         "--permission-mode",
                                         "acceptEdits"]),
                          ("codex", ["codex", "exec"])):
            path = shutil.which(name)
            if path:
                return {"cli": name, "cmd": cmd, "path": path}
        return {"cli": None}


    def _chat_history_tail(self, limit=None):
        path = os.path.join(self._spec_root() or ".", "chat.jsonl")
        rounds = []
        try:
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line:
                        try:
                            rounds.append(json.loads(line))
                        except json.JSONDecodeError:
                            pass
        except OSError:
            pass
        n = self.AGENT_HISTORY_ROUNDS if limit is None else limit
        return rounds[-n:]


    def _clear_chat_history(self):
        root = self._spec_root()
        if not root:
            return {"ok": True}
        path = os.path.join(root, "chat.jsonl")
        try:
            if os.path.exists(path):
                os.remove(path)
        except OSError:
            pass
        return {"ok": True}


    def _chat_log(self, message, reply, backend, diff=None, steps=None,
                  suggestions=None, choices=None, thinking=None):
        """对话历史持久化：<spec 根>/chat.jsonl 逐行追加（失败不阻塞）。"""
        root = self._spec_root()
        if not root or not os.path.isdir(root):
            return
        path = os.path.join(root, "chat.jsonl")
        rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
               "backend": backend, "user": message, "assistant": reply}
        if diff:
            rec["diff"] = diff
        if steps:
            rec["steps"] = steps[-8:]
        if thinking:
            # 流式过程留档：刷新页面后仍可展开查看（限 4000 字符）
            rec["thinking"] = str(thinking)[-4000:]
        if suggestions:
            rec["suggestions"] = suggestions[:4]
        if choices:
            rec["choices"] = choices[:4]
        try:
            with open(path, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        except OSError:
            pass


    @staticmethod
    def _format_context_block(context):
        if not isinstance(context, dict) or not context:
            return ""
        parts = []
        idx = context.get("scene_index")
        if isinstance(idx, int) and not isinstance(idx, bool) and idx >= 0:
            parts.append(f"- 当前选中镜头：第 {idx + 1} 镜（spec.scenes[{idx}]）")
        t = context.get("current_time")
        if isinstance(t, (int, float)) and not isinstance(t, bool) and t >= 0:
            parts.append(f"- 当前播放头位置：{t:.2f}s")
        cap = context.get("selected_caption_idx")
        if isinstance(cap, int) and not isinstance(cap, bool) and cap >= 0:
            parts.append(f"- 当前选中字幕段：第 {cap + 1} 段（captions.segments[{cap}]）")
        box = context.get("draw_bounds")
        if isinstance(box, (list, tuple)) and len(box) == 4:
            parts.append(
                f"- 用户在预览画面圈选了归一化区域（左上→右下比例）："
                f"x={box[0]:.0%}~{box[2]:.0%}, y={box[1]:.0%}~{box[3]:.0%}")
        if not parts:
            return ""
        return "\n【当前界面焦点上下文（代词如「这里/这镜」默认指此位置）】\n" + "\n".join(parts) + "\n"


    def _agent_chat_body(self, message, probe, context=None):
        """agent prompt 构造（路径/skill 工作流/叙事纪律/历史）。"""
        spec_path = self.spec_path or ""
        root = self._spec_root()
        history = self._chat_history_tail()
        hist_txt = "\n".join(
            f"[{r.get('backend', '?')}] 用户: {str(r.get('user', ''))[:120]}"
            f"\n助手: {str(r.get('assistant', ''))[:200]}"
            for r in history) or "（无）"
        # 品牌规则注入（HF brand kit 的 Do's and Don'ts prose）：默认
        # 品牌存在时读其 rules 注入 agent 上下文。
        brand_rules = ""
        try:
            broot = os.path.expanduser(os.environ.get(
                "XMEDIA_BRAND_DIR", "~/.xmedia/brands"))
            pin = os.path.join(broot, ".default")
            if os.path.isfile(pin):
                bname = open(pin, encoding="utf-8").read().strip()
                bfile = os.path.join(broot, bname + ".json")
                if os.path.isfile(bfile):
                    brand = json.load(open(bfile, encoding="utf-8"))
                    rules = brand.get("rules") or {}
                    dos = rules.get("dos") or []
                    donts = rules.get("donts") or []
                    vdict = brand.get("voice") if isinstance(brand.get("voice"), dict) else {}
                    bdesc = brand.get("description") or ""
                    cfs = brand.get("context_files") or []
                    if dos or donts or vdict or bdesc or cfs:
                        brand_rules = (
                            "\n【品牌规则（brand kit，必须遵守）】\n"
                            + (f"- 品牌描述：{bdesc}\n" if bdesc else "")
                            + (f"- 表达语调：{vdict.get('tone')}\n" if vdict.get("tone") else "")
                            + (f"- 推荐口号/用词：{'、'.join(vdict.get('say') or [])}\n" if vdict.get("say") else "")
                            + (f"- 禁止表达：{'、'.join(vdict.get('never_say') or [])}\n" if vdict.get("never_say") else "")
                            + ("".join(f"- 应该：{d}\n" for d in dos))
                            + ("".join(f"- 禁止：{d}\n" for d in donts))
                            + ("".join(f"- 参考文档[{c.get('name')}]: {c.get('excerpt', '')[:200]}\n" for c in cfs[:3])))
        except (OSError, json.JSONDecodeError, ValueError):
            pass
        # 叙事纪律注入：spec.storyboard.direction 存在时（HF Storyboard
        # 工作流的方向块），agent 逐帧编辑必须遵守这些规则。
        sb = (self.current_spec or {}).get("storyboard") or {}
        discipline = ""
        direction = sb.get("direction") or {}
        if direction:
            # breather 可能来自 LLM，为 null / 字符串；与 validate.py 一致做容错
            try:
                _breather_idx = int(direction.get("breather")) \
                    if direction.get("breather") is not None else None
            except (TypeError, ValueError):
                _breather_idx = None
            two = direction.get("two_color") or {}
            discipline = (
                "\n【叙事纪律（storyboard 方向块，逐帧编辑必须遵守）】\n"
                f"- Arc: {sb.get('arc', '')} · message: "
                f"{sb.get('message', '')[:80]}\n"
                + (f"- 两色纪律: ground {two.get('ground', '')} / ink "
                   f"{two.get('ink', '')}——强调只允许反转/放大/密度，"
                   "永不引入第三色\n" if two else "")
                + (f"- breather: 第 {_breather_idx + 1} 帧"
                   "是刻意更静的节拍，不要过度动画\n"
                   if _breather_idx is not None else "")
                + (f"- 负面清单（禁止）: "
                   f"{('、'.join(direction.get('banned', [])))}\n"
                   if direction.get("banned") else ""))
        # HF chatSystemPrompt 的编排规则移植（chatRules.mjs 对齐）：
        # plan/edit 分流 / 文件白名单 / 历史感知 / gate 循环 / 时长联动 /
        # 回复风格——语义照搬，命令换 xmedia 对应物。
        runs = self._load_runs()
        hist_note = ""
        for r in reversed(runs):
            if r.get("backend") in ("claude", "codebuddy", "agent"):
                hist_note = (f"- 历史感知：项目在 {r.get('ts', '')} 之后有人（非 "
                             "agent）改过的话，在那些改动之上继续，永不撤销"
                             "人的修改\n")
                break
        ctx_block = self._format_context_block(context)
        presets_hint = ""
        try:
            import compose
            presets = compose._design_presets()
            if presets:
                presets_hint = "\n【可用设计预设（spec.design 可填预设名）】" + "、".join(
                    f"{k}({(v.get('description') or '').split('：')[0]})"
                    for k, v in sorted(presets.items()))
        except Exception:
            pass
        media_hint = ""
        media_files = self._scan_media_files(root)
        if media_files:
            media_hint = "\n【项目可用本地素材】" + "、".join(media_files[:20])
        return (
            "你在 xmedia-kit Studio 的 agent 模式里，与用户一起编辑这个"
            "文件夹里的视频项目。像终端里的编码 agent 一样读用户消息。\n"
            "【消息分流】要求计划/大纲/头脑风暴/解释、或提出问题的消息——"
            "只用文字回答（被要求时给一份平实的计划），不改任何文件、不跑"
            "任何会写文件的命令，可以提议继续执行。消息要求做或改什么、或"
            "在计划后说继续——才动手改文件。\n"
            "【文件白名单】只编辑 spec.json 与 contract.html（以及你自己"
            "创建的临时文件）；chat.jsonl / project.json / __thumbs__/ 是"
            "应用自己的，读可以、永不删除或改动。\n"
            f"{hist_note}"
            "【历史感知】改一个已存在的项目前，看 project.json 的 runs："
            "你上一次编辑之后由人或其他 agent 做的改动，要在那些改动之上"
            "继续，永不撤销它们。\n"
            f"【gate 循环】每次改动 spec 后：python3 {TOOLS_DIR}/"
            "validate.py "
            f"{spec_path} 修到 0 errors → 用分镜真实帧（/api/sb-frames 或 "
            "xmedia.py render 抽帧）看被改的瞬间，回复前自己看帧——"
            "「看起来顺」不是验证，用数字与帧说话。\n"
            "【时长联动】视频总长 = 所有场景 duration 之和（compose 自动"
            "排 data-start）：新增/删除/加长/缩短场景时，确认后续场景"
            "时长与总长衔接，视频永不留空白尾巴、永不切掉一镜。\n"
            "【回复风格】一两句平实的话，说屏幕上改了什么。名字用它们"
            "显示的样子（「第一镜的大标题」），不用 id/文件名/mount 这类"
            "词，除非用户先用了。从不声称没验证的东西。\n"
            f"【路径】spec: {spec_path} · 目录: {root} · 仓库: {ROOT_DIR}"
            f"\n- schema 文档: {ROOT_DIR}/docs/COMPOSE.md（改 spec 前"
            "先读它的 schema 段）\n"
            f"- 【skill 工作流】大改动（新项目/多场景结构）先读 "
            f"{ROOT_DIR}/skills/launch/SKILL.md 按其 Order 执行；技能"
            "清单里没有的技能，看 skills/ 目录下有没有对应的 SKILL.md\n"
            f"{presets_hint}{media_hint}{brand_rules}{discipline}{ctx_block}\n"
            f"最近对话（供参考）：\n{hist_txt}\n\n用户请求：{message}\n")


    def _spec_diff_summary(self, before_scenes, after_scenes):
        """agent 前后场景 diff 摘要（改动明细卡）。"""
        out = []
        if len(before_scenes) != len(after_scenes):
            out.append(f"场景数 {len(before_scenes)} → {len(after_scenes)}")
        for i, (b, a) in enumerate(zip(before_scenes, after_scenes)):
            for k in ("text", "subtitle", "duration", "bg", "type"):
                bv, av = (b or {}).get(k), (a or {}).get(k)
                if bv != av:
                    sb_ = str(bv)[:24] if bv is not None else "—"
                    sa_ = str(av)[:24] if av is not None else "—"
                    out.append(f"镜{i+1}.{k}: {sb_} → {sa_}")
        return out[:10]


    def _start_agent_chat(self, message, context=None):
        """agent chat job 化：已配置 API 模型时优先由 API 模型驱动；否则驱动本地 CLI。"""
        llm_cfg = self._effective_llm_config()
        if llm_cfg.get("configured"):
            model_name = llm_cfg.get("model") or "API"
            with self._lock:
                job_id = self.agent_chat_seq
                self.agent_chat_seq += 1
                job = {"id": job_id, "message": message, "agent": model_name,
                       "running": True, "tail": f"正在调用 {model_name} 生成方案与画面…",
                       "reply": "",
                       "steps": [
                           {"kind": "think", "label": f"接入 {model_name}", "status": "done"},
                           {"kind": "edit", "label": "构思分镜与自由 HTML 排版", "status": "running"}
                       ],
                       "spec_updated": False, "error": None, "done": False,
                       "cancelled": False, "proc": None, "diff": [],
                       "thinking": "", "started_at": time.time(),
                       "spec_dir": self.spec_dir}
                self.agent_jobs[job_id] = job
            th = threading.Thread(
                target=self._llm_agent_chat_thread,
                args=(job, message, model_name, context),
                daemon=True)
            th.start()
            return {"job": job_id, "agent": model_name}
        probe = self._agent_probe()
        if not probe["cli"]:
            return {"job": None, "agent": "none", "mode": "help",
                    "reply": "本机未检测到可用的智能体 CLI（claude / codebuddy / codex）。\n"
                             "接入方式三选一：\n"
                             "1. 点击对话框右上角「⚙ API 设置」配置兼容大模型接口即刻使用\n"
                             "2. 安装 Claude Code / CodeBuddy / Codex CLI 后重启 Studio\n"
                             "3. 切回「规则引擎」使用内置快捷指令与上下文改镜"}
        with self._lock:
            job_id = self.agent_chat_seq
            self.agent_chat_seq += 1
            spec_path = self.spec_path or ""
            before_scenes = copy.deepcopy(
                (self.current_spec or {}).get("scenes") or [])
            job = {"id": job_id, "message": message, "agent": probe["cli"],
                   "running": True, "tail": "正在启动本地智能体…", "reply": "",
                   "steps": [{"kind": "think", "label": f"启动 {probe['cli']}",
                              "status": "running"}],
                   "spec_updated": False, "error": None, "done": False,
                   "cancelled": False, "proc": None, "diff": [],
                   "thinking": "", "started_at": time.time(),
                   "spec_dir": self.spec_dir}
            self.agent_jobs[job_id] = job
        th = threading.Thread(
            target=self._agent_chat_thread,
            args=(job, message, probe, spec_path, before_scenes, context),
            daemon=True)
        th.start()
        return {"job": job_id, "agent": probe["cli"]}


    def _llm_agent_chat_thread(self, job, message, model_name, context=None):
        """后台线程调用已配置的 OpenAI 兼容 API 模型完成多步创作、TTS 合成与热重组。"""
        import agent

        def _cancelled():
            return bool(job.get("cancelled"))

        def _on_step(step_idx, label, status):
            with self._lock:
                steps = job["steps"]
                while len(steps) <= step_idx:
                    steps.append({"kind": "edit", "label": label, "status": "running"})
                steps[step_idx] = {
                    "kind": "edit" if step_idx in (1, 2) else "check",
                    "label": label,
                    "status": status,
                }
                job["tail"] = label + ("…" if status == "running" else "")

        try:
            # 流式决策过程: LLM 增量实时写入 tail，前端 650ms 轮询即见
            stream_buf = []

            def on_phase(piece):
                stream_buf.append(str(piece))
                with self._lock:
                    job["tail"] = ("…" + "".join(stream_buf))[-260:]
                    # 保留完整流式过程（截断尾部 8000 字符），任务结束后可展开查看
                    job["thinking"] = "".join(stream_buf)[-8000:]

            out = self._run_agent(message, context=context, on_step=_on_step,
                                  on_phase=on_phase,
                                  should_cancel=_cancelled)
            has_spec = "spec" in out
            tts_note = ""
            if (has_spec and out.get("mode") == "llm-multistep"
                    and not _cancelled()):
                scenes = (self.current_spec or {}).get("scenes") or []
                if any(isinstance(s.get("narration"), str) and not s["narration"].lower().endswith((".wav", ".mp3", ".m4a")) for s in scenes):
                    _on_step(3, "合成自然人声旁白 (Edge-TTS) 并对齐时长", "running")
                    try:
                        tts_res = self._run_tts()
                        self._compose()
                        _on_step(3, "已合成自然人声旁白并对齐时间轴", "done")
                        if tts_res and tts_res.get("generated"):
                            tts_note = f"（已自动合成 {tts_res['generated']} 段自然人声旁白并拟合时长）"
                    except Exception:
                        _on_step(3, "旁白合成跳过，已保留文字字幕与默认节奏", "done")

            with self._lock:
                if job.get("cancelled"):
                    for st in job["steps"]:
                        st["status"] = "done"
                    job["steps"].append({"kind": "stop", "label": "已手动中止", "status": "done"})
                    job["reply"] = "已取消本轮智能体执行。"
                    job["error"] = "cancelled"
                    return
                for st in job["steps"]:
                    st["status"] = "done"
                if has_spec:
                    job["steps"].append({"kind": "check", "label": "校验 spec 并热重组预览", "status": "done"})
                job["spec_updated"] = has_spec
                job["diff"] = out.get("diff") or []
                job["reply"] = (out.get("reply") or "已完成") + tts_note
                job["error"] = out.get("error")
                job["tail"] = job["reply"][:120]
            self._chat_log(message, job["reply"], model_name,
                           thinking=job.get("thinking"))
        except agent.AgentCancelled:
            with self._lock:
                for st in job["steps"]:
                    st["status"] = "done"
                job["steps"].append({"kind": "stop", "label": "已手动中止",
                                     "status": "done"})
                job["reply"] = "已取消本轮智能体执行。"
                job["error"] = "cancelled"
                job["tail"] = job["reply"]
        except Exception as e:
            with self._lock:
                for st in job["steps"]:
                    st["status"] = "done"
                if job.get("cancelled"):
                    job["steps"].append({"kind": "stop", "label": "已手动中止",
                                         "status": "done"})
                    job["reply"] = "已取消本轮智能体执行。"
                    job["error"] = "cancelled"
                else:
                    job["reply"] = f"调用 {model_name} 失败：{e}"
                    job["error"] = str(e)
                job["tail"] = job["reply"][:120]
        finally:
            with self._lock:
                job["running"] = False
                job["done"] = True


    def _cancel_agent_chat(self, job_id):
        with self._lock:
            job = self.agent_jobs.get(job_id)
            if job is None:
                raise RuntimeError("无此智能体任务")
            job["cancelled"] = True
            proc = job.get("proc")
        if proc and proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass
        return {"cancelled": True, "id": job_id}


    @staticmethod
    def _classify_tool_step(name):
        low = str(name or "").lower()
        if any(k in low for k in ("read", "glob", "grep", "ls", "list", "view")):
            return "read", f"读取/检索 ({name})"
        if any(k in low for k in ("write", "edit", "replace", "patch")):
            return "edit", f"编辑项目文件 ({name})"
        if any(k in low for k in ("bash", "shell", "cmd", "run", "exec")):
            return "check", f"执行命令与校验 ({name})"
        return "tool", f"调用工具 {name}"


    def _agent_chat_thread(self, job, message, probe, spec_path,
                           before_scenes, context=None):
        cli = probe["cli"]
        root = self._spec_root()
        prompt = self._agent_chat_body(message, probe, context=context)
        spec_mtime_before = (os.path.getmtime(spec_path)
                             if spec_path and os.path.exists(spec_path)
                             else 0)
        self._record_run(message, cli)   # agent 改文件前压快照
        proc = None
        parsed = False
        raw_lines = []
        texts = []
        tool_steps = []
        is_error = False
        import selectors
        sel = None
        try:
            proc = subprocess.Popen(
                probe["cmd"] + [prompt], stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, text=True, cwd=root or ".")
            with self._lock:
                job["proc"] = proc
                if job.get("cancelled"):
                    proc.terminate()
            sel = selectors.DefaultSelector()
            sel.register(proc.stdout, selectors.EVENT_READ)
            deadline = time.time() + self.AGENT_CHAT_TIMEOUT_S
            last_out_at = time.time()
            while True:
                with self._lock:
                    if job.get("cancelled"):
                        if proc.poll() is None:
                            proc.terminate()
                        break
                if time.time() > deadline:
                    proc.kill()
                    with self._lock:
                        job["error"] = "timeout"
                        job["reply"] = f"智能体运行超时（{self.AGENT_CHAT_TIMEOUT_S}s）"
                    self._chat_log(message, job["reply"], cli,
                                   thinking=job.get("thinking"))
                    return
                events = sel.select(timeout=0.5)
                eof = False
                for key, _ in events:
                    line = key.fileobj.readline()
                    if line == "":
                        eof = True
                        break
                    last_out_at = time.time()
                    line = line.strip()
                    if not line:
                        continue
                    raw_lines.append(line[:240])
                    with self._lock:
                        job["thinking"] = "\n".join(raw_lines)[-8000:]
                    obj = None
                    try:
                        obj = json.loads(line)
                    except (json.JSONDecodeError, ValueError):
                        with self._lock:
                            job["tail"] = "\n".join(raw_lines[-6:])
                        continue
                    etype = obj.get("type")
                    if etype == "assistant":
                        msg_obj = obj.get("message") or {}
                        for c in (msg_obj.get("content") or []):
                            ctype = c.get("type")
                            if ctype == "text" and c.get("text"):
                                texts.append(c["text"])
                                with self._lock:
                                    for st in job["steps"]:
                                        st["status"] = "done"
                                    job["tail"] = c["text"][:300]
                            elif ctype == "tool_use":
                                tname = c.get("name", "?")
                                kind, label = self._classify_tool_step(tname)
                                tool_steps.append(label)
                                with self._lock:
                                    for st in job["steps"]:
                                        st["status"] = "done"
                                    job["steps"].append(
                                        {"kind": kind, "label": label,
                                         "status": "running"})
                                    job["tail"] = label
                    elif etype == "result":
                        if obj.get("result"):
                            texts.append(str(obj.get("result") or ""))
                        is_error = bool(obj.get("is_error"))
                        parsed = True
                if eof or proc.poll() is not None:
                    break
                # 兜底：若已收到文本或结果事件且超过 40s 再无任何输出，视作结束
                if (texts or parsed) and time.time() - last_out_at >= 40:
                    proc.kill()
                    break
            proc.wait()
            with self._lock:
                was_cancelled = bool(job.get("cancelled"))
            if was_cancelled:
                with self._lock:
                    for st in job["steps"]:
                        st["status"] = "done"
                    job["steps"].append({"kind": "stop", "label": "已手动中止",
                                         "status": "done"})
                    job["reply"] = "已取消本轮智能体执行。"
                    job["error"] = "cancelled"
                self._chat_log(message, "已取消本轮智能体执行。", cli,
                               thinking=job.get("thinking"))
                return
            reply = (texts[-1] if texts else "").strip() or (
                "\n".join(tool_steps[-3:]) or "（智能体无文本输出）")
            spec_changed = (bool(spec_path) and os.path.exists(spec_path) and
                            os.path.getmtime(spec_path) > spec_mtime_before)
            # CLI 启动/登录失败且 LLM 已配置（⚙ API / 环境变量）→ 自动
            # 回退到规则引擎 + 已配置的大模型，而不是把错误甩给用户。
            cli_broken = ((proc.returncode != 0 and not parsed) or is_error or
                          bool(re.search(r"not logged in|please run /login|"
                                         r"authentication required",
                                         reply, re.I)))
            if cli_broken and self._effective_llm_config().get("configured"):
                rule_out = self._run_agent(message)
                with self._lock:
                    job["spec_updated"] = "spec" in rule_out
                    job["reply"] = (
                        f"（{cli} 启动失败：{str(reply)[:80]}——"
                        "已回退到规则引擎 + 已配置的大模型）\n"
                        + str(rule_out.get("reply", "")))[:2000]
                    job["diff"] = self._spec_diff_summary(
                        before_scenes,
                        (self.current_spec or {}).get("scenes") or [])
                    job["error"] = None
                self._chat_log(message, job["reply"], cli + "+fallback",
                               thinking=job.get("thinking"))
                return
            if proc.returncode != 0 and not parsed:
                err_tail = "\n".join(raw_lines[-8:]) or reply
                with self._lock:
                    job["spec_updated"] = spec_changed
                    job["reply"] = err_tail[-800:] or "智能体非零退出"
                    job["error"] = f"exit {proc.returncode}"
                self._chat_log(message, job["reply"], cli,
                               thinking=job.get("thinking"))
                return
            diff = []
            if spec_changed:
                with self._lock:
                    self.current_spec = self._load_spec()
                    self._compose()
                    diff = self._spec_diff_summary(
                        before_scenes,
                        (self.current_spec or {}).get("scenes") or [])
            with self._lock:
                for st in job["steps"]:
                    st["status"] = "done"
                job["spec_updated"] = spec_changed
                if is_error:
                    job["error"] = ("智能体上报错误（常见为 CLI 配置的模型不可用："
                                    "请检查模型或登录态）")
                job["reply"] = reply[-2000:] or "（智能体无输出）"
                job["diff"] = diff
            self._chat_log(message, job["reply"], cli, diff=diff,
                           thinking=job.get("thinking"),
                           steps=job.get("steps"))
        except Exception as e:
            with self._lock:
                job["error"] = str(e)
                job["reply"] = f"智能体执行异常：{e}"
            self._chat_log(message, job["reply"], cli,
                           thinking=job.get("thinking"))
        finally:
            if sel is not None:
                try:
                    sel.close()
                except Exception:
                    pass
            with self._lock:
                job["proc"] = None
                job["running"] = False
                job["done"] = True
                for st in job["steps"]:
                    st["status"] = "done"


    def _active_agent_job(self):
        """当前项目仍在运行的智能体任务：页面刷新后据此接回轮询。"""
        root = os.path.realpath(self.spec_dir) if self.spec_dir else ""
        with self._lock:
            for job_id in sorted(self.agent_jobs):
                job = self.agent_jobs[job_id]
                if not job.get("running"):
                    continue
                jroot = job.get("spec_dir")
                if root and jroot and os.path.realpath(jroot) != root:
                    continue
                return {"job": job_id, "agent": job.get("agent"),
                        "started_at": job.get("started_at") or time.time()}
        return {"job": None}


    def _agent_chat_status(self, job_id):
        with self._lock:
            job = self.agent_jobs.get(job_id)
            if job is None:
                raise RuntimeError("无此智能体任务")
            return {"running": bool(job.get("running", False)),
                    "done": bool(job.get("done", False)),
                    "cancelled": bool(job.get("cancelled", False)),
                    "started_at": job.get("started_at"),
                    "agent": job.get("agent"),
                    "tail": job.get("tail", ""),
                    "steps": list(job.get("steps") or []),
                    "thinking": job.get("thinking", ""),
                    "reply": job.get("reply", ""),
                    "spec_updated": bool(job.get("spec_updated", False)),
                    "diff": list(job.get("diff") or []),
                    "error": job.get("error")}

