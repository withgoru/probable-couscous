"""005 T025: 200명 퀴즈 응답 측정 스크립트(`scripts/load_quiz.py`, plan 위험 1·2·3·6).

학생 N명이 실제 서버 프로세스에 입장해 열린 퀴즈에 답하고(바꾸기·같은 키 다시 보내기 섞음), 마감 순간에도 보낸다.
200명 결과는 notes/T025.md에 쓴다. 여기서는 작은 규모(16명)로 스크립트가 끝까지 돌고 숫자를 내는지,
일부러 잃은 답이 있으면 실패하는지만 본다(003 `load_attendance.py`·002 `test_load_class_script.py` 방식).
마감 경합은 어느 쪽에 떨어질지 정해져 있지 않으므로 "받아들임 + 거절 = 마감 몫"만 본다.
"""

import json
import subprocess
import sys
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parents[1]
SCRIPT = SERVER_DIR / "scripts" / "load_quiz.py"
SMALL = ("--students", "16", "--seconds", "2", "--close-group", "3")


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args], check=False, cwd=SERVER_DIR, capture_output=True, text=True, timeout=240
    )


def test_it_prints_latency_lost_count_and_tally_time():
    result = run(*SMALL)
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    out = result.stdout
    assert "학생 16명" in out
    assert "p50" in out and "p95" in out and "최대" in out and "ms" in out
    assert "유실 0건" in out and "중복 0건" in out
    assert "마감 뒤 집계된 답 0건" in out
    assert "교수 화면" in out and "live" in out


def test_json_output_has_the_numbers():
    result = run(*SMALL, "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["students"] == 16 and report["profile"] == "uniform"
    assert report["lost"] == 0 and report["duplicates"] == 0
    assert report["after_close_counted"] == 0
    assert report["problem_count"] == 0 and report["failures"] == {}
    answer = report["answer_ms"]
    assert answer["max"] >= answer["p95"] >= answer["p50"] > 0
    close = report["close_group"]
    assert close["size"] == 3 and close["accepted"] + close["refused"] == 3
    assert report["tally_matches"] is True  # 교수 화면의 마지막 숫자와 마감 뒤 집계가 학생마다 마지막 답의 합과 같다
    assert report["tally_messages"] >= 1 and report["tally_after_last_answer_ms"] is not None
    assert report["count_after_last_answer_ms"] is not None
    live = report["live_ms"]
    assert live["max"] >= live["p95"] >= live["p50"] > 0 and live["count"] == 16
    assert report["live_bytes"] > 0 and report["live_mine_wrong"] == 0


def test_burst_profile_sends_everyone_at_once():
    result = run("--students", "16", "--profile", "burst", "--close-group", "3", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["profile"] == "burst" and report["lost"] == 0 and report["duplicates"] == 0


def test_a_lost_answer_makes_the_script_fail():
    # 답을 보내지 않은 학생이 있으면 유실이 0이 아니고 종료 코드가 0이 아니다(측정이 조용히 통과하지 않게)
    result = run(*SMALL, "--json", "--self-check-fail")
    assert result.returncode != 0
    assert json.loads(result.stdout)["lost"] > 0


# --- 판정 로직(변형 검사로 드러난 빈틈): 정상 서버에서는 나쁜 경로가 생기지 않으므로 합성 값으로 직접 본다 ---------------

import importlib.util
import sqlite3

T0 = "2026-01-01T00:00:01"
CLEAN = {"lost": 0, "duplicates": 0, "after_close_counted": 0, "stray": 0}


def load_module():
    spec = importlib.util.spec_from_file_location("load_quiz", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_db(tmp_path, rows, closed_at="2026-01-01T00:00:10"):
    path = tmp_path / "t.db"
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE quiz_answers (id INTEGER PRIMARY KEY, quiz_id INT, membership_id INT, client_key TEXT, created_at TEXT)")
    conn.execute("CREATE TABLE quizzes (id INTEGER PRIMARY KEY, closed_at TEXT)")
    conn.execute("INSERT INTO quizzes VALUES (1, ?)", (closed_at,))
    for i, (membership, key, at) in enumerate(rows, 1):
        conn.execute("INSERT INTO quiz_answers VALUES (?, 1, ?, ?, ?)", (i, membership, key, at))
    conn.commit()
    conn.close()
    return path


def result_of(accepted, refused=()):
    return {"accepted": accepted, "refused": list(refused), "roles": ["normal"] * len(accepted)}


def test_a_row_of_a_refused_key_counts_as_after_close(tmp_path):
    got = load_module().check_db(make_db(tmp_path, [(1, "a", T0), (2, "r", T0)]), 1, result_of([[("a", 1)], [("x", 1)]], ["r"]))
    assert got["after_close_counted"] == 1


def test_a_row_created_after_close_counts_as_after_close(tmp_path):
    got = load_module().check_db(make_db(tmp_path, [(1, "a", "2026-01-01T00:00:20")]), 1, result_of([[("a", 1)]]))
    assert got["after_close_counted"] == 1


def test_a_wrong_last_answer_in_the_db_is_lost(tmp_path):
    got = load_module().check_db(make_db(tmp_path, [(1, "a", T0)]), 1, result_of([[("a", 1), ("b", 2)]]))
    assert got["lost"] == 1


def test_repeated_rows_of_one_key_are_duplicates(tmp_path):
    got = load_module().check_db(make_db(tmp_path, [(1, "a", T0), (1, "a", T0)]), 1, result_of([[("a", 1)]]))
    assert got["duplicates"] >= 1


def test_a_row_nobody_was_told_was_accepted_is_stray(tmp_path):
    got = load_module().check_db(make_db(tmp_path, [(1, "a", T0), (1, "zzz", T0)]), 1, result_of([[("a", 1)]]))
    assert got["stray"] == 1


def test_tally_needs_the_per_choice_counts_not_just_the_total():
    tally_ok = load_module().tally_ok
    assert tally_ok([(1.0, {1: 1, 2: 1})], [(1.0, 2)], {1: 1, 2: 1}, 1.0) is True
    assert tally_ok([(1.0, {1: 2, 2: 0})], [(1.0, 2)], {1: 1, 2: 1}, 1.0) is False  # 합계는 같아도 칸이 다르다
    assert tally_ok([(1.0, {1: 1, 2: 1})], [(1.0, 1)], {1: 1, 2: 1}, 1.0) is False  # quiz.count가 다르다
    assert tally_ok([], [], {1: 0}, None) is False


def test_each_failure_alone_makes_the_exit_code_fail():
    is_bad = load_module().is_bad
    assert is_bad(CLEAN, [], {}, True, 0, False) is False
    assert is_bad(CLEAN, [], {}, False, 0, False) is True  # 숫자가 다름
    assert is_bad(CLEAN, [], {}, True, 0, True) is True  # 너무 느림
    assert is_bad(CLEAN, [], {}, True, 1, False) is True  # live의 mine이 다름
    assert is_bad(CLEAN, ["x"], {}, True, 0, False) is True
    assert is_bad(CLEAN, [], {"HTTP 500": 1}, True, 0, False) is True
    for key in CLEAN:
        assert is_bad({**CLEAN, key: 1}, [], {}, True, 0, False) is True, key
