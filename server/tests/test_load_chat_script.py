"""004 T028: 200명 채팅 측정 스크립트(`scripts/load_chat.py`, plan 위험 2).

학생 N명이 실제 서버 프로세스에 입장해 수업 WebSocket에 붙고, 정해진 시간 동안 글을 쓴다.
공개 시각부터 받은 때까지의 지연, 유실, 중복, 교수 화면의 `chat.created` 지연, 끝난 뒤 모두가 한꺼번에
다시 받는(`live`) 시간과 크기를 잰다. 200명 결과는 notes/T028.md와 000 표에 쓴다.
여기서는 작은 규모로 스크립트가 끝까지 돌고 숫자를 내는지, 유실이 있으면 실패하는지만 본다(003 `test_load_script.py` 방식).
"""

import json
import subprocess
import sys
from pathlib import Path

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
    assert report["refetch_messages"] == 12  # 다시 받은 목록에 공개된 글이 모두 있다
    assert report["refetch_bytes"]["max"] > 0
    # 견줄 값: 글이 없을 때 모두가 한꺼번에, 다 쓴 뒤 한 명만 차례로 5번
    assert report["refetch_empty_ms"]["count"] == 6
    assert report["refetch_alone_ms"]["count"] == 5 and report["refetch_alone_ms"]["max"] > 0
    assert report["within_limits"] is True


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
