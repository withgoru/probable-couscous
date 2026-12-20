"""200명 출석 측정(003 plan 위험 2, 000 4번, T028).

실제 서버 프로세스(E2E 전용 서버 `client/e2e/server.py`: uvicorn, SQLite `synchronous=FULL`, 가짜 GitHub 로그인,
메모리 메일함)를 띄우고 수업을 시작한다(출석이 저절로 열린다). 학생 N명이 각자 다른 기기(쿠키)로 입장한 뒤,
30초 안에 교실 화면의 코드를 보낸다. 보내는 시각은 두 가지다(`--profile`):

- `uniform`: 30초에 고르게(작업 그대로). 한 번에 한 명꼴이라 쓰기 잠금 다툼이 거의 없다(좋은 경우).
- `rush`: 실제 수업처럼 코드가 뜨자마자 몰린다. 80%가 처음 5초 안에 무작위로, 나머지는 30초 안에 무작위로.

학생마다 하는 일:

- 보통: 맞는 코드를 한 번 보낸다.
- 틀림 먼저: 틀린 코드를 한 번 보낸 뒤(422) 맞는 코드를 보낸다.
- 재전송: 같은 누름(`client_key`)을 거의 동시에 두 번 보낸다(네트워크가 다시 보낸 것처럼). 두 답이 같아야 한다.
- 다른 기기: 출석한 뒤 다른 누름으로 한 번 더 보낸다(`already: true`, AC16).

교수 수업 화면처럼 수업 WebSocket에 붙어 출석 수 알림(`attendance.tally`)도 받는다.

출력:
- 응답 시간 p50·p95·최대(ms): 출석 요청 전체와, 학생마다 처음 맞는 코드를 보낸 요청
- 유실: 출석했다는 답을 못 받은 학생 + DB에 코드 출석이 없는 학생(C13)
- 중복: 한 학생의 코드 출석 기록이 둘 이상(C13)
- 어긋난 답: 기대와 다른 상태 코드나 본문(틀림이 422가 아님, 재전송 두 답이 다름 등)
- 교수 화면의 마지막 출석 수와, 마지막으로 출석을 만든 요청을 보낸 때부터 교수 화면의 수가 학생 수가 될 때까지 걸린 시간
- 중복은 DB의 유일 인덱스(`attendance_marks_one_code`)가 막으므로 0일 수밖에 없다. 막다가 난 오류는 500으로 어긋난 답에 잡힌다

이 스크립트는 프로토콜 수준이다. 학생이 숫자를 읽고 치는 시간과 화면 그리기는 들어가지 않는다.

실행: server/ 에서 `python scripts/load_attendance.py --students 200 [--seconds 30] [--profile uniform|rush] [--json]`
유실·중복·어긋난 답이 있거나, 교수 화면의 수가 맞지 않거나, 처음 맞는 코드의 p95가 1초를 넘으면 종료 코드 1이다.
"""

import argparse
import asyncio
import json
import random
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

import httpx2
from websockets.asyncio.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_class import (  # 같은 폴더의 002 측정 스크립트
    cookie_header,
    enter,
    professor,
    until,
    ws_url,
)
from load_codes import free_port, percentile, start_server  # 같은 폴더의 001 측정 스크립트

# 학생 몫(나머지는 보통). 합이 1보다 작아야 한다
SHARE = {"wrong_first": 0.15, "resend": 0.15, "other_device": 0.10}
CODE_REFRESH_SECONDS = 1.0  # 교실 화면(프로젝터)이 코드를 다시 받는 간격을 흉내 낸다
P95_LIMIT_MS = 1000  # 성공 기준(같은 컴퓨터, plan 위험 2)
RUSH_SHARE, RUSH_SECONDS = 0.8, 5.0  # rush: 80%가 처음 5초 안에
BROWSER_CONNECTIONS = 6


def setup_class(prof: httpx2.Client, n: int) -> dict:
    """강좌·명단·회차를 만들고 수업을 시작한다(출석이 저절로 열린다, AC2)."""
    cid = prof.post("/api/classrooms", json={"name": "출석 측정"}).json()["id"]
    emails = [f"att{i:03d}@load.test" for i in range(n)]
    csv = "학번,이름,이메일\n" + "".join(f"2026{i:04d},학생{i},{e}\n" for i, e in enumerate(emails))
    r = prof.post(f"/api/classrooms/{cid}/roster/import", content=csv.encode(), headers={"Content-Type": "text/csv"})
    if r.status_code != 200 or r.json()["added"] != n:
        raise RuntimeError(f"명단을 올리지 못했습니다: {r.status_code} {r.text[:200]}")
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "출석 측정"}).json()["id"]
    if prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code != 200:
        raise RuntimeError("수업을 시작하지 못했습니다.")
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    return {"cid": cid, "sid": sid, "token": token, "emails": emails}


