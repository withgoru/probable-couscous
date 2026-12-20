"""200명 퀴즈 응답 측정(005 plan 위험 1·2·3·6, 000 4번 퀴즈 부분, T025).

실제 서버 프로세스(E2E 전용 서버 `client/e2e/server.py`: uvicorn, SQLite `synchronous=FULL`, 가짜 GitHub 로그인,
메모리 메일함)를 띄우고 수업을 시작한 뒤 객관식 퀴즈 하나(선택지 4개)를 연다. 학생 N명이 각자 다른 기기(쿠키)로
입장하고, 교수 수업 화면처럼 수업 WebSocket에 붙어 `quiz.tally`(실제 숫자)와 `quiz.count`(응답 인원)를 받는다.

답을 보내는 시각(`--profile`):

- `uniform`: `--seconds`(기본 30)에 고르게.
- `rush`: 처음 5초에 80%가 몰리고 나머지는 시간 안에 흩어짐.
- `burst`: 모두 같은 순간.

학생마다 하는 일:

- 보통: 답을 한 번 보낸다.
- 바꾸기(20%): 첫 답이 받아들여지면 다른 선택지를 새 누름(`client_key`)으로 한 번 더 보낸다(AC 바꾸기).
- 다시 보내기(10%): 같은 누름을 거의 동시에 두 번 보낸다(네트워크가 다시 보낸 것처럼). 두 답이 같아야 한다.
- 마감 순간(`--close-group`명, 기본 10): 답 창이 끝난 뒤 교수가 마감을 누르는 순간 앞뒤 ±150ms에 답(또는 바꾸기)을 보낸다.
  절반은 앞서 답을 낸 학생이라 거절되면 앞의 답이 최종으로 남아야 한다(plan 위험 6). 받아들여지면 받아들여진 답이 최종이다.

단계: 입장 → 퀴즈 열기 → 답 창 → 교수 화면 숫자가 기대와 같아질 때까지 → **퀴즈가 열린 채** 학생 N명이 한꺼번에 `live`를
다시 받음(plan 위험 2) → 마감 순간 → 마감 뒤 확인.

확인 방법: 학생마다 받아들여진(201) 마지막 `client_key`를 적어 두고, DB의 마지막 답(`MAX(id)`)과 견준다.

- 유실: 201을 받아야 하는 학생이 못 받았거나(마감 몫 제외), DB의 마지막 답이 기대와 다른 학생
- 중복: 같은 (학생, 누름)의 행이 둘 이상, 또는 학생의 행 수가 받아들여진 누름 수보다 많음
- 마감 뒤 집계된 답: 거절(409)된 누름이 DB에 있거나, 마감 시각보다 늦은 행
- 어긋난 답: 201이 아닌 상태(마감 몫의 409는 허용), 재전송 두 답이 다름
- 숫자: 교수 화면의 마지막 `quiz.tally`가 선택지마다 기대와 같고, 마지막 `quiz.count`가 답한 학생 수와 같음
- 지연: 마지막 201을 받은 때부터 기대와 같은 `quiz.tally`·`quiz.count`가 닿을 때까지, 알림 횟수(200ms 묶음)
- 열린 채 `live`: 응답 시간 p50·p95·최대, 크기, `mine`이 학생의 마지막 답과 같은지

이 스크립트는 프로토콜 수준이다. 학생이 읽고 고르는 시간과 화면 그리기는 들어가지 않는다.

실행: server/ 에서 `python scripts/load_quiz.py --students 200 [--seconds 30] [--profile uniform|rush|burst] [--json]`
유실·중복·마감 뒤 집계·어긋난 답이 있거나, 숫자가 다르거나, 응답·`live` p95나 알림 지연이 1초를 넘으면 종료 코드 1이다.
"""

import argparse
import asyncio
import json
import random
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime
from pathlib import Path

import httpx2
from websockets.asyncio.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_attendance import (  # 같은 폴더의 003 측정 스크립트
    BROWSER_CONNECTIONS,
    P95_LIMIT_MS,
    send_times,
    stats,
)
from load_class import (  # 같은 폴더의 002 측정 스크립트
    cookie_header,
    enter,
    professor,
    until,
    ws_url,
)
from load_codes import free_port, percentile, start_server  # 같은 폴더의 001 측정 스크립트

