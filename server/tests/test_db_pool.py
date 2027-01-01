"""#518 SQLite 연결 풀. 요청마다 연결을 열면 스키마를 다시 읽어, 몰릴 때 느려진다(002 notes.md).

재사용하되 앞 요청의 트랜잭션이 새지 않고(C13), 서버가 멈추면 닫고, 덱 파일은 권한 확인(C8) 뒤 바로 돌려준다.
"""

import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from conftest import BASE
from fastapi.testclient import TestClient
from test_deck_serving import classroom_with_deck, enroll, entered_student

import app.db
import app.deck_files
from app import authz
from app.db import ConnectionPool, borrow, connect, transaction


@pytest.fixture
def pool(tmp_path):
    pool = ConnectionPool(tmp_path / "pool.db")
    with pool.connection() as conn:
        conn.execute("CREATE TABLE t(n INTEGER)")
    yield pool
    pool.close()


def count(conn) -> int:
    return conn.execute("SELECT COUNT(*) FROM t").fetchone()[0]


def is_closed(conn) -> bool:
    try:
        conn.execute("SELECT 1")
    except sqlite3.ProgrammingError:
        return True
    return False


def test_a_returned_connection_is_reused(pool):
    with pool.connection() as first:
        pass
    with pool.connection() as second:
        assert second is first
        assert second.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        assert second.execute("PRAGMA synchronous").fetchone()[0] == 2  # FULL(C13)


def test_two_borrowers_never_share_a_connection(pool):
    with pool.connection() as first, pool.connection() as second:
        assert first is not second
        assert pool.in_use == 2
    assert pool.in_use == 0


def test_an_unfinished_transaction_is_rolled_back_on_return(pool):
    with pool.connection() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("INSERT INTO t VALUES (1)")
    with pool.connection() as again:
        assert again is conn
        assert not again.in_transaction
        assert count(again) == 0
        with transaction(again):  # 쓰기 잠금도 풀려 있다
            again.execute("INSERT INTO t VALUES (2)")


def test_an_exception_still_returns_the_connection(pool):
    with pytest.raises(RuntimeError), pool.connection() as conn:
        conn.execute("BEGIN")
        raise RuntimeError("처리 중 실패")
    assert pool.in_use == 0
    with pool.connection() as again:
        assert again is conn and not again.in_transaction


def test_a_broken_connection_is_discarded_without_hiding_the_error(pool):
    with pytest.raises(RuntimeError, match="처리 중 실패"), pool.connection() as conn:
        conn.close()  # 닫힌 연결은 in_transaction을 읽는 것부터 실패한다
        raise RuntimeError("처리 중 실패")
    assert pool.in_use == 0
    with pool.connection() as fresh:
        assert fresh is not conn and count(fresh) == 0


def test_a_reused_connection_sees_what_others_wrote(pool):
    with pool.connection() as conn:
        assert count(conn) == 0
    other = connect(pool.path)
    other.execute("INSERT INTO t VALUES (1)")
    other.close()
    with pool.connection() as conn:
        assert count(conn) == 1


def test_idle_connections_are_capped(tmp_path):
    pool = ConnectionPool(tmp_path / "cap.db", max_idle=1)
    with pool.connection() as first, pool.connection() as second:
        pass
    assert [is_closed(first), is_closed(second)].count(True) == 1
    pool.close()


def test_close_closes_idle_and_borrowed_connections(pool):
    with pool.connection() as idle:
        pass
    with pool.connection() as held:
        assert held is idle
        with pool.connection() as other:
            pass
        pool.close()
        assert is_closed(other)
        assert not is_closed(held)  # 쓰는 중인 연결은 돌려받을 때 닫는다
    assert is_closed(held)
    with pool.connection() as fresh:  # 다시 시작한 서버는 새로 연다
        assert fresh is not held and count(fresh) == 0


def test_concurrent_borrowers_each_write_once(pool):
    holding: set[int] = set()
    guard = threading.Lock()

    def work(_):
        with pool.connection() as conn:
            with guard:
                assert id(conn) not in holding
                holding.add(id(conn))
            with transaction(conn):
                conn.execute("INSERT INTO t VALUES (1)")
            with guard:
                holding.discard(id(conn))

    with ThreadPoolExecutor(max_workers=16) as workers:
        list(workers.map(work, range(200)))
    with pool.connection() as conn:
        assert count(conn) == 200
    assert pool.in_use == 0


def test_another_database_path_is_not_served_from_the_pool(tmp_path, pool):
    state = SimpleNamespace(settings=SimpleNamespace(database_path=tmp_path / "other.db"), db_pool=pool)
    request = SimpleNamespace(app=SimpleNamespace(state=state))
    with borrow(request) as conn:
        assert conn.execute("PRAGMA database_list").fetchone()["file"].endswith("other.db")
    assert is_closed(conn)


# --- 앱 ----------------------------------------------------------------------------------------


@pytest.fixture
def opened(monkeypatch):
    """`app.db.connect`가 연 연결을 모은다."""
    found: list[sqlite3.Connection] = []

    def recording(*args, **kwargs):
        found.append(connect(*args, **kwargs))
        return found[-1]

    monkeypatch.setattr(app.db, "connect", recording)
    return found


def test_requests_reuse_a_connection_and_shutdown_closes_it(world, opened):
    prof = world.client("kim")
    with TestClient(world.app, base_url=BASE):
        opened.clear()
        for _ in range(5):
            assert prof.get("/api/classrooms").status_code == 200
        assert len(opened) <= 1
        with borrow(SimpleNamespace(app=world.app)) as conn:
            pass
    assert is_closed(conn)
    assert all(is_closed(c) for c in opened)


def test_the_deck_file_is_sent_after_the_connection_is_returned(world, monkeypatch):
    prof, cid, sid, deck_id, token = classroom_with_deck(world)
    enroll(prof, cid, "kim@x.kr")
    student = entered_student(world, token, "kim@x.kr")
    prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start", headers={"Origin": BASE})
    in_use: list[int] = []
    respond = app.deck_files.FileResponse

    def recording(*args, **kwargs):
        in_use.append(world.app.state.db_pool.in_use)
        return respond(*args, **kwargs)

    monkeypatch.setattr(app.deck_files, "FileResponse", recording)
    assert prof.get(f"/decks/{deck_id}/index.html").status_code == 200
    assert student.get(f"/decks/{deck_id}/index.html").status_code == 200
    assert in_use == [0, 0]
    assert world.client().get(f"/decks/{deck_id}/index.html").status_code == 401
    assert world.client("lee").get(f"/decks/{deck_id}/index.html").status_code == 403
    assert prof.get("/decks/9999/index.html").status_code == 404
    assert world.app.state.db_pool.in_use == 0


@pytest.mark.constitution
def test_c8_the_deck_route_is_still_guarded(world):
    assert authz.routes_without_authz(world.app) == []
    from test_authz_assistant_http import route_actions

    assert route_actions(world.app)[("GET", "/decks/{deck_id}/{path:path}")] is authz.Action.CLASS_VIEW