def send_times(n: int, seconds: float, profile: str, rng: random.Random) -> list[float]:
    """학생마다 보내는 시각(시작부터 초). uniform은 고른 간격, rush는 처음 몇 초에 몰린다."""
    if profile == "uniform":
        times = [seconds * k / n for k in range(n)]
        rng.shuffle(times)
        return times
    early = round(n * RUSH_SHARE)
    times = [rng.uniform(0, min(RUSH_SECONDS, seconds)) for _ in range(early)]
    times += [rng.uniform(0, seconds) for _ in range(n - early)]
    rng.shuffle(times)
    return times


def roles_for(n: int, rng: random.Random) -> list[str]:
    roles: list[str] = []
    for role, share in SHARE.items():
        roles += [role] * round(n * share)
    roles += ["normal"] * (n - len(roles))
    rng.shuffle(roles)
    return roles


async def run(base: str, setup: dict, prof: httpx2.Client, seconds: float, profile: str, seed: int,
              break_one: bool) -> dict:
    gate = asyncio.Semaphore(50)  # 입장은 측정 전 단계라 동시 수를 조금 줄인다

    async def guarded(email: str) -> httpx2.AsyncClient:
        async with gate:
            return await enter(base, setup["token"], email)

    entered = await asyncio.gather(*(guarded(e) for e in setup["emails"]))
    # 출석은 새 연결로 보낸다(입장 때 열어 둔 연결은 서버의 keep-alive가 지나 닫혔을 수 있다). 쿠키만 옮긴다
    limits = httpx2.Limits(max_connections=BROWSER_CONNECTIONS, max_keepalive_connections=BROWSER_CONNECTIONS)
    students = [
        httpx2.AsyncClient(base_url=base, headers={"Origin": base}, timeout=120, limits=limits, cookies=e.cookies)
        for e in entered
    ]
    await asyncio.gather(*(e.aclose() for e in entered))
    try:
        return await measure(base, setup, prof, students, seconds, profile, seed, break_one)
    finally:
        await asyncio.gather(*(s.aclose() for s in students))


