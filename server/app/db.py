"""데이터 접근은 이 모듈 한 곳에 모은다(C15). 연결, 쓰기 트랜잭션, 마이그레이션 실행기를 둔다.

저장소가 진실이다(C13): 쓰기는 `synchronous=FULL`로 디스크에 반영된 뒤에야 성공으로 본다.
"""

from __future__ import annotations

import hashlib
import re
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path

from starlette.requests import HTTPConnection

from app.clock import Clock

MIGRATIONS_DIR = Path(__file__).parent / "migrations"
_MIGRATION_NAME = re.compile(r"^(\d{4})_[a-z0-9_]+\.sql$")
# 첫 줄에 이 표시가 있는 마이그레이션은 외래 키를 잠시 끄고 돌린다. 다른 표가 가리키는 표를 다시 만들 때 쓴다
# (CHECK에 걸린 열은 DROP COLUMN이 안 된다). 끝나기 전에 외래 키를 모두 검사하고, 어긋나면 되돌린다.
FOREIGN_KEYS_OFF = "-- migrate: foreign_keys=off"


class MigrationError(RuntimeError):
    """마이그레이션을 적용할 수 없을 때. 어느 파일이 왜 문제인지 메시지에 담는다."""


def connect(path: str | Path, busy_timeout_ms: int = 5000) -> sqlite3.Connection:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # 같은 요청의 의존성과 처리 함수가 서로 다른 스레드에서 실행될 수 있어 check_same_thread를 푼다.
    # 연결은 요청 하나가 차례로만 쓰고 동시에 쓰지 않는다.
    conn = sqlite3.connect(
        path, isolation_level=None, timeout=busy_timeout_ms / 1000, check_same_thread=False
    )
    conn.row_factory = sqlite3.Row
    conn.execute(f"PRAGMA busy_timeout = {int(busy_timeout_ms)}")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = FULL")
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """쓰기 트랜잭션. 시작할 때 쓰기 잠금을 잡아 다른 쓰기와 직렬로 처리한다."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")



@contextmanager
def read_snapshot(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """읽기 트랜잭션. 안의 SELECT들이 한 시점(WAL 스냅숏)을 본다. 쓰기 잠금은 잡지 않는다."""
    conn.execute("BEGIN DEFERRED")
    try:
        yield conn
    finally:
        conn.execute("COMMIT")


def _statements(sql: str) -> Iterator[str]:
    """SQL을 문장 단위로 나눈다. 트리거처럼 안에 `;`가 있는 문장도 하나로 본다."""
    start = 0
    for i, ch in enumerate(sql):
        if ch == ";" and sqlite3.complete_statement(sql[start : i + 1]):
            yield sql[start : i + 1].strip()
            start = i + 1
    tail = sql[start:].strip()
    if tail:
        yield tail


def _checksum(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _list_migrations(directory: Path) -> dict[str, Path]:
    found: dict[str, Path] = {}
    numbers: dict[str, str] = {}
    if not directory.is_dir():
        return found
    for path in sorted(directory.glob("*.sql")):
        match = _MIGRATION_NAME.match(path.name)
        if not match:
            raise MigrationError(
                f"{path.name}: 파일 이름은 0001_이름.sql 형식(숫자 4자리, 영문 소문자·숫자·밑줄)이어야 합니다."
            )
        number = match.group(1)
        if number in numbers:
            raise MigrationError(
                f"번호 {number}가 겹칩니다: {numbers[number]}, {path.name}. 번호를 하나씩 올려 주세요."
            )
        numbers[number] = path.name
        found[path.stem] = path
    return found


def migrate(conn: sqlite3.Connection, directory: str | Path, clock: Clock) -> list[str]:
    """아직 적용하지 않은 마이그레이션을 번호 순서로 적용하고 적용한 이름 목록을 돌려준다."""
    directory = Path(directory)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations("
        "version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)"
    )
    files = _list_migrations(directory)
    applied = {r["version"]: r["checksum"] for r in conn.execute("SELECT * FROM schema_migrations")}

    for version, checksum in applied.items():
        if version not in files:
            raise MigrationError(
                f"{version}: 이미 적용된 마이그레이션 파일이 없습니다. "
                "코드보다 새로운 DB이거나 파일이 지워졌습니다."
            )
        if _checksum(files[version]) != checksum:
            raise MigrationError(
                f"{version}: 적용된 뒤 파일 내용이 바뀌었습니다. "
                "적용된 마이그레이션은 고치지 말고 새 번호의 파일을 추가해 주세요."
            )

    done: list[str] = []
    for version in sorted(v for v in files if v not in applied):
        path = files[version]
        sql = path.read_text(encoding="utf-8")
        keys_off = sql.startswith(FOREIGN_KEYS_OFF)
        if keys_off:
            conn.execute("PRAGMA foreign_keys = OFF")  # 트랜잭션 밖에서만 바꿀 수 있다(안에서는 조용히 무시된다)
            if conn.execute("PRAGMA foreign_keys").fetchone()[0] != 0:
                raise MigrationError(f"{version}: 외래 키를 끄지 못했습니다. 열린 트랜잭션이 없을 때 다시 실행해 주세요.")
        try:
            with transaction(conn):
                for statement in _statements(sql):
                    conn.execute(statement)
                if keys_off and (broken := conn.execute("PRAGMA foreign_key_check").fetchall()):
                    tables = ", ".join(sorted({row[0] for row in broken}))
                    raise MigrationError(
                        f"{version}: 적용하지 못했습니다. 외래 키가 어긋납니다({tables}). "
                        "다시 만든 표에 옮기지 않은 행이 있는지 확인해 주세요."
                    )
                conn.execute(
                    "INSERT INTO schema_migrations(version, checksum, applied_at) VALUES (?, ?, ?)",
                    (version, _checksum(path), clock.now().isoformat()),
                )
        except sqlite3.Error as err:
            raise MigrationError(f"{version}: 적용하지 못했습니다. {err}") from err
        finally:
            if keys_off:
                conn.execute("PRAGMA foreign_keys = ON")
        done.append(version)
    return done


class ConnectionPool:
    """DB 파일 하나의 연결을 다시 쓴다. 새 연결은 첫 질의에 스키마를 모두 읽어, 요청이 몰리면 느려진다(#518).

    한 연결은 한 번에 한 곳만 빌린다. 쉬는 연결은 `max_idle`개(스레드풀 크기)까지만 두고, 넘치면 닫는다.
    빌리는 수는 막지 않는다(WebSocket은 연결이 끊길 때까지 하나를 쓴다).
    """

    def __init__(self, path: str | Path, max_idle: int = 40) -> None:
        self.path = Path(path)
        self.in_use = 0
        self._max_idle = max_idle
        self._idle: list[sqlite3.Connection] = []
        self._generation = 0  # `close()`마다 늘어난다. 그 전에 빌려 간 연결은 돌려받을 때 닫는다
        self._lock = threading.Lock()

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._idle.pop() if self._idle else None
            generation = self._generation
        if conn is None:
            conn = connect(self.path)
        with self._lock:
            self.in_use += 1
        try:
            yield conn
        finally:
            self._give_back(conn, generation)

    def _give_back(self, conn: sqlite3.Connection, generation: int) -> None:
        keep = False
        try:
            if conn.in_transaction:  # 끝내지 않은 트랜잭션이 다음 요청에 넘어가지 않게 한다(C13)
                conn.rollback()
            keep = True
        except sqlite3.Error:
            keep = False  # 닫혔거나 망가진 연결은 버린다. 여기서 던지면 처리 중이던 원래 예외가 가려진다
        finally:
            with self._lock:
                self.in_use -= 1
                keep = keep and generation == self._generation and len(self._idle) < self._max_idle
                if keep:
                    self._idle.append(conn)
            if not keep:
                with suppress(sqlite3.Error):
                    conn.close()

    def close(self) -> None:
        """쉬는 연결을 모두 닫는다(서버 종료). 그 뒤에 빌리면 새로 연다."""
        with self._lock:
            idle, self._idle = self._idle, []
            self._generation += 1
        for conn in idle:
            conn.close()


@contextmanager
def borrow(request: HTTPConnection) -> Iterator[sqlite3.Connection]:
    """앱의 풀에서 연결을 빌려 블록이 끝나면 돌려준다. 풀이 없거나 다른 DB 파일이면 열고 닫는다."""
    state = request.app.state
    path = state.settings.database_path
    pool: ConnectionPool | None = getattr(state, "db_pool", None)
    if pool is not None and pool.path == Path(path):
        with pool.connection() as conn:
            yield conn
        return
    conn = connect(path)
    try:
        yield conn
    finally:
        conn.close()


def get_db(request: HTTPConnection) -> Iterator[sqlite3.Connection]:
    """요청(WebSocket 연결 포함)마다 연결을 하나 빌려주고 끝나면 돌려받는다. 같은 요청 안에서는 같은 연결을 쓴다."""
    with borrow(request) as conn:
        yield conn
