"""SQLite：用户账号 + 云端项目存储。"""

from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "data" / "wenan.db"


def _conn() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              username TEXT NOT NULL UNIQUE COLLATE NOCASE,
              password_hash TEXT NOT NULL,
              salt TEXT NOT NULL,
              created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
              token TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              created_at REAL NOT NULL,
              expires_at REAL NOT NULL,
              FOREIGN KEY(user_id) REFERENCES users(id)
            );
            CREATE TABLE IF NOT EXISTS projects (
              project_id TEXT NOT NULL,
              user_id INTEGER NOT NULL,
              title TEXT NOT NULL,
              payload TEXT NOT NULL,
              created_at REAL NOT NULL,
              updated_at REAL NOT NULL,
              PRIMARY KEY(user_id, project_id),
              FOREIGN KEY(user_id) REFERENCES users(id)
            );
            CREATE INDEX IF NOT EXISTS idx_projects_user_updated
              ON projects(user_id, updated_at DESC);
            """
        )


def _hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000
    ).hex()


def register_user(username: str, password: str) -> dict:
    username = (username or "").strip()
    password = password or ""
    if len(username) < 3 or len(username) > 32:
        raise ValueError("用户名需 3–32 个字符")
    if not username.replace("_", "").isalnum():
        raise ValueError("用户名仅支持字母、数字、下划线")
    if len(password) < 6:
        raise ValueError("密码至少 6 位")

    salt = secrets.token_hex(16)
    password_hash = _hash_password(password, salt)
    now = time.time()
    try:
        with _conn() as conn:
            cur = conn.execute(
                "INSERT INTO users(username, password_hash, salt, created_at) VALUES (?,?,?,?)",
                (username, password_hash, salt, now),
            )
            user_id = int(cur.lastrowid)
    except sqlite3.IntegrityError as e:
        raise ValueError("用户名已被占用") from e

    token = create_session(user_id)
    return {"token": token, "user": {"id": user_id, "username": username}}


def login_user(username: str, password: str) -> dict:
    username = (username or "").strip()
    password = password or ""
    with _conn() as conn:
        row = conn.execute(
            "SELECT id, username, password_hash, salt FROM users WHERE username = ?",
            (username,),
        ).fetchone()
    if not row:
        raise ValueError("用户名或密码错误")
    if _hash_password(password, row["salt"]) != row["password_hash"]:
        raise ValueError("用户名或密码错误")
    token = create_session(int(row["id"]))
    return {"token": token, "user": {"id": int(row["id"]), "username": row["username"]}}


def create_session(user_id: int, days: int = 30) -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    expires = now + days * 86400
    with _conn() as conn:
        conn.execute(
            "INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES (?,?,?,?)",
            (token, user_id, now, expires),
        )
    return token


def logout_session(token: str | None) -> None:
    if not token:
        return
    with _conn() as conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))


def user_from_token(token: str | None) -> dict | None:
    if not token:
        return None
    now = time.time()
    with _conn() as conn:
        row = conn.execute(
            """
            SELECT u.id, u.username, s.expires_at
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        if not row:
            return None
        if float(row["expires_at"]) < now:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            return None
    return {"id": int(row["id"]), "username": row["username"]}


def list_projects(user_id: int) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            """
            SELECT project_id, title, created_at, updated_at
            FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC
            """,
            (user_id,),
        ).fetchall()
    return [
        {
            "projectId": r["project_id"],
            "title": r["title"],
            "createdAt": _iso(r["created_at"]),
            "updatedAt": _iso(r["updated_at"]),
        }
        for r in rows
    ]


def get_project(user_id: int, project_id: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute(
            "SELECT payload FROM projects WHERE user_id = ? AND project_id = ?",
            (user_id, project_id),
        ).fetchone()
    if not row:
        return None
    return json.loads(row["payload"])


def upsert_project(user_id: int, project: dict) -> dict:
    if not isinstance(project, dict) or not project.get("projectId"):
        raise ValueError("无效项目数据")
    project_id = str(project["projectId"])
    title = str(project.get("title") or "未命名商品")[:120]
    now = time.time()
    created = _parse_iso(project.get("createdAt")) or now
    updated = _parse_iso(project.get("updatedAt")) or now
    project["updatedAt"] = _iso(updated)
    if not project.get("createdAt"):
        project["createdAt"] = _iso(created)
    payload = json.dumps(project, ensure_ascii=False)
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO projects(project_id, user_id, title, payload, created_at, updated_at)
            VALUES (?,?,?,?,?,?)
            ON CONFLICT(user_id, project_id) DO UPDATE SET
              title=excluded.title,
              payload=excluded.payload,
              updated_at=excluded.updated_at
            """,
            (project_id, user_id, title, payload, created, updated),
        )
    return {"ok": True, "projectId": project_id}


def delete_project(user_id: int, project_id: str) -> bool:
    with _conn() as conn:
        cur = conn.execute(
            "DELETE FROM projects WHERE user_id = ? AND project_id = ?",
            (user_id, project_id),
        )
        return cur.rowcount > 0


def _iso(ts: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(float(ts)))


def _parse_iso(value) -> float | None:
    if not value:
        return None
    try:
        # accept epoch or ISO-ish
        if isinstance(value, (int, float)):
            return float(value)
        s = str(value).replace("Z", "+00:00")
        # fallback: store as now if parse fails later
        from datetime import datetime

        return datetime.fromisoformat(s).timestamp()
    except Exception:
        return None