async def measure(base: str, setup: dict, prof: httpx2.Client, students: list[httpx2.AsyncClient], seconds: float,
                  profile: str, seed: int, break_one: bool) -> dict:
    rng = random.Random(seed)
    cid, sid = setup["cid"], setup["sid"]
    attend_url = f"/api/class/{cid}/sessions/{sid}/attendance"
    code_url = f"/api/classrooms/{cid}/sessions/{sid}/attendance/code"
    async with httpx2.AsyncClient(base_url=base, cookies=prof.cookies, timeout=30) as projector:
        # 교수 수업 화면: 출석 수 알림을 받는다
        teacher = await connect(ws_url(base, cid), additional_headers={"Origin": base, "Cookie": cookie_header(prof)},
                                open_timeout=30)
        await until(teacher, "ready")
        tallies: list[tuple[float, int]] = []

        async def listen() -> None:
            try:
                async for raw in teacher:
                    message = json.loads(raw)
                    if message["type"] == "attendance.tally":
                        tallies.append((time.perf_counter(), message["present"]))
            except Exception:  # noqa: BLE001  측정이 끝나 닫았다
                return

        listener = asyncio.create_task(listen())

        # 교실 화면의 코드(학생은 이걸 보고 친다). 지금 코드나 바로 앞 코드면 받는다(AC12)
        first_code = await projector.get(code_url)
        if first_code.status_code != 200:
            raise RuntimeError(f"출석코드를 받지 못했습니다: {first_code.status_code} {first_code.text[:200]}")
        shown = {"code": first_code.json()["current"]["code"]}
        seen = {shown["code"]}  # 틀린 코드는 본 적 있는 코드(지금·앞 코드)를 피한다
        refresh_errors = [0]

        async def refresh_code(stop: asyncio.Event) -> None:
            while not stop.is_set():
                try:
                    r = await projector.get(code_url)
                    if r.status_code == 200:
                        shown["code"] = r.json()["current"]["code"]
                        seen.add(shown["code"])
                    else:
                        refresh_errors[0] += 1
                except httpx2.HTTPError:
                    refresh_errors[0] += 1  # 멈추지 않는다(멈추면 코드가 낡아 학생이 422를 받는다)
                try:
                    await asyncio.wait_for(stop.wait(), CODE_REFRESH_SECONDS)
                except TimeoutError:
                    pass

        stop = asyncio.Event()
        refresher = asyncio.create_task(refresh_code(stop))

        roles = roles_for(len(students), rng)
        offsets = send_times(len(students), seconds, profile, rng)
        broken = 0 if break_one else None  # 스크립트 점검용: 이 학생은 보통 몫으로 끝까지 틀린다
        if broken is not None:
            roles[broken] = "normal"
        requests: list[dict] = []  # 모든 출석 요청
        students_result: list[dict] = [{} for _ in students]

        async def post(i: int, code: str, key: str, kind: str) -> httpx2.Response | None:
            t0 = time.perf_counter()
            try:
                r = await students[i].post(attend_url, json={"code": code, "client_key": key})
            except httpx2.HTTPError as err:
                requests.append({"kind": kind, "ms": (time.perf_counter() - t0) * 1000, "failure": type(err).__name__})
                return None
            requests.append({"kind": kind, "ms": (time.perf_counter() - t0) * 1000, "status": r.status_code,
                             "sent": t0, "already": r.status_code == 200 and r.json().get("already")})
            return r

        async def one(i: int, began: float) -> None:
            await asyncio.sleep(max(0.0, began + offsets[i] - time.perf_counter()))
            role, out = roles[i], students_result[i]
            out["role"], out["problems"] = role, []
            code = shown["code"]
            if i == broken:
                code = next(c for c in ("999999", "888888", "777777") if c not in seen)
            if role == "wrong_first":
                wrong = next(c for c in ("000000", "111111", "222222", "333333") if c not in seen)
                r = await post(i, wrong, uuid.uuid4().hex, "wrong")
                if r is None or r.status_code != 422:
                    out["problems"].append(f"틀린 코드에 {getattr(r, 'status_code', '연결 실패')}")
                code = shown["code"]
            key = uuid.uuid4().hex
            if role == "resend":
                first, again = await asyncio.gather(post(i, code, key, "first"), post(i, code, key, "resend"))
                if first is not None and again is not None and (first.status_code, first.text) != (again.status_code,
                                                                                                    again.text):
                    out["problems"].append(f"재전송 답이 다름: {first.text[:80]} / {again.text[:80]}")
            else:
                first = await post(i, code, key, "first")
            if first is None or first.status_code != 200 or first.json().get("status") != "present":
                out["problems"].append(f"출석 답: {getattr(first, 'status_code', '연결 실패')} {getattr(first, 'text', '')[:80]}")
                out["ok"] = False
                return
            out["ok"] = True
            if role == "other_device":
                r = await post(i, shown["code"], uuid.uuid4().hex, "other_device")
                if r is None or r.status_code != 200 or r.json().get("already") is not True:
                    out["problems"].append(f"다른 기기 답: {getattr(r, 'status_code', '연결 실패')} {getattr(r, 'text', '')[:80]}")

        try:
            began = time.perf_counter() + 0.2
            await asyncio.gather(*(one(i, began) for i in range(len(students))))
            # 마지막으로 출석을 만든 요청(처음 맞는 코드, already 아님)을 보낸 때
            made = [q["sent"] for q in requests if q["kind"] in ("first", "resend") and q.get("status") == 200
                    and not q["already"]]
            last_made = max(made, default=time.perf_counter())
            # 교수 화면의 수가 학생 수가 될 때까지(최대 10초) 기다린다
            deadline = time.perf_counter() + 10
            while time.perf_counter() < deadline and not (tallies and tallies[-1][1] >= len(students)):
                await asyncio.sleep(0.05)
        finally:
            stop.set()
            await refresher
            await teacher.close()
            await listener
        table = (await projector.get(f"/api/classrooms/{cid}/sessions/{sid}/attendance")).json()

    reached = next((t for t, present in tallies if present >= len(students)), None)
    return {
        "requests": requests,
        "students": students_result,
        "tally_last": tallies[-1][1] if tallies else None,
        "tally_count": len(tallies),
        "tally_after_last_send_ms": round((reached - last_made) * 1000, 1) if reached else None,
        "table_present": table.get("present"),
        "refresh_errors": refresh_errors[0],
    }


