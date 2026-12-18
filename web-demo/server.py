#!/usr/bin/env python3
"""文案生产：静态页 + DeepSeek 生成代理 + 账号云端项目。"""

from __future__ import annotations

import json
import os
import re
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import store

ROOT = Path(__file__).resolve().parent


def load_env(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


load_env(ROOT / ".env")
import catalog
store.init_db()

API_KEY = os.environ.get("API_KEY", "").strip()
API_BASE = os.environ.get("API_BASE", "").strip().rstrip("/")
MODEL = os.environ.get("MODEL", "").strip()
PORT = int(os.environ.get("PORT", "8765"))

RISK_WORDS = [
    "根治",
    "治愈",
    "药到病除",
    "100%有效",
    "百分百有效",
    "国家级",
    "最高级",
    "特效",
    "无副作用",
    "立即见效",
    "替代药物",
    "抗癌",
]


def scan_risk(text: str) -> list[str]:
    hits = [w for w in RISK_WORDS if w in (text or "")]
    return list(dict.fromkeys(hits))


def chat_completions(messages: list[dict], temperature: float = 0.85) -> dict:
    if not API_KEY:
        raise RuntimeError("未配置 API_KEY，请在 web-demo/.env 中填写")
    if not API_BASE:
        raise RuntimeError("未配置 API_BASE。请在 .env 填写 OpenAI 兼容地址")
    if not MODEL:
        raise RuntimeError("未配置 MODEL")

    url = f"{API_BASE}/chat/completions"
    body = json.dumps(
        {"model": MODEL, "temperature": temperature, "messages": messages},
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {API_KEY}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"上游 API HTTP {e.code}: {detail[:800]}") from e


def extract_json(text: str) -> dict | list:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{[\s\S]*\}|\[[\s\S]*\]", text)
        if not m:
            raise
        return json.loads(m.group(0))


def build_prompt(payload: dict) -> list[dict]:
    node_id = payload.get("nodeId")
    brief = payload.get("brief") or {}
    locked_title = payload.get("lockedTitle")
    round_no = int(payload.get("round") or 1)

    product = brief.get("productName") or "未命名商品"
    audience = brief.get("audience") or "目标用户"
    highlight = brief.get("highlight") or "核心卖点"
    tone = brief.get("tone") or "真实自然"
    platforms = brief.get("platforms") or ["小红书"]
    platform_text = "、".join(platforms)

    platform_rules = []
    if "小红书" in platforms:
        platform_rules.append("小红书：口语、段落短；标题抓痛点，勿过度标题党。")
    if "抖音" in platforms:
        platform_rules.append("抖音：标题短促有钩子；正文按口播分段，可加【口播】。")
    if len(platforms) > 1:
        platform_rules.append("两平台都选时：标题通用；正文以小红书为主，文末附「抖音口播版」。")
    rules_text = " ".join(platform_rules)

    rules_text += (
        f" 使用场景：{brief.get('scene') or '未提供'}。"
        f"规格及依据：{brief.get('facts') or '未提供'}。"
        f"表达限制：{brief.get('limits') or '无'}。"
    )
    topic = (payload.get("lockedTopic") or {}).get("content")
    if topic and node_id != "topic":
        rules_text += f"三版均须围绕已确认选题「{topic}」，只改变表达方式，不得更换主题。"

    if node_id == "topic":
        task = (
            f"为{product}策划三个不同选题，面向{audience}，卖点：{highlight}，平台：{platform_text}。"
            f"第{round_no}轮。每个选题写清具体场景、受众痛点与切入角度，理由说明推荐原因和需补充的素材。"
            f"只做策划，不写成稿。{rules_text}"
        )
        schema = ('返回三个对象，格式为 {"candidates":[{"axis":"角度简称","label":"选题名",'
                  '"content":"完整选题","rationale":"推荐原因及所需素材"}]}')
    elif node_id == "title":
        task = (
            f"为商品「{product}」写 3 个完全不同的发布标题，平台：{platform_text}。\n"
            f"面向：{audience}；卖点：{highlight}；语气：{tone}。\n"
            f"要求：{rules_text}\n第 {round_no} 轮，三方案差异明显，约 18–28 字。"
        )
        schema = (
            '只输出 JSON。{"candidates":['
            '{"axis":"review","label":"方案A · 测评开箱","content":"标题","rationale":"理由"},'
            '{"axis":"seed","label":"方案B · 生活种草","content":"标题","rationale":"理由"},'
            '{"axis":"convert","label":"方案C · 转化带货","content":"标题","rationale":"理由"}]}'
        )
    elif node_id == "content":
        title_text = (locked_title or {}).get("content") or ""
        task = (
            f"商品「{product}」标题：{title_text}\n"
            f"写 3 版可发布正文，平台：{platform_text}。面向：{audience}；卖点：{highlight}；语气：{tone}。\n"
            f"要求：{rules_text}\n文末附 3–5 个 #标签。第 {round_no} 轮。"
        )
        schema = (
            '只输出 JSON。{"candidates":['
            '{"axis":"review","label":"方案A · 测评正文","content":"正文","rationale":"理由"},'
            '{"axis":"seed","label":"方案B · 种草正文","content":"正文","rationale":"理由"},'
            '{"axis":"convert","label":"方案C · 带货正文","content":"正文","rationale":"理由"}]}'
        )
    else:
        raise RuntimeError(f"不支持的 nodeId: {node_id}")

    return [
        {
            "role": "system",
            "content": (
                "你是「文案生产」助手。一次给 3 个差异化方案。仅依据提供的商品事实，禁止杜撰参数、亲身体验、用户评价或对比结论。"
                "禁止虚假功效与医疗承诺。只输出 JSON。"
            ),
        },
        {"role": "user", "content": task + "\n\n" + schema},
    ]


def normalize_candidates(raw: dict | list, node_id: str, round_no: int) -> list[dict]:
    items = raw if isinstance(raw, list) else (raw.get("candidates") or raw.get("options") or [])
    if not isinstance(items, list) or len(items) < 3:
        raise RuntimeError("模型未返回满 3 个方案，请重试")
    axes = ["review", "seed", "convert"]
    out = []
    for i, item in enumerate(items[:3]):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        out.append(
            {
                "id": f"{node_id}_r{round_no}_c{i + 1}",
                "axis": str(item.get("axis") or axes[i]),
                "label": str(item.get("label") or f"方案{chr(65 + i)}"),
                "content": content,
                "rationale": str(item.get("rationale") or "差异化方向"),
            }
        )
    if len(out) < 3:
        raise RuntimeError("有效方案不足 3 个，请重试")
    return out


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        print("[%s] %s" % (self.log_date_time_string(), fmt % args))

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", f"http://127.0.0.1:{PORT}")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _json(self, code: int, payload: dict) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self._cors()
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except json.JSONDecodeError as e:
            raise ValueError("invalid json") from e

    def _token(self) -> str | None:
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            return auth[7:].strip() or None
        return None

    def _require_user(self) -> dict:
        user = store.user_from_token(self._token())
        if not user:
            raise PermissionError("未登录或登录已过期")
        return user

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        try:
            if path == "/api/catalog" or path.startswith("/api/photo/"):
                if self.headers.get("Host") not in {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}:
                    return self.send_error(403)
                if path == "/api/catalog":
                    return self._json(200, catalog.listing())
                try:
                    data, mime = catalog.image(int(path.split("/")[-1]), self.path.endswith("?thumb"))
                except (ValueError, FileNotFoundError):
                    return self.send_error(404)
                self.send_response(200)
                self.send_header("Content-Type",mime)
                self.send_header("Content-Length",str(len(data)))
                self.send_header("Cross-Origin-Resource-Policy","same-origin")
                self.end_headers()
                return self.wfile.write(data)
            if path == "/api/health":
                self._json(
                    200,
                    {
                        "ok": True,
                        "configured": bool(API_KEY and API_BASE and MODEL),
                        "hasKey": bool(API_KEY),
                        "hasBase": bool(API_BASE),
                        "hasModel": bool(MODEL),
                        "model": MODEL or None,
                        "baseHost": API_BASE.split("//")[-1].split("/")[0] if API_BASE else None,
                        "auth": True,
                    },
                )
                return

            if path == "/api/auth/me":
                user = store.user_from_token(self._token())
                if not user:
                    self._json(401, {"error": "未登录"})
                    return
                self._json(200, {"user": user})
                return

            if path == "/api/projects":
                user = self._require_user()
                self._json(200, {"projects": store.list_projects(user["id"])})
                return

            if path.startswith("/api/projects/"):
                user = self._require_user()
                project_id = urllib.parse.unquote(path[len("/api/projects/") :])
                project = store.get_project(user["id"], project_id)
                if not project:
                    self._json(404, {"error": "项目不存在"})
                    return
                self._json(200, {"project": project})
                return

        except PermissionError as e:
            self._json(401, {"error": str(e)})
            return
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json(500, {"error": str(e)})
            return

        if path not in {"/", "/index.html", "/app.js", "/styles.css", "/compliance.js", "/workspace.js", "/workspace.css"}:
            return self.send_error(404)
        super().do_GET()

    def do_HEAD(self):
        self.send_error(405)

    def do_POST(self) -> None:  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        try:
            if path in ("/api/catalog", "/api/upload"):
                host = self.headers.get("Host")
                if host not in {f"localhost:{PORT}",f"127.0.0.1:{PORT}"} or self.headers.get("Origin") != "http://" + host:
                    return self.send_error(403)
                size = int(self.headers.get("Content-Length",0))
                if not 0 < size <= 20*1024*1024:
                    raise ValueError("单个文件须在 20 MB 以内")
                if path == "/api/catalog":
                    return self._json(200, catalog.save(self._read_json()))
                return self._json(200, catalog.upload(int(self.headers["Product"]),
                    urllib.parse.unquote(self.headers["File-Name"]),self.rfile.read(size)))
            if path == "/api/auth/register":
                body = self._read_json()
                result = store.register_user(body.get("username", ""), body.get("password", ""))
                self._json(200, result)
                return

            if path == "/api/auth/login":
                body = self._read_json()
                result = store.login_user(body.get("username", ""), body.get("password", ""))
                self._json(200, result)
                return

            if path == "/api/auth/logout":
                store.logout_session(self._token())
                self._json(200, {"ok": True})
                return

            if path == "/api/projects":
                user = self._require_user()
                body = self._read_json()
                project = body.get("project") if "project" in body else body
                result = store.upsert_project(user["id"], project)
                self._json(200, result)
                return

            if path == "/api/generate":
                payload = self._read_json()
                started = time.time()
                messages = build_prompt(payload)
                result = chat_completions(messages)
                content = (
                    result.get("choices", [{}])[0].get("message", {}).get("content", "")
                )
                parsed = extract_json(content)
                round_no = int(payload.get("round") or 1)
                candidates = normalize_candidates(parsed, payload.get("nodeId"), round_no)
                for c in candidates:
                    hits = scan_risk(str(c.get("content") or ""))
                    c["riskHits"] = hits
                    c["riskOk"] = len(hits) == 0
                usage = result.get("usage") or {}
                duration_ms = int((time.time() - started) * 1000)
                self._json(
                    200,
                    {
                        "candidates": candidates,
                        "metrics": {
                            "inputTokens": int(usage.get("prompt_tokens") or 0),
                            "outputTokens": int(usage.get("completion_tokens") or 0),
                            "totalTokens": int(
                                usage.get("total_tokens")
                                or (
                                    (usage.get("prompt_tokens") or 0)
                                    + (usage.get("completion_tokens") or 0)
                                )
                            ),
                            "durationMs": duration_ms,
                            "modelId": MODEL,
                        },
                    },
                )
                return

            self._json(404, {"error": "not found"})
        except ValueError as e:
            self._json(400, {"error": str(e)})
        except PermissionError as e:
            self._json(401, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json(500, {"error": str(e)})

    def do_PUT(self) -> None:  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        try:
            if path.startswith("/api/projects/"):
                user = self._require_user()
                project_id = urllib.parse.unquote(path[len("/api/projects/") :])
                body = self._read_json()
                project = body.get("project") if "project" in body else body
                if not isinstance(project, dict):
                    raise ValueError("无效项目数据")
                project["projectId"] = project_id
                result = store.upsert_project(user["id"], project)
                self._json(200, result)
                return
            self._json(404, {"error": "not found"})
        except ValueError as e:
            self._json(400, {"error": str(e)})
        except PermissionError as e:
            self._json(401, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json(500, {"error": str(e)})

    def do_DELETE(self) -> None:  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        try:
            if path.startswith("/api/projects/"):
                user = self._require_user()
                project_id = urllib.parse.unquote(path[len("/api/projects/") :])
                ok = store.delete_project(user["id"], project_id)
                if not ok:
                    self._json(404, {"error": "项目不存在"})
                    return
                self._json(200, {"ok": True})
                return
            self._json(404, {"error": "not found"})
        except PermissionError as e:
            self._json(401, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json(500, {"error": str(e)})


def main() -> None:
    os.chdir(ROOT)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"文案生产 Demo: http://127.0.0.1:{PORT}/")
    print(f"云端库: {store.DB_PATH}")
    print(
        "API:",
        "key=" + ("已设置" if API_KEY else "缺失"),
        "base=" + (API_BASE or "缺失"),
        "model=" + (MODEL or "缺失"),
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
