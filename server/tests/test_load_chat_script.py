"""004 T028: 200명 채팅 측정 스크립트(`scripts/load_chat.py`, plan 위험 2).

학생 N명이 실제 서버 프로세스에 입장해 수업 WebSocket에 붙고, 정해진 시간 동안 글을 쓴다.
공개 시각부터 받은 때까지의 지연, 유실, 중복, 교수 화면의 `chat.created` 지연, 끝난 뒤 모두가 한꺼번에
다시 받는(`live`) 시간과 크기를 잰다. 200명 결과는 notes/T028.md와 000 표에 쓴다.
여기서는 작은 규모로 스크립트가 끝까지 돌고 숫자를 내는지, 유실이 있으면 실패하는지만 본다(003 `test_load_script.py` 방식).

T034: 다시 받는 목록은 "보이는 글의 최근 30개"다(AC34). 다시 받은 목록이 그 30개와 번호까지 같고 `has_more`가 맞는지,
다시 연결한 학생이 이전 글 더 보기를 끝까지 따라가면 놓친 글이 0인지, 더 보기 시간과 교수 화면 `live`(모든 글) 시간을
출력하는지 본다.
"""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

SERVER_DIR = Path(__file__).resolve().parents[1]
SCRIPT = SERVER_DIR / "scripts" / "load_chat.py"


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args], check=False, cwd=SERVER_DIR, capture_output=True, text=True, timeout=240
    )


def test_class_shape_prints_delivery_loss_and_refetch():
    # (가) 실제 수업 형태: 학생마다 정해진 수만큼 흩어서 쓴다
    result = run("--students", "6", "--seconds", "8", "--scenario", "class", "--per-student", "2")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    out = result.stdout
    assert "학생 6명" in out
    assert "공개 뒤 전달" in out and "p95" in out and "ms" in out
    assert "유실 0건" in out and "중복 0건" in out
    assert "교수 화면" in out
    assert "다시 받기" in out
    assert "이전 글 더 보기" in out  # 더 보기 시간(T034)
    assert "교수 화면 live" in out  # 견줄 값: 교수 화면 하나의 모든 글(T034)