def stats(values: list[float]) -> dict:
    return {
        "p50": round(percentile(values, 0.5), 1),
        "p95": round(percentile(values, 0.95), 1),
        "max": round(max(values, default=0), 1),
        "mean": round(statistics.fmean(values), 1) if values else 0,
        "count": len(values),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="200명 출석 측정")
    parser.add_argument("--students", type=int, default=200)
    parser.add_argument("--seconds", type=float, default=30, help="학생들이 코드를 보내는 시간(고르게 흩음)")
    parser.add_argument("--profile", choices=("uniform", "rush"), default="uniform",
                        help="uniform: 고르게(작업 그대로), rush: 처음 5초에 80%%가 몰림")
    parser.add_argument("--seed", type=int, default=3)
    parser.add_argument("--json", action="store_true", help="결과를 JSON으로 출력")
    parser.add_argument("--self-check-fail", action="store_true", help=argparse.SUPPRESS)  # 유실을 일부러 만든다(스크립트 점검용)
    args = parser.parse_args()
    n = args.students

    workdir = Path(tempfile.mkdtemp(prefix="load-attendance-"))
    db = workdir / "app.db"
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    proc = start_server(port, db)
    try:
        prof = professor(base)
        try:
            setup = setup_class(prof, n)
            result = asyncio.run(run(base, setup, prof, args.seconds, args.profile, args.seed, args.self_check_fail))
        finally:
            prof.close()
        conn = sqlite3.connect(db)
        marks, distinct = conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT roster_entry_id) FROM attendance_marks WHERE session_id = ? AND kind = 'code'",
            (setup["sid"],),
        ).fetchone()
        conn.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()

    answered = sum(1 for s in result["students"] if s.get("ok"))
    lost = (n - answered) + max(0, answered - distinct)
    duplicates = marks - distinct
    problems = [p for s in result["students"] for p in s.get("problems", [])]
    failures: dict[str, int] = {}
    for q in result["requests"]:
        key = q.get("failure") or (None if q["status"] in (200, 422) else f"HTTP {q['status']}")
        if key:
            failures[key] = failures.get(key, 0) + 1
    all_ms = [q["ms"] for q in result["requests"] if "status" in q]
    first_ms = [q["ms"] for q in result["requests"] if q["kind"] == "first" and q.get("status") == 200]
    kinds: dict[str, int] = {}
    for q in result["requests"]:
        kinds[q["kind"]] = kinds.get(q["kind"], 0) + 1
    tally_ok = result["tally_last"] == n and result["table_present"] == n
    fast_enough = percentile(first_ms, 0.95) <= P95_LIMIT_MS
    report = {
        "students": n,
        "spread_seconds": args.seconds,
        "profile": args.profile,
        "requests": kinds,
        "latency_ms": stats(all_ms),
        "first_check_in_ms": stats(first_ms),
        "lost": lost,
        "duplicates": duplicates,
        "code_marks": marks,
        "problems": problems[:10],
        "problem_count": len(problems),
        "failures": failures,
        "professor_tally_last": result["tally_last"],
        "professor_tally_messages": result["tally_count"],
        "tally_after_last_send_ms": result["tally_after_last_send_ms"],
        "table_present": result["table_present"],
        "code_refresh_errors": result["refresh_errors"],
        "p95_within_limit": fast_enough,
    }
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        lat, first = report["latency_ms"], report["first_check_in_ms"]
        print(f"학생 {n}명이 {args.seconds:g}초 안에 출석코드를 보냄({args.profile}) (요청 {sum(kinds.values())}건: {kinds})")
        print(f"응답 시간(전체): p50 {lat['p50']}ms, p95 {lat['p95']}ms, 최대 {lat['max']}ms")
        print(f"응답 시간(처음 맞는 코드): p50 {first['p50']}ms, p95 {first['p95']}ms, 최대 {first['max']}ms "
              f"(기준 p95 {P95_LIMIT_MS}ms {'이내' if fast_enough else '초과'})")
        print(f"유실 {lost}건, 중복 {duplicates}건 (DB 코드 출석 {marks}건), 어긋난 답 {len(problems)}건 {failures or ''}")
        for p in report["problems"]:
            print(f"  - {p}")
        print(
            f"교수 화면 출석 수: 마지막 {result['tally_last']} (알림 {result['tally_count']}번), "
            f"마지막 출석 요청을 보낸 뒤 {result['tally_after_last_send_ms']}ms에 {n}명. 관리 페이지 표 {result['table_present']}명"
        )
        if result["refresh_errors"]:
            print(f"교실 화면 코드 받기 실패 {result['refresh_errors']}번")
    return 1 if lost or duplicates or problems or failures or not tally_ok or not fast_enough else 0


if __name__ == "__main__":
    sys.exit(main())