SHARE = {"change": 0.20, "resend": 0.10}  # 학생 몫(나머지는 보통)
CHOICES = ["GET", "POST", "PUT", "DELETE"]
CLOSE_JITTER = 0.15  # 마감 앞뒤 몇 초에 보내는가
TALLY_WAIT = 10.0


def setup_class(prof: httpx2.Client, n: int) -> dict:
    """강좌·명단·회차·퀴즈를 만들고 수업을 시작한다."""
    cid = prof.post("/api/classrooms", json={"name": "퀴즈 측정"}).json()["id"]
    emails = [f"quiz{i:03d}@load.test" for i in range(n)]
    csv = "학번,이름,이메일\n" + "".join(f"2026{i:04d},학생{i},{e}\n" for i, e in enumerate(emails))
    r = prof.post(f"/api/classrooms/{cid}/roster/import", content=csv.encode(), headers={"Content-Type": "text/csv"})
    if r.status_code != 200 or r.json()["added"] != n:
        raise RuntimeError(f"명단을 올리지 못했습니다: {r.status_code} {r.text[:200]}")
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "퀴즈 측정"}).json()["id"]
    made = prof.post(f"/api/classrooms/{cid}/sessions/{sid}/quizzes",
                     json={"kind": "choice", "prompt": "안전한 HTTP 메서드는?", "choices": CHOICES, "correct": 0})
    if made.status_code != 201:
        raise RuntimeError(f"퀴즈를 만들지 못했습니다: {made.status_code} {made.text[:200]}")
    quiz = made.json()["quiz"]
    if prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code != 200:
        raise RuntimeError("수업을 시작하지 못했습니다.")
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    return {"cid": cid, "sid": sid, "token": token, "emails": emails, "quiz_id": quiz["id"],
            "choice_ids": [c["id"] for c in quiz["choices"]]}


def offsets_for(n: int, seconds: float, profile: str, rng: random.Random) -> list[float]:
    return [0.0] * n if profile == "burst" else send_times(n, seconds, profile, rng)


def plan_roles(n: int, close_group: int, rng: random.Random) -> tuple[list[str], list[int]]:
    """학생마다 역할. 마감 몫은 보통 학생에서 뽑고, 그 절반은 앞서 답을 낸다."""
    roles: list[str] = []
    for role, share in SHARE.items():
        roles += [role] * round(n * share)
    roles += ["normal"] * (n - len(roles))
    rng.shuffle(roles)
    normal = [i for i, r in enumerate(roles) if r == "normal"]
    closers = normal[:close_group]
    for k, i in enumerate(closers):
        roles[i] = "closer_early" if k % 2 == 0 else "closer_only"
    return roles, closers


async def run(base: str, setup: dict, prof: httpx2.Client, seconds: float, profile: str, seed: int, close_group: int,
              break_one: bool) -> dict:
    gate = asyncio.Semaphore(50)  # 입장은 측정 전 단계라 동시 수를 조금 줄인다

    async def guarded(email: str) -> httpx2.AsyncClient:
        async with gate:
            return await enter(base, setup["token"], email)

    entered = await asyncio.gather(*(guarded(e) for e in setup["emails"]))
    # 답은 새 연결로 보낸다(입장 때 열어 둔 연결은 서버의 keep-alive가 지나 닫혔을 수 있다). 쿠키만 옮긴다
    limits = httpx2.Limits(max_connections=BROWSER_CONNECTIONS, max_keepalive_connections=BROWSER_CONNECTIONS)
    students = [
        httpx2.AsyncClient(base_url=base, headers={"Origin": base}, timeout=120, limits=limits, cookies=e.cookies)
        for e in entered
    ]
    await asyncio.gather(*(e.aclose() for e in entered))
    try:
        return await measure(base, setup, prof, students, seconds, profile, seed, close_group, break_one)
    finally:
        await asyncio.gather(*(s.aclose() for s in students))


def final_counts(accepted: list[list[tuple[str, int]]], choice_ids: list[int]) -> dict[int, int]:
    """학생마다 받아들여진 마지막 답의 선택지별 수(기대값)."""
    counts = {c: 0 for c in choice_ids}
    for answers in accepted:
        if answers:
            counts[answers[-1][1]] += 1
    return counts