def test_json_output_has_the_numbers():
    result = run("--students", "6", "--seconds", "8", "--scenario", "class", "--per-student", "2", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["students"] == 6 and report["scenario"] == "class"
    assert report["posted"] == 12  # 학생 6명 × 2개, 모두 저장했다
    assert report["db_messages"] == 12
    assert report["expected_deliveries"] == 12 * 6  # 글마다 학생 모두(쓴 학생 포함)가 받는다
    assert report["delivered"] == 12 * 6
    assert report["lost"] == 0 and report["late"] == 0 and report["duplicates"] == 0
    assert report["refetch_mismatch"] == 0  # 다시 받은 목록이 저장된 글과 번호까지 같다
    delivery = report["delivery_after_visible_ms"]
    assert delivery["max"] >= delivery["p95"] >= delivery["p50"]
    created = report["professor_created_ms"]
    assert created["count"] == 12 and created["max"] >= created["p95"] > 0
    refetch = report["refetch_ms"]
    assert refetch["count"] == 6 and refetch["max"] >= refetch["p95"] > 0
    assert report["refetch_messages"] == 12  # 30개 이하라 다시 받은 목록에 공개된 글이 모두 있다
    assert report["refetch_has_more"] == 0  # 더 볼 글이 있다고 한 응답 수
    assert report["refetch_bytes"]["max"] > 0
    # 견줄 값: 글이 없을 때 모두가 한꺼번에, 다 쓴 뒤 한 명만 차례로 5번
    assert report["refetch_empty_ms"]["count"] == 6
    assert report["refetch_alone_ms"]["count"] == 5 and report["refetch_alone_ms"]["max"] > 0
    # 견줄 값: 교수 화면 하나의 live(모든 글)를 차례로 5번
    assert report["professor_live_ms"]["count"] == 5 and report["professor_live_ms"]["max"] > 0
    assert report["professor_live_messages"] == 12
    assert report["within_limits"] is True


def test_reload_is_the_latest_30_and_following_older_misses_nothing():
    # T034: 글이 30개를 넘으면 다시 받은 목록은 최근 30개와 has_more다. 다시 연결한 학생은 최근 30개를 받은 뒤
    # 이전 글 더 보기를 끝까지 따라가 놓친 글이 없다. 더 보기 시간을 잰다
    # 16명이 30초: 다시 붙는 때(19.5초)에 공개된 글이 약 16×(14.5÷3) ≈ 77개라 30개를 넉넉히 넘는다(리뷰)
    result = run("--students", "16", "--seconds", "30", "--scenario", "limit", "--reconnect", "2", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["refetch_messages"] == 30
    assert report["refetch_has_more"] == report["refetch_ms"]["count"] == 16  # 모두 더 볼 글이 있다고 받았다
    assert report["refetch_mismatch"] == 0  # 최근 30개와 번호까지 같다
    assert report["reconnected"] == 2 and report["reconnect_missed"] == 0
    # 다시 연결한 학생은 저마다 더 보기를 눌렀다(다른 측정이 수를 채우지 않게 학생마다 센다, 리뷰)
    assert len(report["reconnect_older_pages"]) == 2 and min(report["reconnect_older_pages"]) >= 2
    reconnect_older = report["older_reconnect_ms"]
    assert reconnect_older["count"] == sum(report["reconnect_older_pages"]) and reconnect_older["p95"] > 0
    alone = report["older_alone_ms"]
    assert report["older_pages_alone"] == alone["count"] == -(-report["posted"] // 30) - 1  # 한 학생이 끝까지 따라간 쪽 수
    assert report["older_page_problems"] == []  # 쪽마다 경계 아래, 겹침 없음, 더 있으면 30개
    assert report["professor_live_messages"] == report["posted"]  # 교수 화면은 모든 글


def test_exactly_30_messages_have_nothing_more():
    # 경계: 보이는 글이 정확히 30개면 다시 받은 목록은 30개이고 더 볼 글이 없다(서버는 31번째가 있을 때만 has_more)
    result = run("--students", "6", "--seconds", "15", "--scenario", "class", "--per-student", "5", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["posted"] == 30
    assert report["refetch_messages"] == 30 and report["refetch_has_more"] == 0 and report["refetch_mismatch"] == 0
    assert report["older_pages_alone"] == 0


@pytest.fixture(scope="module")
def script():
    spec = importlib.util.spec_from_file_location("load_chat", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _clean(**over):
    """문제가 없는 결과(글 3개, 최근 30개 이하). 하나씩 바꿔 실패 판정을 본다."""
    base = {
        "lost": 0, "problems": [], "missing_created": 0, "refetch_mismatch": 0, "reconnect_missed": 0,
        "reconnect_problems": [], "reconnected": 1, "reconnect_students": 1, "refetch_empty_failures": 0,
        "older_alone_missed": 0, "professor_live_messages": 3, "older_page_problems": [],
    }
    return {**base, **over}


@pytest.mark.parametrize("over", [
    {"older_alone_missed": 1},  # 한 학생이 끝까지 따라갔는데 빠진 글
    {"professor_live_messages": 2},  # 교수 화면 live가 모든 글이 아니다
    {"refetch_mismatch": 1},  # 최근 30개나 has_more가 다르다
    {"older_page_problems": ["경계 5 쪽이 앞 쪽과 겹침"]},
    {"reconnect_missed": 1},
])
def test_each_problem_makes_the_run_fail(script, over):
    # 정상 서버에서는 늘 0인 값이라 실행으로는 갈래를 밟지 못한다. 판정 함수로 직접 본다(변이 검사 반영)
    def bad(result, counts=(3,)):
        return script.is_bad(result, posted=3, db_messages=3, duplicates=0, refetch_failures={},
                             refetch_counts=list(counts), within=True)
    assert bad(_clean()) is False
    assert bad(_clean(**over)) is True


def test_reload_list_length_must_be_the_latest_30(script):
    def bad(posted, counts):
        return script.is_bad(_clean(professor_live_messages=posted), posted=posted, db_messages=posted, duplicates=0,
                             refetch_failures={}, refetch_counts=counts, within=True)
    assert bad(40, [30]) is False
    assert bad(40, [40]) is True  # 최근 30개로 자르지 않았다
    assert bad(12, [12]) is False


def test_mismatch_counts_a_wrong_has_more(script):
    recent = list(range(1, 31))
    assert script.reload_mismatch([{"ids": recent, "has_more": False}], recent, has_more=False) == 0
    assert script.reload_mismatch([{"ids": recent, "has_more": True}], recent, has_more=False) == 1  # has_more만 틀림
    assert script.reload_mismatch([{"ids": recent, "has_more": None}], recent, has_more=False) == 1  # 값이 빠짐
    assert script.reload_mismatch([{"ids": recent[1:], "has_more": False}], recent, has_more=False) == 1
    assert script.reload_mismatch([{"ms": 1, "failure": "HTTP 500"}], recent, has_more=False) == 0  # 실패는 따로 센다


def test_older_pages_that_never_end_make_the_script_fail():
    # 서버가 같은 쪽을 계속 '더 있음'으로 주면(경계가 내려가지 않음) 무한히 돌지 않고 실패한다(리뷰)
    result = run("--students", "3", "--seconds", "5", "--scenario", "class", "--per-student", "1", "--json",
                 "--self-check-stuck-older")
    assert result.returncode != 0
    assert any("경계" in p for p in json.loads(result.stdout)["older_page_problems"])


def test_limit_shape_writes_every_three_seconds():
    # (나) 제한 끝까지: 학생마다 3초에 한 번씩. 제한에 걸려 거절된 글은 다시 보낸다
    result = run("--students", "4", "--seconds", "7", "--scenario", "limit", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["scenario"] == "limit"
    assert report["posted"] >= 4 * 2  # 7초 동안 3초 간격이면 학생마다 2~3개
    assert report["lost"] == 0 and report["duplicates"] == 0
    assert report["delivered"] == report["expected_deliveries"] == report["posted"] * 4


def test_students_who_drop_and_return_miss_nothing():
    # plan 위험 1(000 5번): 쓰는 도중 끊었다 다시 붙은 학생은 연결로 받은 글과 다시 받은 목록을 합쳐 빠진 글이 없다
    result = run("--students", "6", "--seconds", "8", "--scenario", "class", "--per-student", "2", "--reconnect", "2",
                 "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["reconnect_students"] == 2 and report["reconnected"] == 2
    assert report["reconnect_missed"] == 0
    # 다시 붙은 학생은 전달 계산에서 뺀다(끊긴 동안 연결로 받지 못하는 것이 정상이다)
    assert report["receivers"] == 4
    assert report["expected_deliveries"] == report["delivered"] == report["posted"] * 4


def test_a_lost_delivery_makes_the_script_fail():
    # 글을 받지 못한 학생이 있으면 종료 코드가 0이 아니다(측정이 조용히 통과하지 않게)
    result = run("--students", "3", "--seconds", "5", "--scenario", "class", "--per-student", "1", "--json",
                 "--self-check-fail")
    assert result.returncode != 0
    assert json.loads(result.stdout)["lost"] > 0


# --- 007 T009: 승인제(200명) 측정 -------------------------------------------------------------------


def test_approval_shape_approves_one_by_one_and_leaks_nothing():
    # 학생마다 5개(승인 대기 상한)를 보내고 교수 1명이 첫 글만 빼고 하나씩 승인한다
    # 첫 글은 승인하지 않아, 뒤의 승인 글이 쌓이면 본인 대기 글이 최근 30개 바깥으로 밀린다
    result = run("--students", "60", "--scenario", "approval", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["scenario"] == "approval" and report["per_student"] == 5
    assert report["posted"] == report["db_messages"] == report["db_holds"] == 300
    assert report["approved"] == report["db_approves"] == 240 and report["pending_left"] == 60
    assert report["expected_deliveries"] == report["delivered"] == 240 * 60  # 승인한 글마다 학생 모두가 한 번씩
    assert report["lost"] == 0 and report["late"] == 0 and report["duplicates"] == 0
    assert report["leaked"] == 0  # 승인하지 않은 글이 공개로 나가지 않았다
    assert report["refetch_mismatch"] == 0  # 승인한 순서(seq)의 최근 30개 + 본인 대기 글
    assert report["refetch_has_more"] == 60
    assert report["refetch_with_window_seq"] >= 1  # 최근 30개 바깥으로 밀린 본인 대기 글을 함께 받은 학생이 있다
    assert report["approve_request_ms"]["count"] == 240 and report["delivery_after_approve_ms"]["p95"] > 0
    assert report["within_limits"] is True


def test_approval_run_fails_when_a_student_misses_a_published_message():
    result = run("--students", "3", "--scenario", "approval", "--per-student", "2", "--json", "--self-check-fail")
    assert result.returncode != 0
    assert json.loads(result.stdout)["lost"] > 0


@pytest.mark.parametrize("over", [
    {"lost": 1}, {"duplicates": 1}, {"leaked": 1}, {"refetch_mismatch": 1}, {"problems": ["x"]},
])
def test_each_approval_problem_makes_the_run_fail(script, over):
    clean = {"lost": 0, "duplicates": 0, "leaked": 0, "refetch_mismatch": 0, "problems": [],
             "approved": {1: {}, 2: {}}, "pending_left": 1}

    def bad(result, holds=3, approves=2, within=True, failures=None):
        return script.is_bad_approval(result, posted=3, db_messages=3, db_holds=holds, db_approves=approves,
                                      within=within, refetch_failures=failures or {})
    assert bad(clean) is False
    assert bad({**clean, **over}) is True
    assert bad(clean, holds=2) is True  # DB의 hold 수가 저장된 글과 다르다
    assert bad(clean, approves=3) is True  # DB의 승인 수가 승인한 글과 다르다
    assert bad(clean, within=False) is True
    assert bad(clean, failures={"HTTP 500": 1}) is True


# --- 007 T022: 조교 승인제(조교 2명이 승인을 나눠 한다) ---------------------------------------------------------


def test_approval_with_assistants_splits_the_approvals_and_writes_announcements():
    result = run("--students", "40", "--scenario", "approval", "--assistants", "2", "--json")
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]
    report = json.loads(result.stdout)
    assert report["assistants"] == 2 and report["scenario"] == "approval"
    assert report["posted"] == report["db_messages"] == report["db_holds"] == 200
    assert report["approved"] == report["db_approves"] == report["db_assistant_approvals"] == 160  # 승인은 모두 조교가 했다
    assert report["assistant_posts"] == report["db_assistant_posts"] == 6  # 조교마다 안내 글 3개
    assert report["delivered"] == report["expected_deliveries"] == 160 * 40
    assert report["assistant_post_delivery_ms"]["count"] == 6 * 40  # 학생 모두가 안내 글마다 한 번씩
    assert report["lost"] == report["duplicates"] == report["leaked"] == 0
    assert report["assistant_lost"] == report["assistant_duplicates"] == 0
    assert report["operating_events_missed"] == 0  # 교수 화면과 조교 화면 모두 모든 승인 대기를 받았다
    assert report["refetch_mismatch"] == 0  # 조교 글이 낀 승인 순서(seq)의 최근 30개 + 본인 대기 글


@pytest.mark.parametrize("over", [{"assistant_lost": 1}, {"assistant_duplicates": 1}, {"operating_events_missed": 1}])
def test_each_assistant_problem_makes_the_run_fail(script, over):
    clean = {"lost": 0, "duplicates": 0, "leaked": 0, "refetch_mismatch": 0, "problems": [],
             "approved": {1: {}, 2: {}}, "pending_left": 1, "assistant_lost": 0, "assistant_duplicates": 0,
             "operating_events_missed": 0}

    def bad(result):
        return script.is_bad_approval(result, posted=3, db_messages=3, db_holds=3, db_approves=2, within=True,
                                      refetch_failures={})
    assert bad(clean) is False
    assert bad({**clean, **over}) is True


def test_expected_reload_is_top_thirty_by_seq_plus_own_waiting_outside(script):
    seqs = {mid: 100 + mid for mid in range(1, 41)}  # 승인한 글 40개
    owner = {900: 7, 901: 8}
    pending = {900: 5, 901: 6}  # 대기 글은 모두 오래된 seq
    ids, more, outside = script.approval_expected(seqs, owner, pending, 7)
    assert more and outside and 900 in ids and 901 not in ids and len(ids) == 31
    assert ids - {900} == set(range(11, 41))
    small, more, outside = script.approval_expected({1: 101}, owner, pending, 7)
    assert (small, more, outside) == ({1, 900}, False, False)
    inside = {mid: 100 + mid for mid in range(1, 41)} | {}
    ids, more, outside = script.approval_expected(inside, {900: 7}, {900: 120}, 7)  # 대기 글이 최근 30개 안
    assert more and not outside and 900 in ids and len(ids) == 30
