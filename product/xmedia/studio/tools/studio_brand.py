"""xmedia Studio 品牌套件管理 Mixin（扫描、版本快照、编辑、删除与一键成片）。

从 studio.py 拆出，供 StudioServer 继承复用。
"""

import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)


class BrandKitMixin:
    def _resolve_brand_stem(self, raw):
        raw = str(raw or "").strip()
        if not raw or "/" in raw or "\\" in raw or ".." in raw:
            raise RuntimeError("品牌名不合法")
        d = os.path.realpath(self._brands_dir())
        if os.path.isfile(os.path.join(d, raw + ".json")):
            return d, raw
        if os.path.isdir(d):
            for fn in sorted(os.listdir(d)):
                if fn.endswith(".json"):
                    try:
                        b = json.load(open(os.path.join(d, fn), encoding="utf-8"))
                        if str(b.get("name") or "") == raw:
                            return d, fn[:-5]
                    except (OSError, json.JSONDecodeError):
                        pass
        return d, raw


    def _brand_delete(self, body):
        """品牌 kit 删除：JSON + 专属 logo/截图/多页面图/上下文文档；清理 default pin + 版本历史。"""
        raw = str(body.get("name") or "").strip()
        d, stem = self._resolve_brand_stem(raw)
        rels = {stem + ".json",
                "assets/" + stem + "-logo.png",
                "assets/" + stem + "-logo.jpg",
                "assets/" + stem + "-logo.svg",
                "assets/" + stem + "-logo.webp",
                "assets/" + stem + "-logo.ico",
                "shots/" + stem + "-home.jpg",
                "shots/" + stem + "-mid.jpg",
                "shots/" + stem + "-low.jpg",
                "versions/" + stem + "-v*.json"}  # 版本历史
        jpath = os.path.realpath(os.path.join(d, stem + ".json"))
        if jpath.startswith(d + os.sep) and os.path.isfile(jpath):
            try:
                bdata = json.load(open(jpath, encoding="utf-8"))
                for k in ("logo_image", "screenshot"):
                    val = str(bdata.get(k) or "").strip()
                    if val and not os.path.isabs(val):
                        rels.add(val)
                for sf in (bdata.get("product_surfaces") or []):
                    sp = str((sf or {}).get("path") or "").strip()
                    if sp and not os.path.isabs(sp):
                        rels.add(sp)
                for cf in (bdata.get("context_files") or []):
                    cp = str((cf or {}).get("path") or "").strip()
                    if cp and not os.path.isabs(cp):
                        rels.add(cp)
                        rels.add(cp + ".txt")
                for ff in (bdata.get("font_files") or []):
                    fp_ = str((ff or {}).get("path") or "").strip()
                    if fp_ and not os.path.isabs(fp_):
                        rels.add(fp_)
                for af in (bdata.get("audio_files") or []):
                    ap = str((af or {}).get("path") or "").strip()
                    if ap and not os.path.isabs(ap):
                        rels.add(ap)
            except (OSError, json.JSONDecodeError):
                pass
        removed = []
        for rel in sorted(rels):
            # 处理 versions/ 下的通配符
            if "*" in rel:
                import glob
                for fp in glob.glob(os.path.join(d, rel)):
                    fp_real = os.path.realpath(fp)
                    if fp_real.startswith(d + os.sep) and os.path.isfile(fp_real):
                        os.remove(fp_real)
                        removed.append(os.path.relpath(fp_real, d))
            else:
                fp = os.path.realpath(os.path.join(d, rel))
                if fp.startswith(d + os.sep) and os.path.isfile(fp):
                    os.remove(fp)
                    removed.append(rel)
        pin = os.path.join(d, ".default")
        if os.path.isfile(pin) and open(pin, encoding="utf-8").read().strip() in (stem, raw):
            os.remove(pin)
        return {"ok": True, "name": raw, "removed": removed}


    def _brand_versions_dir(self, d):
        vdir = os.path.join(d, "versions")
        os.makedirs(vdir, exist_ok=True)
        return vdir


    def _brand_save_version(self, d, stem, brand, label="auto"):
        """保存当前品牌为版本快照（保留最近 20 个）。"""
        import time
        vdir = self._brand_versions_dir(d)
        ts = time.strftime("%Y%m%d-%H%M%S")
        vname = f"{stem}-v{ts}-{label}.json"
        vpath = os.path.join(vdir, vname)
        with open(vpath, "w", encoding="utf-8") as f:
            json.dump(brand, f, ensure_ascii=False, indent=1)
            f.write("\n")
        # 清理旧版本，保留最近 20
        versions = sorted(glob.glob(os.path.join(vdir, f"{stem}-v*.json")))
        for old in versions[:-20]:
            try:
                os.remove(old)
            except OSError:
                pass


    def _brand_list_versions(self, d, stem):
        """列出品牌的版本历史。"""
        import glob
        vdir = self._brand_versions_dir(d)
        versions = []
        for vpath in sorted(glob.glob(os.path.join(vdir, f"{stem}-v*.json")), reverse=True):
            try:
                vdata = json.load(open(vpath, encoding="utf-8"))
                fname = os.path.basename(vpath)
                m = re.match(rf"{re.escape(stem)}-v(\d{{8}}-\d{{6}})-(.+)\.json", fname)
                versions.append({
                    "file": fname,
                    "ts": m.group(1) if m else "",
                    "label": m.group(2) if m else "",
                    "colors": len(vdata.get("colors") or []),
                    "palette": vdata.get("palette") or [],
                    "fonts": len(vdata.get("fonts") or []),
                    "has_logo": bool(vdata.get("logo_image") or vdata.get("logo_image_url")),
                })
            except (OSError, json.JSONDecodeError):
                pass
        return {"name": stem, "versions": versions}


    def _brand_restore_version(self, body):
        """回滚到指定版本。"""
        raw = str(body.get("name") or "").strip()
        vfile = str(body.get("version") or "").strip()
        if not raw or not vfile:
            raise ValueError("需要 name 和 version")
        d, stem = self._resolve_brand_stem(raw)
        vpath = os.path.realpath(os.path.join(d, "versions", vfile))
        vdir = os.path.realpath(os.path.join(d, "versions"))
        if not (vpath.startswith(vdir + os.sep) and os.path.isfile(vpath)):
            raise ValueError("版本文件不存在")
        vdata = json.load(open(vpath, encoding="utf-8"))
        # 保存当前为版本前再回滚
        jpath = os.path.realpath(os.path.join(d, stem + ".json"))
        if os.path.isfile(jpath):
            cur = json.load(open(jpath, encoding="utf-8"))
            self._brand_save_version(d, stem, cur, "pre-restore")
        # 回滚
        with open(jpath, "w", encoding="utf-8") as f:
            json.dump(vdata, f, ensure_ascii=False, indent=1)
            f.write("\n")
        return {"ok": True, "name": stem, "restored_from": vfile, "brand": vdata}


    def _brand_update(self, body):
        """在线编辑 Brand Kit：颜色与角色/描述/Voice/规则/Logo/产品截图/参考文档。"""
        import base64
        d, stem = self._resolve_brand_stem(body.get("name"))
        jpath = os.path.realpath(os.path.join(d, stem + ".json"))
        if not (jpath.startswith(d + os.sep) and os.path.isfile(jpath)):
            raise RuntimeError("品牌套件不存在")
        brand = json.load(open(jpath, encoding="utf-8"))

        if "colors" in body and isinstance(body["colors"], list):
            clean = []
            for item in body["colors"][:20]:
                if not isinstance(item, dict):
                    continue
                hx = str(item.get("hex") or "").strip().lower()
                if not re.fullmatch(r"#[0-9a-f]{6}", hx):
                    continue
                clean.append({
                    "hex": hx,
                    "role": str(item.get("role") or "").strip()[:24],
                    "var": str(item.get("var") or "").strip()[:48],
                })
            brand["colors"] = clean
            pri = [c["hex"] for c in clean if c.get("role") in ("primary", "secondary", "accent")]
            rest = [c["hex"] for c in clean if c["hex"] not in pri]
            if pri or rest:
                brand["palette"] = (pri + rest)[:4]
        if "background" in body and re.fullmatch(r"#[0-9a-fA-F]{6}", str(body["background"]).strip()):
            brand["background"] = str(body["background"]).strip().lower()
        if "text_color" in body and re.fullmatch(r"#[0-9a-fA-F]{6}", str(body["text_color"]).strip()):
            brand["text_color"] = str(body["text_color"]).strip().lower()
        if "description" in body:
            brand["description"] = str(body["description"] or "").strip()[:1000]
        if "voice" in body and isinstance(body["voice"], dict):
            v = brand.get("voice") if isinstance(brand.get("voice"), dict) else {}
            nv = body["voice"]
            for k in ("tone", "tagline", "positioning"):
                if k in nv:
                    v[k] = str(nv[k] or "").strip()[:300]
            for k in ("say", "never_say"):
                if k in nv and isinstance(nv[k], list):
                    v[k] = [str(x).strip()[:160] for x in nv[k] if str(x).strip()][:20]
            brand["voice"] = v
        if "rules" in body and isinstance(body["rules"], dict):
            dos = [str(x).strip()[:200] for x in (body["rules"].get("dos") or []) if str(x).strip()][:20]
            donts = [str(x).strip()[:200] for x in (body["rules"].get("donts") or []) if str(x).strip()][:20]
            brand["rules"] = {"dos": dos, "donts": donts}
            brand["rules_txt"] = dos + donts

        def _decode_data_url(data_url, max_bytes=4_000_000):
            s = str(data_url or "")
            if "," not in s or not s.startswith("data:"):
                raise ValueError("上传内容须为 base64 data URL")
            raw_b = base64.b64decode(s.split(",", 1)[1], validate=True)
            if len(raw_b) > max_bytes:
                raise ValueError("文件超过 4MB 上限")
            return raw_b

        if isinstance(body.get("upload_logo"), dict):
            up = body["upload_logo"]
            ext = os.path.splitext(str(up.get("filename") or "logo.png"))[1].lower()
            if ext not in (".png", ".jpg", ".jpeg", ".svg", ".webp", ".ico"):
                raise ValueError("不支持的徽标格式")
            data_bytes = _decode_data_url(up.get("data_url"))
            os.makedirs(os.path.join(d, "assets"), exist_ok=True)
            dest = os.path.join(d, "assets", f"{stem}-logo{ext}")
            with open(dest, "wb") as f:
                f.write(data_bytes)
            brand["logo_image"] = os.path.relpath(dest, d)

        if isinstance(body.get("add_surface"), dict):
            up = body["add_surface"]
            ext = os.path.splitext(str(up.get("filename") or "surface.jpg"))[1].lower()
            if ext not in (".png", ".jpg", ".jpeg", ".webp"):
                raise ValueError("截图仅支持 png/jpg/webp")
            data_bytes = _decode_data_url(up.get("data_url"))
            os.makedirs(os.path.join(d, "shots"), exist_ok=True)
            tag = f"{stem}-surf-{int(time.time() * 1000) % 1000000}{ext}"
            dest = os.path.join(d, "shots", tag)
            with open(dest, "wb") as f:
                f.write(data_bytes)
            rel = "shots/" + tag
            surfs = brand.setdefault("product_surfaces", [])
            surfs.append({
                "path": rel,
                "label": str(up.get("label") or up.get("filename") or "产品界面截图")[:60],
            })
            if not brand.get("screenshot"):
                brand["screenshot"] = rel

        if body.get("remove_surface"):
            rp = str(body["remove_surface"]).strip()
            brand["product_surfaces"] = [
                s for s in (brand.get("product_surfaces") or [])
                if (s or {}).get("path") != rp
            ]
            fp = os.path.realpath(os.path.join(d, rp))
            shots_root = os.path.realpath(os.path.join(d, "shots"))
            if fp.startswith(shots_root + os.sep) and os.path.isfile(fp):
                os.remove(fp)
            if brand.get("screenshot") == rp:
                surfs = brand.get("product_surfaces") or []
                brand["screenshot"] = (surfs[0].get("path") or "") \
                    if surfs and isinstance(surfs[0], dict) else ""

        if isinstance(body.get("text_styles"), list):
            clean_ts = []
            for item in body["text_styles"][:16]:
                if not isinstance(item, dict):
                    continue
                try:
                    sz = max(8, min(200, int(item.get("size") or 16)))
                    fw = max(100, min(950, int(item.get("weight") or 400)))
                    lh = max(0.8, min(3.0, float(item.get("line_height") or 1.4)))
                except (TypeError, ValueError):
                    continue
                clean_ts.append({
                    "role": str(item.get("role") or "body")[:24],
                    "font_family": str(item.get("font_family") or "")[:80],
                    "size": sz,
                    "weight": fw,
                    "line_height": round(lh, 2),
                    "sample": str(item.get("sample") or "")[:60],
                    "count": int(item.get("count") or 1),
                })
            brand["text_styles"] = clean_ts

        if isinstance(body.get("components"), list):
            clean_cp = []
            for item in body["components"][:20]:
                if not isinstance(item, dict):
                    continue
                clean_cp.append({
                    "kind": str(item.get("kind") or "button")[:24],
                    "selector": str(item.get("selector") or ".custom")[:60],
                    "label": str(item.get("label") or "")[:32],
                    "bg": str(item.get("bg") or "")[:40],
                    "bg_image": str(item.get("bg_image") or "")[:140],
                    "color": str(item.get("color") or "")[:40],
                    "border": str(item.get("border") or "")[:60],
                    "shadow": str(item.get("shadow") or "")[:90],
                    "radius": str(item.get("radius") or "")[:24],
                    "padding": str(item.get("padding") or "")[:32],
                    "font_size": int(item.get("font_size") or 14),
                    "font_weight": int(item.get("font_weight") or 400),
                })
            brand["components"] = clean_cp

        def _extract_pdf_text(raw_b):
            import zlib
            chunks = []
            for sm in re.finditer(rb"stream\r?\n(.*?)\r?\n?endstream", raw_b, re.S):
                part = sm.group(1)
                for candidate in (part,):
                    try:
                        candidate = zlib.decompress(part)
                    except Exception:
                        pass
                    for tm in re.finditer(rb"\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj", candidate):
                        raw_s = tm.group(1).replace(rb"\(", b"(").replace(rb"\)", b")").replace(rb"\\", b"\\")
                        txt_s = (raw_s[2:].decode("utf-16-be", "ignore")
                                 if raw_s.startswith(b"\xfe\xff")
                                 else raw_s.decode("utf-8", "ignore"))
                        txt_s = txt_s.strip()
                        if txt_s:
                            chunks.append(txt_s)
            out_txt = " ".join(chunks).strip()
            if not out_txt:
                ascii_runs = re.findall(rb"[A-Za-z0-9\u4e00-\u9fff ,.;:!?%()/_-]{6,}", raw_b)
                out_txt = " ".join(r.decode("utf-8", "ignore") for r in ascii_runs[:120]).strip()
            return out_txt[:40_000]

        if isinstance(body.get("upload_font"), dict):
            up = body["upload_font"]
            fname = os.path.basename(str(up.get("filename") or "font.woff2")).strip()
            ext = os.path.splitext(fname)[1].lower()
            if ext not in (".woff2", ".woff", ".ttf", ".otf"):
                raise ValueError("字体仅支持 woff2/woff/ttf/otf")
            data_bytes = _decode_data_url(up.get("data_url"), max_bytes=8_000_000)
            safe_n = re.sub(r"[^\w.\-]", "_", fname)[:48] or ("font" + ext)
            fdir = os.path.join(d, "fonts", stem)
            os.makedirs(fdir, exist_ok=True)
            dest = os.path.join(fdir, safe_n)
            with open(dest, "wb") as f:
                f.write(data_bytes)
            rel = os.path.relpath(dest, d)
            fam = str(up.get("family") or os.path.splitext(safe_n)[0]).strip()[:80]
            wt = max(100, min(950, int(up.get("weight") or 400)))
            ffs = [x for x in (brand.get("font_files") or []) if (x or {}).get("path") != rel]
            ffs.append({"path": rel, "family": fam, "weight": wt, "bytes": len(data_bytes)})
            brand["font_files"] = ffs
            fams = list(brand.get("fonts") or [])
            if fam and fam not in fams:
                fams.insert(0, fam)
                brand["fonts"] = fams[:8]

        if body.get("remove_font"):
            rp = str(body["remove_font"]).strip()
            brand["font_files"] = [
                x for x in (brand.get("font_files") or []) if (x or {}).get("path") != rp
            ]
            fp = os.path.realpath(os.path.join(d, rp))
            fonts_root = os.path.realpath(os.path.join(d, "fonts"))
            if fp.startswith(fonts_root + os.sep) and os.path.isfile(fp):
                os.remove(fp)

        if isinstance(body.get("upload_audio"), dict):
            up = body["upload_audio"]
            fname = os.path.basename(str(up.get("filename") or "audio.mp3")).strip()
            ext = os.path.splitext(fname)[1].lower()
            if ext not in (".mp3", ".wav", ".m4a", ".aac", ".ogg"):
                raise ValueError("音频仅支持 mp3/wav/m4a/aac/ogg")
            data_bytes = _decode_data_url(up.get("data_url"), max_bytes=8_000_000)
            safe_n = re.sub(r"[^\w.\-]", "_", fname)[:40] or ("audio" + ext)
            os.makedirs(os.path.join(d, "assets"), exist_ok=True)
            dest = os.path.join(d, "assets", f"{stem}-audio-{safe_n}")
            with open(dest, "wb") as f:
                f.write(data_bytes)
            rel = os.path.relpath(dest, d)
            afs = [x for x in (brand.get("audio_files") or []) if (x or {}).get("path") != rel]
            afs.append({
                "path": rel,
                "name": safe_n,
                "kind": str(up.get("kind") or "sting")[:24],
                "bytes": len(data_bytes),
            })
            brand["audio_files"] = afs

        if body.get("remove_audio"):
            rp = str(body["remove_audio"]).strip()
            brand["audio_files"] = [
                x for x in (brand.get("audio_files") or []) if (x or {}).get("path") != rp
            ]
            fp = os.path.realpath(os.path.join(d, rp))
            assets_root = os.path.realpath(os.path.join(d, "assets"))
            if fp.startswith(assets_root + os.sep) and os.path.isfile(fp):
                os.remove(fp)

        if isinstance(body.get("add_context_file"), dict):
            cf = body["add_context_file"]
            fname = os.path.basename(str(cf.get("filename") or "notes.md")).strip()
            ext = os.path.splitext(fname)[1].lower()
            if ext not in (".md", ".txt", ".json", ".csv", ".yaml", ".yml", ".pdf"):
                raise ValueError("参考文档仅支持 md/txt/json/csv/yaml/pdf")
            safe_n = re.sub(r"[^\w.\-]", "_", fname)[:48] or ("note" + ext)
            cdir = os.path.join(d, "context", stem)
            os.makedirs(cdir, exist_ok=True)
            dest = os.path.join(cdir, safe_n)
            if ext == ".pdf" and cf.get("data_url"):
                pdf_bytes = _decode_data_url(cf.get("data_url"), max_bytes=8_000_000)
                with open(dest, "wb") as f:
                    f.write(pdf_bytes)
                txt = _extract_pdf_text(pdf_bytes)
                with open(dest + ".txt", "w", encoding="utf-8") as tf:
                    tf.write(txt)
                size_b = len(pdf_bytes)
            else:
                txt = str(cf.get("content") or "")[:40_000]
                with open(dest, "w", encoding="utf-8") as f:
                    f.write(txt)
                size_b = len(txt.encode("utf-8"))
            rel = os.path.relpath(dest, d)
            cfs = [x for x in (brand.get("context_files") or []) if (x or {}).get("path") != rel]
            cfs.append({
                "path": rel,
                "name": safe_n,
                "bytes": size_b,
                "excerpt": re.sub(r"\s+", " ", txt).strip()[:280] or "（PDF 已存盘，待查阅）",
            })
            brand["context_files"] = cfs

        if body.get("remove_context_file"):
            rp = str(body["remove_context_file"]).strip()
            brand["context_files"] = [
                x for x in (brand.get("context_files") or [])
                if (x or {}).get("path") != rp
            ]
            fp = os.path.realpath(os.path.join(d, rp))
            ctx_root = os.path.realpath(os.path.join(d, "context"))
            if fp.startswith(ctx_root + os.sep) and os.path.isfile(fp):
                os.remove(fp)
            if os.path.isfile(fp + ".txt") and fp.startswith(ctx_root + os.sep):
                os.remove(fp + ".txt")

        with open(jpath, "w", encoding="utf-8") as f:
            json.dump(brand, f, ensure_ascii=False, indent=1)
            f.write("\n")
        return {"ok": True, "brand": brand}


    def _brands_dir(self):
        return os.path.expanduser(
            os.environ.get("XMEDIA_BRAND_DIR", "~/.xmedia/brands"))


    def _brands_list(self):
        """品牌 kits 清单（HF Brand kits 左栏列表）：名/来源/色板/字体/
        logo/是否默认。brand JSON 很小，全量随列表下发，详情免二次请求。"""
        d = self._brands_dir()
        pin = os.path.join(d, ".default")
        pinned = ""
        if os.path.isfile(pin):
            try:
                pinned = open(pin, encoding="utf-8").read().strip()
            except OSError:
                pinned = ""
        kits = []
        if os.path.isdir(d):
            for f in sorted(os.listdir(d)):
                if not f.endswith(".json"):
                    continue
                try:
                    b = json.load(open(os.path.join(d, f),
                                       encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                base_name = f[:-5]
                b["_id"] = base_name
                b["_default"] = (base_name == pinned)
                # Files 清单（HF kit 的 Files 分类）：该 kit 专属的
                # 落盘文件（JSON/logo/截图），相对路径+大小。
                files = []
                for rel in (f, "assets/" + base_name + "-logo.png",
                            "assets/" + base_name + "-logo.jpg",
                            "assets/" + base_name + "-logo.svg",
                            "assets/" + base_name + "-logo.webp",
                            "shots/" + base_name + "-home.jpg",
                            "shots/" + base_name + "-mid.jpg",
                            "shots/" + base_name + "-low.jpg"):
                    fp = os.path.join(d, rel)
                    if os.path.isfile(fp):
                        files.append({"path": rel,
                                      "bytes": os.path.getsize(fp)})
                seen_f = {x["path"] for x in files}
                for extra in ((b.get("product_surfaces") or []) + (b.get("context_files") or []) +
                              (b.get("font_files") or []) + (b.get("audio_files") or [])):
                    rp = str((extra or {}).get("path") or "").strip()
                    if rp and rp not in seen_f and os.path.isfile(os.path.join(d, rp)):
                        seen_f.add(rp)
                        files.append({"path": rp, "bytes": os.path.getsize(os.path.join(d, rp))})
                b["_files"] = files
                kits.append(b)
        return {"brands": kits}


    def _brand_scan_api(self, body):
        """HF Brand kits 的「Scan my site」：抓站点色板/字体/logo 存 kit
        （subprocess 复用 xmedia brand scan，扫描同步、至多 ~60s）。"""
        url = str(body.get("url") or "").strip()
        if not url:
            raise ValueError("需要 url")
        if url.lower().startswith("file://"):
            raise ValueError("HTTP 接口不允许扫描本地 file:// URL")
        name = re.sub(r"[^\w\-]", "", str(body.get("name") or ""))[:24]
        if not name:
            host = url.split("//", 1)[-1].split("/", 1)[0]
            host = host.split(":")[0].lower()
            if host.startswith("www."):
                host = host[4:]
            name = re.sub(r"[^\w\-]", "", host.split(".")[0]) or "scanned"
        self._ensure_playwright_core()
        try:
            r = subprocess.run(
                [sys.executable, os.path.join(TOOLS_DIR, "xmedia.py"),
                 "brand", "scan", name, "--url", url],
                capture_output=True, text=True, timeout=60,
                cwd=os.path.dirname(TOOLS_DIR))
        except subprocess.TimeoutExpired:
            raise ValueError("扫描超时（网站响应太慢），稍后再试")
        fpath = os.path.join(self._brands_dir(), name + ".json")
        if r.returncode != 0 or not os.path.isfile(fpath):
            tail = [ln for ln in (r.stderr or r.stdout or "").strip()
                    .splitlines() if ln.strip()]
            raise ValueError("扫描失败：" +
                             (tail[-1] if tail else "未知错误"))
        brand = json.load(open(fpath, encoding="utf-8"))
        return {"ok": True, "name": name, "brand": brand}


    def _brand_default(self, body):
        """default pin（HF brand kits 的 default 语义）：新项目创建时
        自动应用该品牌；name 为空 = 取消 pin。"""
        name = str(body.get("name") or "").strip()
        if name and not re.fullmatch(r"[\w\-]+", name):
            raise ValueError("品牌名不合法")
        d = self._brands_dir()
        os.makedirs(d, exist_ok=True)
        pin = os.path.join(d, ".default")
        if not name:
            if os.path.isfile(pin):
                os.remove(pin)
            return {"ok": True, "default": ""}
        if not os.path.isfile(os.path.join(d, name + ".json")):
            raise ValueError(f"品牌 {name} 不存在")
        with open(pin, "w", encoding="utf-8") as fh:
            fh.write(name + "\n")
        return {"ok": True, "default": name}


    def _brand_visibility(self, body):
        """设置品牌可见性：public（所有项目可见）或 private（仅创建者可见，默认）。
        共享机制：public kit 在所有项目的品牌下拉里可见；private 仅在创建它的上下文可见。
        元数据存 brand.json 的 _visibility 字段。"""
        name = str(body.get("name") or "").strip()
        vis = str(body.get("visibility") or "private").strip()
        if vis not in ("public", "private"):
            raise ValueError("visibility 必须是 public 或 private")
        if not name or not re.fullmatch(r"[\w\-]+", name):
            raise ValueError("品牌名不合法")
        d = self._brands_dir()
        jpath = os.path.join(d, name + ".json")
        if not os.path.isfile(jpath):
            raise ValueError(f"品牌 {name} 不存在")
        brand = json.load(open(jpath, encoding="utf-8"))
        brand["_visibility"] = vis
        # 保存版本
        self._brand_save_version(d, name, brand, "visibility")
        with open(jpath, "w", encoding="utf-8") as f:
            json.dump(brand, f, ensure_ascii=False, indent=1)
            f.write("\n")
        return {"ok": True, "name": name, "visibility": vis}


    def _brand_link_project(self, body):
        """将品牌关联到指定项目（双向绑定）：
        - brand.json 增加 _projects: [project_name, ...]
        - project spec.json 增加 brand_ref: {name, version_ts}
        支持多项目共享同一套件。"""
        name = str(body.get("name") or "").strip()
        project = str(body.get("project") or "").strip()
        action = str(body.get("action") or "link").strip()  # link / unlink
        if not name or not re.fullmatch(r"[\w\-]+", name):
            raise ValueError("品牌名不合法")
        if not project or not re.fullmatch(r"[\w\-]+", project):
            raise ValueError("项目名不合法")
        d = self._brands_dir()
        jpath = os.path.join(d, name + ".json")
        if not os.path.isfile(jpath):
            raise ValueError(f"品牌 {name} 不存在")
        proj_dir = os.path.join(self._projects_root(), project)
        if not os.path.isdir(proj_dir):
            raise ValueError(f"项目 {project} 不存在")
        brand = json.load(open(jpath, encoding="utf-8"))
        projects = list(brand.get("_projects") or [])
        if action == "link":
            if project not in projects:
                projects.append(project)
        elif action == "unlink":
            projects = [p for p in projects if p != project]
        else:
            raise ValueError("action 必须是 link 或 unlink")
        brand["_projects"] = projects
        # 更新项目的 brand_ref
        spec_path = os.path.join(proj_dir, "spec.json")
        if os.path.isfile(spec_path):
            spec = json.load(open(spec_path, encoding="utf-8"))
            if action == "link":
                spec["brand_ref"] = {"name": name, "version_ts": time.strftime("%Y%m%d-%H%M%S")}
            elif action == "unlink" and spec.get("brand_ref", {}).get("name") == name:
                spec.pop("brand_ref", None)
            with open(spec_path, "w", encoding="utf-8") as f:
                json.dump(spec, f, ensure_ascii=False, indent=1)
                f.write("\n")
        # 保存版本
        self._brand_save_version(d, name, brand, "projects")
        with open(jpath, "w", encoding="utf-8") as f:
            json.dump(brand, f, ensure_ascii=False, indent=1)
            f.write("\n")
        return {"ok": True, "name": name, "projects": projects, "action": action}


    def _brand_list_versions_api(self, body):
        """获取品牌版本历史。"""
        name = str(body.get("name") or "").strip()
        if not name or not re.fullmatch(r"[\w\-]+", name):
            raise ValueError("品牌名不合法")
        d = self._brands_dir()
        jpath = os.path.join(d, name + ".json")
        if not os.path.isfile(jpath):
            raise ValueError(f"品牌 {name} 不存在")
        return self._brand_list_versions(d, name)


    def _brand_restore_version_api(self, body):
        """回滚到指定版本。"""
        return self._brand_restore_version(body)


    def _brand_distill(self, body):
        """AI 蒸馏品牌套件：提炼色板角色、品牌语调 voice 与视觉/文案 rules，自动留存快照。"""
        import studio_ai
        raw = str((body or {}).get("name") or "").strip()
        if not raw:
            raise ValueError("需要品牌名称 name")
        d, stem = self._resolve_brand_stem(raw)
        jpath = os.path.realpath(os.path.join(d, stem + ".json"))
        if not (jpath.startswith(d + os.sep) and os.path.isfile(jpath)):
            raise ValueError(f"品牌 {raw} 不存在")
        brand = json.load(open(jpath, encoding="utf-8"))
        self._brand_save_version(d, stem, brand, "pre-ai-distill")
        llm_cfg = self._effective_llm_config() if hasattr(self, "_effective_llm_config") else None
        distilled, meta = studio_ai.distill_brand_kit(brand, d, llm_cfg=llm_cfg)
        with open(jpath, "w", encoding="utf-8") as f:
            json.dump(distilled, f, ensure_ascii=False, indent=1)
            f.write("\n")
        return {"ok": True, "name": stem, "brand": distilled, "meta": meta}


    def _brand_create_video(self, body):
        """基于已扫描品牌（站点核心文案 + 截图 + Logo + 色板）一键创建宣传视频项目。"""
        import agent
        import storyboard
        import validate
        name = str(body.get("name") or "").strip()
        if not name or not re.fullmatch(r"[\w\-]+", name):
            raise ValueError("品牌名不合法")
        bdir = self._brands_dir()
        bfile = os.path.join(bdir, name + ".json")
        if not os.path.isfile(bfile):
            raise ValueError(f"品牌 {name} 不存在")
        brand = json.load(open(bfile, encoding="utf-8"))
        summary = brand.get("site_summary") or {}
        vdict = brand.get("voice") if isinstance(brand.get("voice"), dict) else {}
        hero = str(summary.get("hero_title") or brand.get("logo_text") or name).strip()
        sub = str(vdict.get("tagline") or summary.get("hero_subtitle") or summary.get("description") or brand.get("description") or "品牌官网核心亮点").strip()
        bullets = [str(b).strip() for b in (summary.get("bullets") or vdict.get("say") or []) if str(b).strip()]
        host = str(brand.get("source_url") or "").split("//")[-1].split("/")[0]

        fmt = str(body.get("format") or "16:9")
        if fmt not in ("16:9", "9:16", "1:1", "4:5"):
            fmt = "16:9"
        slug = re.sub(r"[^\w\-]", "-", f"{name}-launch").strip("-")[:28]
        proj_dir = self._projects_root()
        os.makedirs(proj_dir, exist_ok=True)
        cand = slug
        n = 2
        while os.path.exists(os.path.join(proj_dir, cand)):
            cand = f"{slug}-{n}"
            n += 1
        d = os.path.join(proj_dir, cand)
        os.makedirs(os.path.join(d, "assets"), exist_ok=True)

        # 把品牌 logo 和网站首屏截图拷贝进项目 assets/，确保离线沙箱播放与导出可用
        logo_rel = ""
        li = brand.get("logo_image") or ""
        if li:
            src_logo = os.path.join(bdir, li) if not os.path.isabs(li) else li
            if os.path.isfile(src_logo):
                dst_logo = os.path.join(d, "assets", os.path.basename(src_logo))
                shutil.copy2(src_logo, dst_logo)
                logo_rel = "assets/" + os.path.basename(src_logo)
                brand["logo_src"] = logo_rel
        surf_cands = []
        if brand.get("screenshot"):
            surf_cands.append((brand["screenshot"], "首页首屏概览"))
        for sf in (brand.get("product_surfaces") or []):
            sp = (sf or {}).get("path")
            if sp and all(sp != x[0] for x in surf_cands):
                surf_cands.append((sp, (sf or {}).get("label") or "核心界面"))
        surface_rels = []
        for sp, slbl in surf_cands[:3]:
            src_shot = os.path.join(bdir, sp) if not os.path.isabs(sp) else sp
            if os.path.isfile(src_shot):
                dst_shot = os.path.join(d, "assets", "brand-" + os.path.basename(src_shot))
                shutil.copy2(src_shot, dst_shot)
                surface_rels.append(("assets/" + os.path.basename(dst_shot), slbl))
        shot_rel = surface_rels[0][0] if surface_rels else ""

        pal = brand.get("palette") or ["#1a1a2e", "#16213e", "#0f3460"]
        bg_c = brand.get("background") or pal[0]
        ink_c = brand.get("text_color") or "#f0f0f5"
        tts_v = brand.get("tts_voice") or (brand.get("voice") if isinstance(brand.get("voice"), str) else "Tingting")
        spec = storyboard.build("launch", hero, fmt=fmt, voice=tts_v)
        ai_mode = "heuristic"
        scenes = None
        if body.get("use_ai", True):
            import studio_ai
            llm_cfg = self._effective_llm_config() if hasattr(self, "_effective_llm_config") else None
            ai_scenes, ai_meta = studio_ai.plan_brand_video(
                brand, fmt=fmt, topic=str(body.get("topic") or ""),
                surface_rels=surface_rels, llm_cfg=llm_cfg)
            if ai_scenes:
                scenes = ai_scenes
                ai_mode = str(ai_meta.get("mode") or "llm")
        if not scenes:
            scenes = [
                {
                    "type": "title",
                    "kicker": host.upper() if host else name.upper(),
                    "text": hero[:60],
                    "subtitle": sub[:100],
                    "duration": 3.5,
                    "bg": bg_c,
                    "text_color": ink_c,
                    "animation": "fade_in_up",
                },
                {
                    "type": "list",
                    "kicker": "CORE HIGHLIGHTS",
                    "text": "为什么选择 " + (brand.get("logo_text") or name),
                    "items": bullets[:3] if bullets else [
                        sub[:32] or "更简洁直观的使用体验",
                        "开箱即用，效率大幅提升",
                        "全流程确定性品质交付",
                    ],
                    "duration": 4.0,
                    "bg": pal[0],
                    "text_color": "#ffffff",
                    "animation": "slide_in_left",
                    "transition": "fade",
                },
            ]
            if shot_rel:
                scenes.append({
                    "type": "text",
                    "kicker": "LIVE PREVIEW",
                    "text": (hero[:36] + " · 真实界面一览") if hero else "官网实景概览",
                    "content": [{"text": (summary.get("description") or sub)[:70]}],
                    "image": {"src": shot_rel, "mode": "backdrop"},
                    "duration": 3.8,
                    "bg": bg_c,
                    "text_color": "#ffffff",
                    "animation": "zoom_in",
                    "transition": "wipe",
                })
            if len(surface_rels) >= 2:
                scenes.append({
                    "type": "text",
                    "kicker": "FEATURE TOUR",
                    "text": surface_rels[1][1],
                    "content": [{"text": (bullets[1] if len(bullets) > 1 else sub)[:70]}],
                    "image": {"src": surface_rels[1][0], "mode": "backdrop"},
                    "duration": 3.5,
                    "bg": bg_c,
                    "text_color": "#ffffff",
                    "animation": "fade_in_up",
                    "transition": "slide-left",
                })
            scenes.append({
                "type": "stats",
                "kicker": "BY THE NUMBERS",
                "value": (bullets[0][:12] if bullets and re.search(r"\d", bullets[0]) else "10×"),
                "description": bullets[-1][:48] if bullets else "全面提速工作流程",
                "duration": 3.2,
                "bg": pal[min(1, len(pal) - 1)],
                "text_color": "#ffffff",
                "animation": "pop_in",
                "transition": "slide-left",
            })
            scenes.append({
                "type": "outro",
                "text": brand.get("outro_text") or (f"立即访问 {host}" if host else f"探索 {name}"),
                "duration": 2.8,
                "bg": pal[min(2, len(pal) - 1)],
                "text_color": "#ffffff",
                "animation": "fade_in",
                "transition": "fade",
            })
        spec["scenes"] = scenes
        spec["background"] = bg_c
        spec["composition"]["id"] = cand
        spec["transitions"] = {"type": "fade", "duration": 0.45}
        spec, _ = agent.apply_brand(spec, brand)

        spec_file = os.path.join(d, "spec.json")
        with open(spec_file, "w", encoding="utf-8") as f:
            json.dump(spec, f, ensure_ascii=False, indent=1)
            f.write("\n")
        with self._lock:
            self.contract_path = os.path.join(d, "contract.html")
            self.spec_path = spec_file
            self.spec_dir = d
            self.current_spec = spec
            self._register_spec_paths(spec)
            self._compose()
            _, errors, _, _ = validate.validate(self.current_html)
        return {"ok": True, "name": cand, "url": "/project/" + cand,
                "scenes": len(scenes), "errors": errors, "ai_mode": ai_mode}

