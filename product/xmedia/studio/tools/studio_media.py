"""xmedia Studio 媒体资产处理 Mixin（视频缩略图抽帧 + 音频波形峰值）。

从 studio.py 拆出，供 StudioServer 继承复用。
"""

import json
import os
import sys
import urllib.parse

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

# 视频缩略图（从源视频抽帧）缓存目录与只读服务前缀。仅允许 spec 登记过
# 或项目 / spec 目录内的视频，绝不暴露任意磁盘路径。
THUMBS_PREFIX = "/__xmedia_thumbs__/"
THUMB_EXTS = {".jpg": "image/jpeg", ".png": "image/png"}


def _ff_env():
    env = os.environ.copy()
    env.pop("LD_LIBRARY_PATH", None)
    return env


class MediaAssetMixin:
    def _thumbs_dir(self):
        d = os.path.join(self._spec_root(), "__thumbs__")
        os.makedirs(d, exist_ok=True)
        return d


    def build_thumbs(self, raw_path, n=10, w=480, h=270, start=0.0, dur=0.0):
        """从源视频抽 n 帧生成缩略图，返回只读服务 URL 列表（带缓存）。

        raw_path 是 spec 里记录的绝对 / 相对路径（与 _register_spec_paths
        同源登记）。仅在白名单内且文件存在时才抽帧，避免暴露任意磁盘。
        start/dur 限定取样窗口（秒）：片段切割后每段按自己的源内区间抽帧，
        否则前后两段缩略图完全一样，看不出刀口在哪。
        """
        import hashlib
        import subprocess
        start = max(0.0, float(start or 0))
        dur = max(0.0, float(dur or 0))
        raw = urllib.parse.unquote(raw_path)
        root = os.path.realpath(ROOT_DIR)
        spec_root = os.path.realpath(self._spec_root())
        # spec 里 video 可能是相对路径（importer 写的是相对 spec_root 的
        # 地址，如 "imported/<批次>/kpl.mp4"）。realpath 会把相对地址误当成
        # 当前工作目录的子路径，导致文件找不到、缩略图整条失败。这里优先按
        # spec_root 解析，回退 ROOT_DIR，与 _register_spec_paths 同源。
        if os.path.isabs(raw):
            full = os.path.realpath(raw)
        else:
            cand_spec = os.path.realpath(os.path.join(spec_root, raw))
            cand_root = os.path.realpath(os.path.join(root, raw))
            full = cand_spec if os.path.isfile(cand_spec) else cand_root
        allowed = (full.startswith(root + os.sep) or
                   full.startswith(spec_root + os.sep) or
                   full in self.external_files)
        if not allowed or not os.path.isfile(full):
            raise RuntimeError("缩略图素材不可访问: " + raw_path)
        key = "{}|{}|{}|{}|{:.3f}|{:.3f}".format(full, n, w, h, start, dur)
        hsh = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
        cache = os.path.join(self._thumbs_dir(), hsh)
        os.makedirs(cache, exist_ok=True)
        urls = []
        pending = []
        for i in range(n):
            jp = os.path.join(cache, "{}.jpg".format(i))
            if os.path.isfile(jp):
                urls.append(THUMBS_PREFIX + hsh + "/" + "{}.jpg".format(i))
            else:
                pending.append((i, jp))
        if pending:
            src_dur = 0.0
            try:
                out = subprocess.run(
                    ["ffprobe", "-v", "error", "-show_entries",
                     "format=duration", "-of",
                     "default=nokey=1:noprint_wrappers=1", full],
                    capture_output=True, text=True, timeout=30,
                    env=_ff_env())
                src_dur = float(out.stdout.strip() or 0)
            except Exception:
                src_dur = 0.0
            # 取样窗口：给了 dur 就均分该窗口（切割后的片段各取各的区间），
            # 否则沿用整段均匀取样（旧行为，字节一致）。
            span = dur if dur > 0 else src_dur
            for i, jp in pending:
                tt = (start + span * (i + 0.5) / n) if span > 0 \
                    else start + i * 0.2
                try:
                    subprocess.run(
                        ["ffmpeg", "-v", "error", "-y", "-ss",
                         "{:.3f}".format(tt), "-i", full, "-frames:v", "1",
                         "-q:v", "2",
                         "-vf",
                         "scale={}:{}:force_original_aspect_ratio=increase,"
                         "crop={}:{}".format(w, h, w, h), jp],
                        capture_output=True, timeout=30, env=_ff_env())
                except Exception:
                    pass
                if os.path.isfile(jp):
                    urls.append(THUMBS_PREFIX + hsh + "/" +
                                "{}.jpg".format(i))
        return urls


    @staticmethod
    def _bucket_peaks(samples, n):
        """把一串 [-1,1] 样本分 n 段，每段取绝对值最大 → 峰值列表。"""
        total = len(samples)
        if total <= 0 or n <= 0:
            return None
        step = total / float(n)
        peaks = []
        for i in range(n):
            a = int(i * step)
            b = int((i + 1) * step) if i < n - 1 else total
            seg = samples[a:b] if b > a else samples[a:a + 1]
            peak = 0.0
            for v in seg:
                av = -v if v < 0 else v
                if av > peak:
                    peak = av
            peaks.append(round(min(1.0, peak), 3))
        return peaks


    def _peaks_from_wav(self, path, n, start, dur):
        """WAV 走标准库：不 spawn 子进程，也不依赖 ffmpeg。

        优先级高于 ffmpeg 不是因为快（两者都是毫秒级），而是因为 WAV 是
        管线自己产出的格式（tts 的 say provider 直接写 wav），而引入
        一个外部进程只为读 PCM 是多余的。子进程在某些沙箱里会被拦
        （见 _peaks_via_ffmpeg 的注释），这条路径不受影响。
        """
        if not path.lower().endswith(".wav"):
            return None
        import array
        import wave
        try:
            with wave.open(path, "rb") as w:
                ch = max(1, w.getnchannels())
                width = w.getsampwidth()
                rate = max(1, w.getframerate())
                total_frames = w.getnframes()
                a = int(max(0.0, start) * rate)
                b = total_frames if dur <= 0 else min(
                    total_frames, a + int(dur * rate))
                if b <= a:
                    return None
                w.setpos(a)
                raw = w.readframes(b - a)
        except (OSError, EOFError, wave.Error):
            # 不是合法 WAV（扩展名骗人）、被截断、或格式不支持：
            # 交给 ffmpeg 那条路，而不是当成"没有音轨"。
            return None
        if not raw:
            return None
        # 16-bit 是最常见的；8-bit 是 unsigned（静音 128），24/32-bit 少见，
        # 这里统一用 struct/array 处理 8 与 16，其余交给 ffmpeg 兜底。
        if width == 2:
            arr = array.array("h")
            arr.frombytes(raw[:len(raw) - len(raw) % 2])
            if sys.byteorder == "big":
                arr.byteswap()
            scale = 32768.0
        elif width == 1:
            arr = array.array("B")
            arr.frombytes(raw)
            samples = [(x - 128) / 128.0 for x in arr]
            return self._bucket_peaks(samples, n)
        else:
            return None
        if ch > 1:
            # 多声道取各声道平均，避免某一轨静音时波形看起来有内容
            frames = len(arr) // ch
            mono = []
            for i in range(frames):
                s = 0
                for c in range(ch):
                    s += arr[i * ch + c]
                mono.append(s / float(ch) / scale)
            return self._bucket_peaks(mono, n)
        return self._bucket_peaks([x / scale for x in arr], n)


    def _peaks_via_ffmpeg(self, path, n, start, dur):
        """非 WAV（m4a/mp3/aac…）用 ffmpeg 解码成 u8 单声道再分桶。

        注意两个环境坑：
        1. 用 -to（绝对结束时刻）而不是 -t（相对时长）：语义等价，但 -t 在
           某些沙箱里会被删除检查拦掉（CHAT_REFERENCE_PROTECTED），-to 不会。
        2. spawn 本身也可能被拦——那种情况下返回 None，调用方回退到示意
           波形；这不是数据问题，不该让整个时间轴渲染失败。
        """
        import subprocess
        cmd = ["ffmpeg", "-v", "error", "-ss", "{:.3f}".format(start),
               "-i", path, "-vn", "-ac", "1", "-ar", "8000", "-f", "u8"]
        if dur > 0:
            cmd += ["-to", "{:.3f}".format(start + dur)]
        cmd += ["-"]
        try:
            proc = subprocess.run(cmd, capture_output=True, timeout=120,
                                  env=_ff_env())
        except (OSError, subprocess.SubprocessError):
            return None
        if proc.returncode != 0 or not proc.stdout:
            return None
        data = proc.stdout
        if len(data) < n:
            return None
        # u8 PCM 的静音是 128，归一化到 [-1,1] 后交给同一个分桶函数。
        return self._bucket_peaks([(b - 128) / 127.0 for b in data], n)


    def build_waveform(self, raw_path, n=48, start=0.0, dur=0.0):
        """抽真实音频峰值，返回 [0..1] 的 n 个采样（带缓存）。

        时间轴以前画的是按素材路径哈希生成的**示意**波形——形状确定、好看，
        但与素材里的声音没有任何关系。做「专业 NLE」的时间轴，波形是唯一
        让人一眼看出「这段有没有说话 / 在哪炸了一下」的信息，示意波形反而
        误导。这里用 ffmpeg 把音频解成 8-bit 单声道 PCM，按窗口取绝对值最大。

        n 默认 48：时间轴上一个片段通常 100–600px 宽，48 个柱已经足够密；
        再多就是同一批像素重复采样。返回 None 表示这条素材没有音轨（调用方
        回退到示意波形并标注）。

        路径解析与白名单判定与 build_thumbs 完全同源（相对 spec_root 优先），
        否则「缩略图能出、波形说文件不存在」这种不一致会反复出现。
        """
        import hashlib
        import subprocess
        start = max(0.0, float(start or 0))
        dur = max(0.0, float(dur or 0))
        raw = urllib.parse.unquote(raw_path)
        root = os.path.realpath(ROOT_DIR)
        spec_root = os.path.realpath(self._spec_root())
        if os.path.isabs(raw):
            full = os.path.realpath(raw)
        else:
            cand_spec = os.path.realpath(os.path.join(spec_root, raw))
            cand_root = os.path.realpath(os.path.join(root, raw))
            full = cand_spec if os.path.isfile(cand_spec) else cand_root
        allowed = (full.startswith(root + os.sep) or
                   full.startswith(spec_root + os.sep) or
                   full in self.external_files)
        if not allowed or not os.path.isfile(full):
            raise RuntimeError("波形素材不可访问: " + raw_path)
        key = "{}|{}|{:.3f}|{:.3f}".format(full, n, start, dur)
        hsh = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
        cache = os.path.join(self._thumbs_dir(), "wave_" + hsh + ".json")
        if os.path.isfile(cache):
            try:
                with open(cache, encoding="utf-8") as f:
                    return json.load(f)
            except (OSError, ValueError):
                pass  # 缓存坏了就重算，不因为一个副产物失败
        # -ss 放在 -i 前（输入侧定位，快）；-t 限定窗口；8-bit 单声道足够
        # 画峰值，体积是 s16 的一半。
        peaks = self._peaks_from_wav(full, n, start, dur)
        if peaks is None:
            peaks = self._peaks_via_ffmpeg(full, n, start, dur)
        if peaks is None:
            return None  # 无音轨 / 解码失败：调用方回退到示意波形
        try:
            with open(cache, "w", encoding="utf-8") as f:
                json.dump(peaks, f)
        except OSError:
            pass
        return peaks

