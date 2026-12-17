import hashlib
import os
import re
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager, closing
from datetime import date
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

ROOT = Path(__file__).resolve().parents[1]
DATABASE = Path(os.getenv("HABITS_DATABASE", str(ROOT / "server" / "habits.sqlite3")))
SESSION_SECONDS = 30 * 24 * 60 * 60

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    salt BLOB NOT NULL,
    password_hash BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS habits (
    account_id TEXT NOT NULL REFERENCES accounts(id),
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL,
    PRIMARY KEY (account_id, id)
);
CREATE INDEX IF NOT EXISTS habits_revision ON habits(account_id, revision);
CREATE TABLE IF NOT EXISTS completions (
    account_id TEXT NOT NULL,
    habit_id TEXT NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY (account_id, habit_id, day),
    FOREIGN KEY (account_id, habit_id) REFERENCES habits(account_id, id)
);
CREATE TABLE IF NOT EXISTS operations (
    account_id TEXT NOT NULL REFERENCES accounts(id),
    id TEXT NOT NULL,
    PRIMARY KEY (account_id, id)
);
CREATE TABLE IF NOT EXISTS revision (
    id INTEGER PRIMARY KEY,
    value INTEGER NOT NULL
);
INSERT OR IGNORE INTO revision VALUES (1, 0);
"""


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DATABASE, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    with closing(connect()) as db:
        db.executescript(SCHEMA)
    yield


app = FastAPI(title="API трекера звичок", version="0.3.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:8081", "http://127.0.0.1:8081"],
    allow_methods=["POST", "GET"],
    allow_headers=["Authorization", "Content-Type"],
)
Identifier = Annotated[str, StringConstraints(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class Credentials(BaseModel):
    email: Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=254,
                                            pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")]
    password: str = Field(min_length=8, max_length=128)


class Registration(Credentials):
    @field_validator("password")
    @classmethod
    def nonblank_password(cls, password: str) -> str:
        if not password.strip():
            raise ValueError("Password must contain a non-whitespace character")
        return password


class Operation(BaseModel):
    id: Identifier
    habitId: Identifier
    kind: Literal["create", "rename", "mark", "delete"]
    name: Name | None = None
    day: date | None = None
    completed: bool | None = None

    @field_validator("day", mode="before")
    @classmethod
    def date_format(cls, value):
        if value is not None and (not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value)):
            raise ValueError("Use YYYY-MM-DD")
        return value

    @model_validator(mode="after")
    def required_fields(self):
        if self.kind in ("create", "rename") and self.name is None:
            raise ValueError("A habit name is required")
        if self.kind == "mark" and (self.day is None or self.completed is None):
            raise ValueError("A calendar day and completion state are required")
        return self


class SyncRequest(BaseModel):
    cursor: int = Field(ge=0, le=2**53 - 1)
    operations: list[Operation] = Field(max_length=100)


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)


def issue_session(db: sqlite3.Connection, account_id: str, email: str):
    token = secrets.token_urlsafe(32)
    db.execute("INSERT INTO sessions VALUES (?, ?, ?)",
               (digest(token), account_id, int(time.time()) + SESSION_SECONDS))
    return {"accountId": account_id, "email": email, "token": token}


def authenticated(authorization: Annotated[str | None, Header()] = None) -> str:
    if authorization and authorization.startswith("Bearer "):
        with closing(connect()) as db:
            row = db.execute(
                "SELECT account_id FROM sessions WHERE token_hash = ? AND expires_at > ?",
                (digest(authorization[7:]), int(time.time())),
            ).fetchone()
        if row:
            return row["account_id"]
    raise HTTPException(401, "Потрібно знову увійти в акаунт.")


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/register", status_code=201)
def register(credentials: Registration):
    account_id = secrets.token_hex(16)
    salt = secrets.token_bytes(16)
    hashed = password_hash(credentials.password, salt)
    with closing(connect()) as db, db:
        result = db.execute("INSERT OR IGNORE INTO accounts VALUES (?, ?, ?, ?)",
                            (account_id, credentials.email, salt, hashed))
        if not result.rowcount:
            raise HTTPException(409, "Акаунт із цією поштою вже існує.")
        return issue_session(db, account_id, credentials.email)


@app.post("/api/auth/login")
def login(credentials: Credentials):
    with closing(connect()) as db, db:
        row = db.execute("SELECT * FROM accounts WHERE email = ?", (credentials.email,)).fetchone()
        salt = row["salt"] if row else bytes(16)
        hashed = password_hash(credentials.password, salt)
        if not row or not secrets.compare_digest(hashed, row["password_hash"]):
            raise HTTPException(401, "Неправильна пошта або пароль.")
        return issue_session(db, row["id"], row["email"])


@app.post("/api/auth/logout")
def logout(authorization: Annotated[str | None, Header()] = None):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Потрібно знову увійти в акаунт.")
    with closing(connect()) as db, db:
        db.execute("DELETE FROM sessions WHERE token_hash = ?", (digest(authorization[7:]),))
    return {"status": "ok"}


def apply_operation(db: sqlite3.Connection, account_id: str, operation: Operation, revision: int):
    key = (account_id, operation.habitId)
    if operation.kind == "create":
        db.execute("INSERT OR IGNORE INTO habits VALUES (?, ?, ?, 0, ?)", (*key, operation.name, revision))
        return
    if operation.kind == "delete":
        db.execute(
            """INSERT INTO habits VALUES (?, ?, '', 1, ?)
               ON CONFLICT(account_id, id) DO UPDATE SET deleted = 1, revision = excluded.revision""",
            (*key, revision),
        )
        db.execute("DELETE FROM completions WHERE account_id = ? AND habit_id = ?", key)
        return

    habit = db.execute("SELECT deleted FROM habits WHERE account_id = ? AND id = ?", key).fetchone()
    if not habit or habit["deleted"]:
        return
    if operation.kind == "rename":
        db.execute("UPDATE habits SET name = ?, revision = ? WHERE account_id = ? AND id = ?",
                   (operation.name, revision, *key))
        return
    day_key = (*key, operation.day.isoformat())
    if operation.completed:
        db.execute("INSERT OR IGNORE INTO completions VALUES (?, ?, ?)", day_key)
    else:
        db.execute("DELETE FROM completions WHERE account_id = ? AND habit_id = ? AND day = ?", day_key)
    db.execute("UPDATE habits SET revision = ? WHERE account_id = ? AND id = ?", (revision, *key))


@app.post("/api/sync")
def sync(request: SyncRequest, account_id: Annotated[str, Depends(authenticated)]):
    with closing(connect()) as db, db:
        # Serialize writers before reading the revision and keep push and pull in the same transaction.
        db.execute("BEGIN IMMEDIATE" if request.operations else "BEGIN")
        revision = db.execute("SELECT value FROM revision WHERE id = 1").fetchone()[0]
        for operation in request.operations:
            inserted = db.execute("INSERT OR IGNORE INTO operations VALUES (?, ?)", (account_id, operation.id))
            if inserted.rowcount:
                revision += 1
                apply_operation(db, account_id, operation, revision)
        if request.operations:
            db.execute("UPDATE revision SET value = ? WHERE id = 1", (revision,))

        since = request.cursor if request.cursor <= revision else 0
        touched = {operation.habitId for operation in request.operations}
        placeholders = ", ".join("?" for _ in touched)
        touched_filter = f" OR h.id IN ({placeholders})" if touched else ""
        rows = db.execute(
            """SELECT h.id, h.name, h.deleted, c.day
               FROM habits AS h LEFT JOIN completions AS c
                 ON c.account_id = h.account_id AND c.habit_id = h.id
               WHERE h.account_id = ? AND (h.revision > ?""" + touched_filter + ") ORDER BY h.revision, c.day",
            (account_id, since, *touched),
        )
        changes = {}
        for row in rows:
            change = changes.setdefault(row["id"], {
                "id": row["id"], "name": row["name"], "deleted": bool(row["deleted"]), "completedDates": [],
            })
            if row["day"] is not None:
                change["completedDates"].append(row["day"])
        return {"cursor": revision, "changes": list(changes.values()), "reset": since != request.cursor}


if (ROOT / "dist" / "index.html").is_file():
    app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="web")