async def measure(base: str, setup: dict, prof: httpx2.Client, students: list[httpx2.AsyncClient], seconds: float,
                  profile: str, seed: int, close_group: int, break_one: bool) -> dict:
    rng = random.Random(seed)
    n = len(students)
    cid, sid, qid, choice_ids = setup["cid"], setup["sid"], setup["quiz_id"], setup["choice_ids"]
    answer_url = f"/api/class/{cid}/sessions/{sid}/quizzes/{qid}/answers"
    live_url = f"/api/class/{cid}/sessions/{sid}/live"
    quiz_url = f"/api/classrooms/{cid}/sessions/{sid}/quizzes/{qid}"
    roles, closers = plan_roles(n, min(close_group, n // 2), rng)
    # 스크립트 점검용: 마감 몫이 아닌 학생 하나가 답을 보내지 않는다(시드와 상관없이 유실이 생기게)
    broken = next(i for i in range(n) if i not in closers) if break_one else None
    if broken is not None:
        roles[broken] = "normal"
    offsets = offsets_for(n, seconds, profile, rng)
    accepted: list[list[tuple[str, int]]] = [[] for _ in range(n)]  # 학생마다 받아들여진 (누름, 선택지)
    refused: list[str] = []  # 거절(409)된 누름
    requests: list[dict] = []
    problems: list[str] = []
    last_201 = [0.0]

    async def post(i: int, choice: int, key: str, kind: str) -> httpx2.Response | None:
        t0 = time.perf_counter()
        try:
            r = await students[i].post(answer_url, json={"choice_id": choice, "client_key": key})
        except httpx2.HTTPError as err:
            requests.append({"kind": kind, "student": i, "failure": type(err).__name__})
            return None
        done = time.perf_counter()
        requests.append({"kind": kind, "student": i, "ms": (done - t0) * 1000, "status": r.status_code})
        if r.status_code == 201:
            last_201[0] = max(last_201[0], done)
        return r

    def other(choice: int) -> int:
        return rng.choice([c for c in choice_ids if c != choice])

    async def answer(i: int, kind: str) -> None:
        """답 하나(새 누름)를 보내고, 받아들여지면 기록한다."""
        choice, key = rng.choice(choice_ids), uuid.uuid4().hex
        if accepted[i] and kind in ("change", "closer_change"):
            choice = other(accepted[i][-1][1])
        r = await post(i, choice, key, kind)
        if r is not None and r.status_code == 201:
            accepted[i].append((key, choice))
        elif kind.startswith("closer") and r is not None and r.status_code == 409:
            refused.append(key)
        else:
            problems.append(f"{kind} 답: {getattr(r, 'status_code', '연결 실패')} {getattr(r, 'text', '')[:80]}")

    async def one(i: int, began: float) -> None:
        await asyncio.sleep(max(0.0, began + offsets[i] - time.perf_counter()))
        role = roles[i]
        if i == broken or role == "closer_only":
            return
        if role == "resend":
            choice, key = rng.choice(choice_ids), uuid.uuid4().hex
            a, b = await asyncio.gather(post(i, choice, key, "first"), post(i, choice, key, "resend"))
            if a is None or b is None or (a.status_code, a.text) != (b.status_code, b.text):
                problems.append(f"재전송 답이 다름: {getattr(a, 'text', '연결 실패')[:60]} / {getattr(b, 'text', '연결 실패')[:60]}")
            if a is not None and a.status_code == 201:
                accepted[i].append((key, choice))
            return
        await answer(i, "first" if role != "closer_early" else "early")
        if role == "change" and accepted[i]:
            await asyncio.sleep(rng.uniform(0, 0.5))
            await answer(i, "change")

    async with httpx2.AsyncClient(base_url=base, cookies=prof.cookies, headers={"Origin": base}, timeout=60) as pro:
        teacher = await connect(ws_url(base, cid), additional_headers={"Origin": base, "Cookie": cookie_header(prof)},
                                open_timeout=30)
        await until(teacher, "ready")
        tallies: list[tuple[float, dict[int, int]]] = []
        counts: list[tuple[float, int]] = []

        async def listen() -> None:
            try:
                async for raw in teacher:
                    message = json.loads(raw)
                    if message.get("quiz_id") != qid:
                        continue
                    if message["type"] == "quiz.tally":
                        tallies.append((time.perf_counter(),
                                        {c["choice_id"]: c["count"] for c in message["tally"]["choices"]}))
                    elif message["type"] == "quiz.count":
                        counts.append((time.perf_counter(), message["n"]))
            except Exception:  # noqa: BLE001  측정이 끝나 닫았다
                return

        listener = asyncio.create_task(listen())
        opened = await pro.post(f"{quiz_url}/open")
        if opened.status_code != 200:
            raise RuntimeError(f"퀴즈를 열지 못했습니다: {opened.status_code} {opened.text[:200]}")

        # 답 창
        began = time.perf_counter() + 0.2
        await asyncio.gather(*(one(i, began) for i in range(n)))
        window_last = last_201[0]
        expected = final_counts(accepted, choice_ids)
        expected_people = sum(expected.values())

        async def settled(counts_now: dict[int, int], people: int) -> tuple[float | None, float | None]:
            """기대와 같은 숫자가 닿은 시각(교수 화면 `quiz.tally`, `quiz.count`)을 기다린다."""
            deadline = time.perf_counter() + TALLY_WAIT
            while time.perf_counter() < deadline:
                tally_at = next((t for t, c in tallies if c == counts_now), None)
                count_at = next((t for t, c in counts if c == people), None)
                if tally_at is not None and count_at is not None:
                    return tally_at, count_at
                await asyncio.sleep(0.05)
            return next((t for t, c in tallies if c == counts_now), None), next((t for t, c in counts if c == people), None)

        tally_at, count_at = await settled(expected, expected_people)
        after = lambda at: None if at is None else round(max(0.0, at - window_last) * 1000, 1)
        tally_after, count_after = after(tally_at), after(count_at)

        # 퀴즈가 열린 채 학생 N명이 한꺼번에 live를 다시 받는다(plan 위험 2)
        live_stats: list[float] = []
        live_sizes: list[int] = []
        live_wrong = [0]
        live_failures: dict[str, int] = {}

        async def live(i: int) -> None:
            t0 = time.perf_counter()
            try:
                r = await students[i].get(live_url)
            except httpx2.HTTPError as err:
                live_failures[type(err).__name__] = live_failures.get(type(err).__name__, 0) + 1
                return
            if r.status_code != 200:
                live_failures[f"HTTP {r.status_code}"] = live_failures.get(f"HTTP {r.status_code}", 0) + 1
                return
            live_stats.append((time.perf_counter() - t0) * 1000)
            live_sizes.append(len(r.content))
            shown = (r.json().get("quiz") or {}).get("shown") or {}
            mine = (shown.get("mine") or {}).get("choice_id")
            want = accepted[i][-1][1] if accepted[i] else None
            if shown.get("state") != "open" or mine != want:
                live_wrong[0] += 1

        await asyncio.gather(*(live(i) for i in range(n)))

        # 마감 순간: 교수가 마감을 누르는 앞뒤 ±150ms에 마감 몫이 답을 보낸다(plan 위험 6)
        close_at = time.perf_counter() + 0.4
        close_result: dict = {}

        async def close() -> None:
            await asyncio.sleep(max(0.0, close_at - time.perf_counter()))
            r = await pro.post(f"{quiz_url}/close")
            close_result["status"] = r.status_code

        async def closer(i: int) -> None:
            await asyncio.sleep(max(0.0, close_at + rng.uniform(-CLOSE_JITTER, CLOSE_JITTER) - time.perf_counter()))
            await answer(i, "closer_change" if accepted[i] else "closer")

        await asyncio.gather(close(), *(closer(i) for i in closers))
        if close_result.get("status") != 200:
            problems.append(f"마감: {close_result.get('status')}")
        final_expected = final_counts(accepted, choice_ids)
        final_tally_at, _ = await settled(final_expected, sum(final_expected.values()))
        await teacher.close()
        await listener
        # 마감 뒤 도착한 답은 받지 않는다: 지금 보내 보고 409인지 본다(이미 낸 학생의 새 누름)
        late_status = None
        if accepted[0] or accepted[1]:
            i = 0 if accepted[0] else 1
            late_key = uuid.uuid4().hex
            late = await post(i, rng.choice(choice_ids), late_key, "late")
            late_status = None if late is None else late.status_code
            refused.append(late_key)  # 마감 뒤 답은 DB에 있으면 안 된다
            if late_status != 409:
                problems.append(f"마감 뒤 답이 409가 아님: {late_status}")

    return {
        "requests": requests,
        "accepted": accepted,
        "refused": refused,
        "problems": problems,
        "roles": roles,
        "closers": closers,
        "broken": broken,
        "expected": final_expected,
        "tally_messages": len(tallies),
        "count_messages": len(counts),
        "tally_matches": tally_ok(tallies, counts, final_expected, final_tally_at),
        "tally_after_last_answer_ms": tally_after,
        "count_after_last_answer_ms": count_after,
        "live_ms": live_stats,
        "live_bytes": max(live_sizes, default=0),
        "live_wrong": live_wrong[0],
        "live_failures": live_failures,
    }


def tally_ok(tallies: list, counts: list, expected: dict[int, int], reached_at: float | None) -> bool:
    """교수 화면의 마지막 `quiz.tally`가 선택지마다 기대와 같고(합계만이 아니라), 마지막 `quiz.count`가 답한 학생 수와 같다."""
    return (bool(tallies) and tallies[-1][1] == expected and reached_at is not None and bool(counts)
            and counts[-1][1] == sum(expected.values()))


def is_bad(checked: dict, problems: list, failures: dict, matches: bool, live_wrong: int, slow: bool) -> bool:
    """종료 코드 1이 되는 조건."""
    return bool(checked["lost"] or checked["duplicates"] or checked["after_close_counted"] or checked["stray"]
                or problems or failures or not matches or live_wrong or slow)


def check_db(db: Path, qid: int, result: dict) -> dict:
    """DB의 답이 받아들여진 답과 같은가(C13)."""
    conn = sqlite3.connect(db)
    rows = conn.execute(
        "SELECT id, membership_id, client_key, created_at FROM quiz_answers WHERE quiz_id = ? ORDER BY id", (qid,)
    ).fetchall()
    closed_at = conn.execute("SELECT closed_at FROM quizzes WHERE id = ?", (qid,)).fetchone()[0]
    conn.close()
    key_owner = {key: i for i, answers in enumerate(result["accepted"]) for key, _ in answers}
    last_key: dict[int, str] = {}  # 학생 번호 → DB의 마지막 누름
    seen: set[tuple[int, str]] = set()
    duplicates = 0
    per_student: dict[int, int] = {}
    stray = 0  # 받아들여지지 않은 누름의 행
    for _id, membership, key, _created in rows:
        if (membership, key) in seen:
            duplicates += 1
        seen.add((membership, key))
        owner = key_owner.get(key)
        if owner is None:
            stray += 1
            continue
        last_key[owner] = key
        per_student[owner] = per_student.get(owner, 0) + 1
    duplicates += sum(1 for i, c in per_student.items() if c > len(result["accepted"][i]))
    refused = set(result["refused"])
    late_rows = sum(1 for _id, _m, _k, created in rows if closed_at and datetime.fromisoformat(created) > datetime.fromisoformat(closed_at))
    after_close = sum(1 for _id, _m, key, _c in rows if key in refused) + late_rows
    lost = 0
    for i, answers in enumerate(result["accepted"]):
        if answers and last_key.get(i) != answers[-1][0]:
            lost += 1
    for i in range(len(result["accepted"])):
        should = result["roles"][i] != "closer_only"  # 마감 몫만 처음 답이 마감 순간이라 거절될 수 있다
        if should and not result["accepted"][i]:
            lost += 1  # 201을 받아야 했는데 못 받음(마감 몫은 거절될 수 있어 뺀다)
    return {"lost": lost, "duplicates": duplicates, "after_close_counted": after_close, "rows": len(rows), "stray": stray}


def main() -> int:
    parser = argparse.ArgumentParser(description="200명 퀴즈 응답 측정")
    parser.add_argument("--students", type=int, default=200)
    parser.add_argument("--seconds", type=float, default=30, help="학생들이 답을 보내는 시간(고르게 흩음)")
    parser.add_argument("--profile", choices=("uniform", "rush", "burst"), default="uniform",
                        help="uniform: 고르게, rush: 처음 5초에 80%%, burst: 모두 같은 순간")
    parser.add_argument("--close-group", type=int, default=10, help="마감 순간에 보내는 학생 수")
    parser.add_argument("--seed", type=int, default=3)
    parser.add_argument("--json", action="store_true", help="결과를 JSON으로 출력")
    parser.add_argument("--self-check-fail", action="store_true", help=argparse.SUPPRESS)  # 유실을 일부러 만든다(스크립트 점검용)
    args = parser.parse_args()
    n = args.students

    workdir = Path(tempfile.mkdtemp(prefix="load-quiz-"))
    db = workdir / "app.db"
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    proc = start_server(port, db)
    try:
        prof = professor(base)
        try:
            setup = setup_class(prof, n)
            result = asyncio.run(run(base, setup, prof, args.seconds, args.profile, args.seed, args.close_group,
                                     args.self_check_fail))
        finally:
            prof.close()
        checked = check_db(db, setup["quiz_id"], result)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()

    kinds: dict[str, int] = {}
    failures: dict[str, int] = {}
    for q in result["requests"]:
        kinds[q["kind"]] = kinds.get(q["kind"], 0) + 1
        key = q.get("failure") or (None if q["status"] == 201 or (q["status"] == 409 and q["kind"].startswith(("closer", "late"))) else f"HTTP {q['status']}")
        if key:
            failures[key] = failures.get(key, 0) + 1
    for k, v in result["live_failures"].items():
        failures[f"live {k}"] = failures.get(f"live {k}", 0) + v
    all_ms = [q["ms"] for q in result["requests"] if "status" in q]
    closer_set = set(result["closers"])
    closer_reqs = [q for q in result["requests"] if q["kind"].startswith("closer") and "status" in q]
    # 마감 몫이 보낸 답 중 마감 순간의 것만(앞서 낸 답은 제외): 받아들임 + 거절 = 마감 몫 수
    accepted_close = sum(1 for q in closer_reqs if q["status"] == 201)
    refused_close = sum(1 for q in closer_reqs if q["status"] == 409)
    problems = result["problems"]
    answer_p95 = percentile(all_ms, 0.95)
    live_p95 = percentile(result["live_ms"], 0.95)
    tally_ms, count_ms = result["tally_after_last_answer_ms"], result["count_after_last_answer_ms"]
    slow = (answer_p95 > P95_LIMIT_MS or live_p95 > P95_LIMIT_MS or tally_ms is None or tally_ms > P95_LIMIT_MS
            or count_ms is None or count_ms > P95_LIMIT_MS)
    report = {
        "students": n,
        "spread_seconds": args.seconds,
        "profile": args.profile,
        "requests": kinds,
        "answer_ms": stats(all_ms),
        "lost": checked["lost"],
        "duplicates": checked["duplicates"],
        "after_close_counted": checked["after_close_counted"],
        "db_rows": checked["rows"],
        "stray_rows": checked["stray"],
        "close_group": {"size": len(closer_set), "accepted": accepted_close, "refused": refused_close},
        "problems": problems[:10],
        "problem_count": len(problems),
        "failures": failures,
        "tally_matches": result["tally_matches"],
        "tally_messages": result["tally_messages"],
        "count_messages": result["count_messages"],
        "tally_after_last_answer_ms": tally_ms,
        "count_after_last_answer_ms": count_ms,
        "live_ms": stats(result["live_ms"]),
        "live_bytes": result["live_bytes"],
        "live_mine_wrong": result["live_wrong"],
        "p95_within_limit": not slow,
    }
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        lat, live = report["answer_ms"], report["live_ms"]
        print(f"학생 {n}명이 퀴즈에 답함({args.profile}, {args.seconds:g}초) (요청 {sum(kinds.values())}건: {kinds})")
        print(f"응답 시간(답 보내기): p50 {lat['p50']}ms, p95 {lat['p95']}ms, 최대 {lat['max']}ms (기준 p95 {P95_LIMIT_MS}ms)")
        print(f"유실 {checked['lost']}건, 중복 {checked['duplicates']}건 (DB 답 {checked['rows']}건, 받아들이지 않은 답의 행 {checked['stray']}건), "
              f"마감 뒤 집계된 답 {checked['after_close_counted']}건, 어긋난 답 {len(problems)}건 {failures or ''}")
        for p in report["problems"]:
            print(f"  - {p}")
        close = report["close_group"]
        print(f"마감 순간 {close['size']}명: 받아들임 {close['accepted']}, 거절 {close['refused']}")
        print(f"교수 화면: 마지막 답 뒤 quiz.tally {tally_ms}ms, quiz.count {count_ms}ms "
              f"(알림 {result['tally_messages']}번). 마지막 숫자가 기대와 {'같음' if result['tally_matches'] else '다름'}")
        print(f"열린 채 live {live['count']}명 동시: p50 {live['p50']}ms, p95 {live['p95']}ms, 최대 {live['max']}ms, "
              f"{report['live_bytes']}바이트, mine 어긋남 {result['live_wrong']}명")
    return 1 if is_bad(checked, problems, failures, result["tally_matches"], result["live_wrong"], slow) else 0


if __name__ == "__main__":
    sys.exit(main())
