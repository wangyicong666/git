"""Local product catalogue, separate from the static web directory."""
from pathlib import Path
from contextlib import closing
import hashlib
import io
import json
import sqlite3
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent / "company-library"
CATEGORIES = ("服装", "食品", "数码", "美妆")


def connect():
    ROOT.mkdir(exist_ok=True)
    db = sqlite3.connect(ROOT / "catalog.db")
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS products(
          id INTEGER PRIMARY KEY, info TEXT NOT NULL, archived INTEGER DEFAULT 0,
          revision INTEGER DEFAULT 1);
        CREATE TABLE IF NOT EXISTS photos(
          id INTEGER PRIMARY KEY, product INTEGER NOT NULL, digest TEXT, mime TEXT,
          name TEXT, kind TEXT DEFAULT '未分类', tags TEXT DEFAULT '', sku TEXT DEFAULT '',
          UNIQUE(product,digest));
    """)
    return db


def listing():
    with closing(connect()) as db, db:
        items = [dict(json.loads(r["info"]), id=r["id"], archived=r["archived"],
                      revision=r["revision"]) for r in db.execute("SELECT * FROM products ORDER BY id DESC")]
        photos = [dict(r) for r in db.execute("SELECT id,product,name,kind,tags,sku FROM photos ORDER BY id DESC")]
        return dict(items=items, photos=photos)


def save(body):
    with closing(connect()) as db, db:
        action = body.get("action")
        key = int(body.get("id") or 0)
        if action == "tag":
            values = [str(body.get(k) or "").strip() for k in ("kind","tags","sku")]
            db.execute("UPDATE photos SET kind=?,tags=?,sku=? WHERE id=?", (*values,key))
            return {}
        if action == "archive":
            db.execute("UPDATE products SET archived=?, revision=revision+1 WHERE id=?",
                       (int(bool(body["archived"])),key))
            return {}
        info = body.get("info")
        if not isinstance(info,dict) or info.get("category") not in CATEGORIES or not str(info.get("name","")).strip():
            raise ValueError("请填写商品名称和品类")
        data = json.dumps(info, ensure_ascii=False)
        if key:
            if not db.execute("UPDATE products SET info=?,revision=revision+1 WHERE id=? AND revision=?",
                              (data,key,body.get("revision"))).rowcount:
                raise ValueError("商品已更新，请刷新后再编辑")
        else:
            key = db.execute("INSERT INTO products(info) VALUES (?)",(data,)).lastrowid
        return {"id":key}


def upload(product, name, raw):
    with closing(connect()) as db, db:
        if not db.execute("SELECT 1 FROM products WHERE id=? AND archived=0",(product,)).fetchone():
            raise ValueError("商品不存在或已归档")
        digest = hashlib.sha256(raw).hexdigest()
        try:
            with Image.open(io.BytesIO(raw), formats=["JPEG","PNG","WEBP"]) as im:
                if im.width * im.height > 48000000:
                    raise ValueError()
                mime = Image.MIME[im.format]
                im.thumbnail((480,480))
                thumb = ImageOps.exif_transpose(im).convert("RGB")
        except (OSError,ValueError,Image.DecompressionBombError) as exc:
            raise ValueError("需要有效的 JPG、PNG 或 WebP，最多 4800 万像素") from exc
        (ROOT / digest).write_bytes(raw)
        thumb.save(ROOT / (digest+".jpg"), quality=86)
        result = db.execute("INSERT OR IGNORE INTO photos(product,digest,mime,name) VALUES(?,?,?,?)",
                            (product,digest,mime,name))
        return {"duplicate":not result.rowcount}


def image(key, small):
    with closing(connect()) as db, db:
        row = db.execute("SELECT digest,mime FROM photos WHERE id=?",(key,)).fetchone()
        if not row:
            raise FileNotFoundError()
        path = ROOT / (row["digest"] + (".jpg" if small else ""))
        return path.read_bytes(), "image/jpeg" if small else row["mime"]

