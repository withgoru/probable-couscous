"""200명 채팅 측정(004 plan 위험 2, T028).

실제 서버 프로세스(E2E 전용 서버 `client/e2e/server.py`: uvicorn, SQLite `synchronous=FULL`, 가짜 GitHub 로그인,
메모리 메일함)를 띄우고 수업을 시작한다. 학생 N명이 각자 다른 기기(쿠키)로 입장해 수업 WebSocket에 붙는다.
교수 수업 화면도 붙어 `chat.created`를 받는다. 그 뒤 정해진 시간 동안 학생들이 글을 쓴다(`--scenario`).

- `class`(가, 실제 수업 형태): 학생마다 `--per-student`개(기본 3)를 시간 안에 무작위로. 몰리는 때를 흉내 내어
  절반은 세 번의 짧은 몰림(질문 직후 같은 때, 각 5초) 안에, 나머지는 시간 전체에 흩는다. 같은 학생은 3초 넘게 띄운다.
- `limit`(나, 제한 끝까지): 학생마다 3초에 한 번씩 시간 끝까지. 시작은 처음 3초 안에 흩는다.

제한(3초에 한 번)에 걸려 429를 받으면 `retry_after`만큼 기다려 같은 누름(`client_key`)을 다시 보낸다.

다시 연결(plan 위험 1, 000 5번): 학생 `--reconnect`명(기본 N/20)은 쓰는 시간의 35%에 연결을 끊고 65%에 다시 붙는다.
화면처럼 다시 붙어 `ready`를 받은 뒤 `live`를 다시 받고, 더 볼 글이 있으면 이전 글 더 보기를 끝까지 따라간다(T034).
끝난 뒤 (연결로 받은 글 ∪ 다시 받은 목록 ∪ 더 본 글)에 없는 글을 놓친 글로 센다. 이 학생들은 아래 전달 지연·유실 계산에서는 뺀다(끊긴 동안 연결로 받지 못하는 것이 정상이다).

잰 것:
- 공개 뒤 전달: 학생 화면이 `chat.message`를 받은 때 − 글의 공개 시각(`pending_until`, 서버 시계). 같은 컴퓨터라 시계가 같다.
  글마다 학생 모두(쓴 학생 포함)가 받아야 한다. 마지막 공개 시각 + 2초까지 못 받으면 유실(늦게 닿은 것도 유실로 센다),
  두 번 받으면 중복이다. DB의 글 수도 센다.
- 교수 화면: 저장된 시도를 보낸 때부터 교수 연결이 `chat.created`를 받은 때까지(제한에 걸려 기다린 시간은 뺀다).
- 다시 받기: 쓰기가 모두 공개된 뒤 학생 N명이 한꺼번에 `live`를 다시 받는다. 응답 시간과 크기, 목록이 "보이는 글의
  최근 30개"(T034, 004 AC34)와 번호까지 같고 `has_more`가 맞는지.
- 이전 글 더 보기(T034): 다시 연결한 학생은 최근 30개를 받은 뒤 화면의 버튼처럼 `chat/older`를 끝까지 따라간다.
  다 쓴 뒤 한 학생도 처음부터 끝까지 따라간다. 요청마다 시간을 잰다.
- 견줄 값: 글이 없을 때 N명 동시, 다 쓴 뒤 한 명만 차례로 5번, 교수 화면 하나의 `live`(모든 글) 차례로 5번.

이 스크립트는 프로토콜 수준이다. 화면 그리기와 사람이 치는 시간은 들어가지 않는다. 학생 N명의 연결과 받기를 이
측정 프로세스 하나가 모두 맡으므로, 많이 보낼수록(특히 `limit`) 측정 쪽이 바빠져 지연이 실제보다 크게 나올 수 있다.

- `approval`(다, 007 T009): 승인제. 학생마다 `--per-student`개(기본 5, 승인 대기 상한)를 3초 간격으로 보내고, 교수 1명이
  교수 화면(`chat.created`, 대기 모양)이 알려 주는 대로 하나씩 승인한다. 학생마다 첫 글 하나는 승인하지 않고 남겨 둔다
  (최근 30개 바깥으로 밀려난 본인의 승인 대기 글을 다시 받기가 함께 돌려주는지, AC10). 잰 것: 승인 요청을 보낸 때부터 학생
  화면이 `chat.message`를 받은 때까지, 승인 요청 응답 시간, 모두 마친 뒤 학생 N명이 한꺼번에 `live`를 다시 받는 시간(기준 p95 1초),
  승인하지 않은 글이 어디에도 새지 않았는지, 다시 받은 목록이 승인한 순서(`seq`)의 최근 30개 + 본인 대기 글과 같은지.

- `approval --assistants N`(다, 007 T022): 같은 승인제 측정에서 승인을 교수 대신 조교 N명이 나눠 한다(조교 번호를 N으로 나눈 나머지).
  조교는 실제 입장 경로(이메일 → 메일 코드 → 쿠키)로 들어와 `?as=assistant` 수업 연결을 붙이고, 교수 연결도 함께 붙어 같은
  `chat.created`를 받는다(교수·조교 동시 반영, AC30). 조교마다 학생 글 사이에 안내 글 3개를 쓴다(공개 대기 없음): 학생 모두가 한 번씩
  받는지와 보낸 뒤 전달 시간을 잰다. 다시 받은 목록에는 조교 글이 `seq` 순서에 끼어 있다.

실행: server/ 에서 `python scripts/load_chat.py --students 200 --scenario class|limit|approval [--assistants 2] [--seconds 60] [--json]`
유실·중복·어긋난 답이 있거나, 공개 뒤 전달 p95나 다시 받기 p95가 1초를 넘으면 종료 코드 1이다.
"""

import argparse
import asyncio
import json
import random
import re
import sqlite3
import statistics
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
from load_class import (  # 같은 폴더의 002 측정 스크립트
    cookie_header,
    enter,
    professor,
    until,
    ws_url,
)
from load_codes import free_port, percentile, start_server  # 같은 폴더의 001 측정 스크립트

LIMIT_MS = 1000  # 성공 기준(같은 컴퓨터, plan 위험 2): 공개 뒤 전달 p95, 다시 받기 p95
GAP_SECONDS = 3.05  # 같은 학생의 글 간격(서버 제한 3초보다 조금 길게)
BURSTS, BURST_SECONDS, BURST_SHARE = 3, 5.0, 0.5  # class: 절반은 세 번의 5초 몰림 안에
SETTLE_SECONDS = 2.0  # 마지막 공개 시각 뒤 기다리는 시간(그 뒤에 닿은 것은 유실로 센다)
DROP_AT, BACK_AT = 0.35, 0.65  # 다시 연결하는 학생: 쓰는 시간의 35%에 끊고 65%에 다시 붙는다
BROWSER_CONNECTIONS = 6
RECENT = 30  # 다시 받는 목록의 길이(서버 `chat_messages.RECENT_LIMIT`, 004 AC34)
MAX_OLDER_PAGES = 500  # 더 보기를 끝까지 따라갈 때 쪽 수 상한((나) 약 4,000개 ÷ 30 ≈ 134쪽의 여러 배)


def setup_class(prof: httpx2.Client, n: int) -> dict:
    """강좌·명단·회차를 만들고 수업을 시작한다."""
    cid = prof.post("/api/classrooms", json={"name": "채팅 측정"}).json()["id"]
    emails = [f"chat{i:03d}@load.test" for i in range(n)]
    csv = "학번,이름,이메일\n" + "".join(f"2026{i:04d},학생{i},{e}\n" for i, e in enumerate(emails))
    r = prof.post(f"/api/classrooms/{cid}/roster/import", content=csv.encode(), headers={"Content-Type": "text/csv"})
    if r.status_code != 200 or r.json()["added"] != n:
        raise RuntimeError(f"명단을 올리지 못했습니다: {r.status_code} {r.text[:200]}")
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "채팅 측정"}).json()["id"]
    if prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code != 200:
        raise RuntimeError("수업을 시작하지 못했습니다.")
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    return {"cid": cid, "sid": sid, "token": token, "emails": emails}


def setup_assistants(prof: httpx2.Client, cid: int, n: int) -> dict:
    """조교 N명을 등록하고 입장 링크를 만든다(교수 API)."""
    emails = [f"ta{k}@load.test" for k in range(n)]
    for k, email in enumerate(emails):
        r = prof.post(f"/api/classrooms/{cid}/assistants", json={"name": f"조교{k}", "email": email})
        if r.status_code != 201:
            raise RuntimeError(f"조교를 등록하지 못했습니다: {r.status_code} {r.text[:200]}")
    link = prof.post(f"/api/classrooms/{cid}/assistants/invite/regenerate")
    if link.status_code != 200:
        raise RuntimeError(f"조교 입장 링크를 만들지 못했습니다: {link.status_code}")
    return {"emails": emails, "token": link.json()["token"]}


async def enter_assistant(base: str, token: str, email: str) -> httpx2.AsyncClient:
    """조교 한 명이 실제 입장 경로로 들어온다(이메일 → 메일 코드 → 코드 확인). 조교 쿠키가 든 클라이언트를 돌려준다."""
    c = httpx2.AsyncClient(base_url=base, headers={"Origin": base, "X-Actor": "assistant"}, timeout=120)
    await c.get(f"/api/assistant/{token}")
    r = await c.post(f"/api/assistant/{token}/email", json={"email": email})
    if r.status_code != 200:
        raise RuntimeError(f"조교 코드를 받지 못했습니다: {email} {r.text[:200]}")
    deadline, code = time.monotonic() + 60, None
    while code is None and time.monotonic() < deadline:
        got = await c.get("/api/test/last-code", params={"to": email})
        code = got.json()["code"] if got.status_code == 200 else None
        if code is None:
            await asyncio.sleep(0.2)
    if code is None:
        raise RuntimeError(f"조교 코드 메일이 오지 않았습니다: {email}")
    r = await c.post(f"/api/assistant/{token}/code", json={"email": email, "code": code})
    if r.status_code != 200:
        raise RuntimeError(f"조교 코드를 확인하지 못했습니다: {email} {r.text[:200]}")
    return c


def spaced(times: list[float], seconds: float) -> list[float]:
    """정렬하고 같은 학생의 글 사이를 GAP_SECONDS 넘게 띄운다(끝을 넘으면 그 뒤로 밀린다)."""
    out: list[float] = []
    for t in sorted(times):
        out.append(max(t, out[-1] + GAP_SECONDS) if out else t)
    return out


def schedule(n: int, seconds: float, scenario: str, per_student: int, rng: random.Random) -> list[list[float]]:
    """학생마다 보내는 시각(시작부터 초)."""
    if scenario == "limit":
        plans = []
        for _ in range(n):
            t, mine = rng.uniform(0, GAP_SECONDS), []
            while t < seconds:
                mine.append(t)
                t += GAP_SECONDS
            plans.append(mine)
        return plans
    starts = [seconds * (k + 0.5) / BURSTS - BURST_SECONDS / 2 for k in range(BURSTS)]
    plans = []
    for _ in range(n):
        mine = []
        for _ in range(per_student):
            if rng.random() < BURST_SHARE:
                start = rng.choice(starts)
                mine.append(min(seconds, max(0.0, rng.uniform(start, start + BURST_SECONDS))))
            else:
                mine.append(rng.uniform(0, seconds))
        plans.append(spaced(mine, seconds))
    return plans


def epoch(iso: str) -> float:
    return datetime.fromisoformat(iso).timestamp()


async def run(base: str, setup: dict, prof: httpx2.Client, seconds: float, scenario: str, per_student: int, seed: int,
              drop_one: bool, reconnect: int, stuck_older: bool = False) -> dict:
    gate = asyncio.Semaphore(50)  # 입장은 측정 전 단계라 동시 수를 조금 줄인다

    async def guarded(email: str) -> httpx2.AsyncClient:
        async with gate:
            return await enter(base, setup["token"], email)

    entered = await asyncio.gather(*(guarded(e) for e in setup["emails"]))
    # 쓰기는 새 연결로 보낸다(입장 때 열어 둔 연결은 서버의 keep-alive가 지나 닫혔을 수 있다). 쿠키만 옮긴다
    limits = httpx2.Limits(max_connections=BROWSER_CONNECTIONS, max_keepalive_connections=BROWSER_CONNECTIONS)
    students = [
        httpx2.AsyncClient(base_url=base, headers={"Origin": base}, timeout=120, limits=limits, cookies=e.cookies)
        for e in entered
    ]
    await asyncio.gather(*(e.aclose() for e in entered))
    try:
        return await measure(base, setup, prof, students, seconds, scenario, per_student, seed, drop_one, reconnect,
                             stuck_older)
    finally:
        await asyncio.gather(*(s.aclose() for s in students))


async def measure(base: str, setup: dict, prof: httpx2.Client, students: list[httpx2.AsyncClient], seconds: float,
                  scenario: str, per_student: int, seed: int, drop_one: bool, reconnect: int,
                  stuck_older: bool = False) -> dict:
    rng = random.Random(seed)
    cid, sid = setup["cid"], setup["sid"]
    url = ws_url(base, cid)
    chat_url = f"/api/class/{cid}/sessions/{sid}/chat"
    live_url = f"/api/class/{cid}/sessions/{sid}/live"
    older_url = f"/api/class/{cid}/sessions/{sid}/chat/older"
    older_reconnect_ms: list[float] = []  # 쓰는 도중 다시 연결한 학생의 더 보기 요청마다
    reconnect_older_pages: list[int] = []  # 다시 연결한 학생마다 더 보기 쪽 수
    older_alone_ms: list[float] = []  # 다 쓴 뒤 한 학생이 혼자 끝까지 따라간 요청마다
    older_page_problems: list[str] = []  # 쪽의 정합성 문제(경계 위 번호, 겹침, 더 있는데 30개 미만, 내려가지 않는 경계)

    async def follow_older(s: httpx2.AsyncClient, chat: dict, timings: list[float]) -> tuple[set[int], int]:
        """화면의 '이전 글 더 보기'를 끝까지 누른다. 받은 글 번호와 요청 수를 돌려준다(T034).

        쪽마다 번호가 모두 경계보다 작고, 앞 쪽과 겹치지 않고, 더 있다면 30개인지 본다. 경계가 내려가지 않거나 쪽 수가
        상한을 넘으면 멈추고 문제로 센다(서버가 회귀해도 무한히 돌지 않게, 리뷰).
        """
        seen = {m["id"] for m in chat["messages"]}
        ids: set[int] = set()
        pages = 0
        floor = min((m.get("seq", m["id"]) for m in chat["messages"]), default=None)
        more = chat.get("has_more", False) or stuck_older
        while more and floor is not None:
            if pages > MAX_OLDER_PAGES:
                older_page_problems.append(f"쪽 수 상한({MAX_OLDER_PAGES})을 넘음")
                break
            t0 = time.perf_counter()
            r = await s.get(older_url, params={"before": floor})
            timings.append((time.perf_counter() - t0) * 1000)
            pages += 1
            if r.status_code != 200:
                raise RuntimeError(f"이전 글을 받지 못했습니다: {r.status_code}")
            page = r.json()
            got = [m["id"] for m in page["messages"]]
            seqs = [m.get("seq", m["id"]) for m in page["messages"]]
            if any(q >= floor for q in seqs):
                older_page_problems.append(f"경계 {floor} 이상의 seq가 쪽에 있음")
            if seen & set(got):
                older_page_problems.append(f"경계 {floor} 쪽이 앞 쪽과 겹침")
            if page["has_more"] and len(got) != RECENT:
                older_page_problems.append(f"경계 {floor} 쪽이 더 있다면서 {len(got)}개")
            seen |= set(got)
            ids |= set(got)
            more = page["has_more"] or stuck_older
            next_floor = floor if stuck_older else min(seqs, default=None)  # stuck: 스크립트 점검용(경계가 그대로)
            if more and (next_floor is None or next_floor >= floor):
                older_page_problems.append(f"경계 {floor}에서 더 있다는데 경계가 내려가지 않음")
                break
            floor = next_floor
        return ids, pages

    sockets = []
    for s in students:  # 한꺼번에 열면 측정 컴퓨터가 막힐 수 있어 차례로 연다(측정 전 단계)
        ws = await connect(url, additional_headers={"Origin": base, "Cookie": cookie_header(s)}, open_timeout=30,
                           max_queue=None)
        await until(ws, "ready")
        sockets.append(ws)
    teacher = await connect(url, additional_headers={"Origin": base, "Cookie": cookie_header(prof)}, open_timeout=30,
                            max_queue=None)
    await until(teacher, "ready")
    if drop_one:
        await sockets[0].close()  # 스크립트 점검용: 한 학생이 받지 못한다

    received: list[dict[int, list[float]]] = [{} for _ in sockets]  # 학생마다 글 번호 → 받은 때(들)
    created: dict[int, float] = {}  # 교수 화면이 chat.created를 받은 때

    async def listen(i: int, ws) -> None:
        try:
            async for raw in ws:
                message = json.loads(raw)
                if message["type"] == "chat.message":
                    received[i].setdefault(message["message"]["id"], []).append(time.time())
        except Exception:  # noqa: BLE001  닫힌 연결은 받지 못한 것으로 센다
            return

    async def listen_teacher() -> None:
        try:
            async for raw in teacher:
                message = json.loads(raw)
                if message["type"] == "chat.created":
                    created.setdefault(message["message"]["id"], time.time())
        except Exception:  # noqa: BLE001
            return

    listeners = [asyncio.create_task(listen(i, ws)) for i, ws in enumerate(sockets)]
    listeners.append(asyncio.create_task(listen_teacher()))

    async def refetch_all() -> list[dict]:
        """학생 모두가 한꺼번에 live를 다시 받는다(다시 연결된 것처럼)."""
        start = asyncio.Event()

        async def one(s: httpx2.AsyncClient) -> dict:
            await start.wait()
            t0 = time.perf_counter()
            r = await s.get(live_url)
            ms = (time.perf_counter() - t0) * 1000
            if r.status_code != 200:
                return {"ms": ms, "failure": f"HTTP {r.status_code}"}
            chat = r.json()["chat"]
            ids = [m["id"] for m in chat["messages"]]
            return {"ms": ms, "bytes": len(r.content), "messages": len(ids), "ids": ids, "has_more": chat.get("has_more")}

        tasks = [asyncio.create_task(one(s)) for s in students]
        await asyncio.sleep(0.1)
        start.set()
        return await asyncio.gather(*tasks)

    async def refetch_alone(times: int = 5) -> list[float]:
        """한 학생만 차례로 다시 받는다(몰림 없이 응답 한 개를 만드는 데 드는 시간)."""
        out = []
        for _ in range(times):
            t0 = time.perf_counter()
            r = await students[-1].get(live_url)
            out.append((time.perf_counter() - t0) * 1000)
            if r.status_code != 200:
                raise RuntimeError(f"다시 받지 못했습니다: {r.status_code}")
        return out

    # 견줄 값: 글이 없을 때 모두가 한꺼번에 다시 받기
    empty = await refetch_all()

    plans = schedule(len(students), seconds, scenario, per_student, rng)
    posts: list[dict] = []  # 저장된 글: id, 보낸 때, 공개 시각
    problems: list[str] = []
    retries = [0]
    last_sent, began_at = [0.0], [0.0]  # 마지막으로 저장된 글을 보낸 때(시작부터 초)
    # 다시 연결하는 학생(0번은 스크립트 점검용으로 남긴다)
    movers = list(range(1, 1 + min(reconnect, max(0, len(students) - 1))))
    refetched_on_return: dict[int, set[int]] = {}
    reconnect_problems: list[str] = []

    async def bounce(i: int) -> None:
        await asyncio.sleep(max(0.0, began_at[0] + seconds * DROP_AT - time.perf_counter()))
        await sockets[i].close()
        await asyncio.sleep(max(0.0, began_at[0] + seconds * BACK_AT - time.perf_counter()))
        try:
            ws = await connect(url, additional_headers={"Origin": base, "Cookie": cookie_header(students[i])},
                               open_timeout=30, max_queue=None)
            await until(ws, "ready")
        except Exception as err:  # noqa: BLE001
            reconnect_problems.append(f"학생{i} 다시 연결: {type(err).__name__}")
            return
        sockets[i] = ws
        listeners.append(asyncio.create_task(listen(i, ws)))
        r = await students[i].get(live_url)  # 화면처럼 붙은 뒤 최근 30개를 다시 받는다
        if r.status_code != 200:
            reconnect_problems.append(f"학생{i} 다시 받기: {r.status_code}")
            return
        chat = r.json()["chat"]
        try:
            older, pages = await follow_older(students[i], chat, older_reconnect_ms)  # 오래된 글은 더 보기로 끝까지(T034)
            reconnect_older_pages.append(pages)
        except Exception as err:  # noqa: BLE001
            reconnect_problems.append(f"학생{i} 이전 글: {err}")
            return
        refetched_on_return[i] = {m["id"] for m in chat["messages"]} | older

    async def write(i: int, began: float) -> None:
        for k, offset in enumerate(plans[i]):
            await asyncio.sleep(max(0.0, began + offset - time.perf_counter()))
            key = uuid.uuid4().hex
            body = f"학생{i}의 {k + 1}번째 글"
            for _ in range(5):  # 제한에 걸리면 같은 누름을 다시 보낸다
                sent = time.time()  # 교수 화면 지연은 저장된 시도부터 잰다(제한에 걸려 기다린 시간은 뺀다, 리뷰)
                try:
                    r = await students[i].post(chat_url, json={"body": body, "client_key": key})
                except httpx2.HTTPError as err:
                    problems.append(f"학생{i}: {type(err).__name__}")
                    break
                if r.status_code == 429:
                    retries[0] += 1
                    await asyncio.sleep(float(r.json().get("retry_after", 1)) + 0.05)
                    continue
                if r.status_code != 201:
                    problems.append(f"학생{i}: {r.status_code} {r.text[:80]}")
                    break
                message = r.json()["message"]
                posts.append({"id": message["id"], "sent": sent, "visible": epoch(message["pending_until"])})
                last_sent[0] = max(last_sent[0], time.perf_counter() - began_at[0])
                break
            else:
                problems.append(f"학생{i}: 제한에 계속 걸림")

    try:
        began = time.perf_counter() + 0.2
        began_at[0] = began
        await asyncio.gather(*(write(i, began) for i in range(len(students))), *(bounce(i) for i in movers))
        # 마지막 공개 시각 뒤 조금 더 기다린다. 그 뒤에 닿은 것은 유실로 센다
        last_visible = max((p["visible"] for p in posts), default=time.time())
        await asyncio.sleep(max(0.0, last_visible - time.time()) + SETTLE_SECONDS)
        settled = time.time()

        refetched = await refetch_all()
        alone = await refetch_alone()
        # 한 학생이 다 쓴 뒤 처음부터 이전 글 더 보기를 끝까지 따라간다(몰림 없이, T034)
        r = await students[-1].get(live_url)
        first = r.json()["chat"]
        older_alone, older_pages_alone = await follow_older(students[-1], first, older_alone_ms)
        alone_seen = {m["id"] for m in first["messages"]} | older_alone
        # 견줄 값: 교수 화면 하나의 live(모든 글, 제한 없음)를 차례로 5번
        professor_live_ms, professor_live_messages = [], 0
        for _ in range(5):
            t0 = time.perf_counter()
            r = await asyncio.to_thread(prof.get, live_url)  # 교수 한 명이 혼자 차례로(학생 200명 동시와 조건이 다르다)
            professor_live_ms.append((time.perf_counter() - t0) * 1000)
            if r.status_code != 200:
                raise RuntimeError(f"교수 화면 live를 받지 못했습니다: {r.status_code}")
            professor_live_messages = len(r.json()["chat"]["messages"])
    finally:
        for ws in [*sockets, teacher]:
            await ws.close()
        await asyncio.gather(*listeners, return_exceptions=True)

    deliveries, lost, late, duplicates = [], 0, 0, 0
    staying = [per for i, per in enumerate(received) if i not in movers]
    for p in posts:
        for per in staying:
            got = per.get(p["id"])
            if not got:
                lost += 1
                continue
            duplicates += len(got) - 1
            if got[0] > settled:  # 기다린 시간이 지나서 닿았다
                late += 1
                continue
            deliveries.append((got[0] - p["visible"]) * 1000)
    # 다시 연결한 학생: 연결로 받은 글과 다시 받은 목록을 합쳐 빠진 글이 없어야 한다
    all_ids = {p["id"] for p in posts}
    reconnect_missed = sum(
        len(all_ids - (set(received[i]) | refetched_on_return.get(i, set()))) for i in movers
    )
    expected_ids = sorted(all_ids)
    recent_ids = expected_ids[-RECENT:]  # 학생 글은 모두 공개되었다: 보이는 글 = 저장된 글
    has_more = len(expected_ids) > RECENT
    created_ms = [(created[p["id"]] - p["sent"]) * 1000 for p in posts if p["id"] in created]
    missing_created = sum(1 for p in posts if p["id"] not in created)
    return {
        "posts": posts,
        "deliveries": deliveries,
        "lost": lost + late,
        "late": late,
        "duplicates": duplicates,
        "receivers": len(staying),
        "reconnected": len(refetched_on_return),
        "reconnect_students": len(movers),
        "reconnect_missed": reconnect_missed,
        "reconnect_problems": reconnect_problems,
        "refetch_mismatch": reload_mismatch(refetched, recent_ids, has_more),
        "refetch_has_more": sum(1 for r in refetched if r.get("has_more") is True),
        "older_reconnect_ms": older_reconnect_ms,
        "reconnect_older_pages": reconnect_older_pages,
        "older_alone_ms": older_alone_ms,
        "older_page_problems": older_page_problems,
        "older_pages_alone": older_pages_alone,
        "older_alone_missed": len(all_ids - alone_seen),
        "professor_live_ms": professor_live_ms,
        "professor_live_messages": professor_live_messages,
        "refetch_empty_failures": sum(1 for r in empty if "failure" in r),
        "last_sent_seconds": round(last_sent[0], 1),
        "created_ms": created_ms,
        "missing_created": missing_created,
        "refetched": refetched,
        "refetch_empty_ms": [r["ms"] for r in empty if "failure" not in r],
        "refetch_alone_ms": alone,
        "problems": problems,
        "retries": retries[0],
    }


def reload_mismatch(refetched: list[dict], recent_ids: list[int], has_more: bool) -> int:
    """다시 받은 목록 가운데 보이는 글의 최근 30개와 번호가 다르거나 `has_more`가 틀린(빠진) 응답 수(T034).

    실패한 응답은 따로 센다.
    """
    return sum(
        1 for r in refetched if "ids" in r and (sorted(r["ids"]) != recent_ids or r.get("has_more") is not has_more)
    )


def is_bad(result: dict, posted: int, db_messages: int, duplicates: int, refetch_failures: dict,
           refetch_counts: list[int], within: bool) -> bool:
    """측정이 실패인지(종료 코드 1). 정상 서버에서는 늘 0인 값이 많아 테스트가 직접 부른다(T034 변이 검사)."""
    return bool(
        result["lost"] or duplicates or result["problems"] or refetch_failures or result["missing_created"]
        or db_messages != posted or refetch_counts != [min(posted, RECENT)] or result["refetch_mismatch"] or not within
        or result["reconnect_missed"] or result["reconnect_problems"]
        or result["reconnected"] != result["reconnect_students"] or result["refetch_empty_failures"]
        or result["older_alone_missed"] or result["professor_live_messages"] != posted or result["older_page_problems"]
    )


def stats(values: list[float]) -> dict:
    return {
        "p50": round(percentile(values, 0.5), 1),
        "p95": round(percentile(values, 0.95), 1),
        "max": round(max(values, default=0), 1),
        "mean": round(statistics.fmean(values), 1) if values else 0,
        "count": len(values),
    }


# --- 승인제 시나리오(007 T009) ---------------------------------------------------------------------

ANSWERED = re.compile(r"학생(\d+)의 (\d+)번째 글")


def approval_expected(
    seqs: dict[int, int], owner: dict[int, int], pending: dict[int, int], student: int
) -> tuple[set[int], bool, bool]:
    """학생 한 명이 다시 받아야 할 글 번호, `has_more`, 최근 30개 바깥의 본인 대기 글이 있어 `window_seq`가 와야 하는지.
    승인한 글 모두 + 본인의 대기 글 가운데 `seq` 큰 30개, 그리고 30개 바깥으로 밀린 본인의 대기 글(AC10)."""
    visible = {mid: seq for mid, seq in seqs.items()}
    own = {mid: pending[mid] for mid in pending if owner[mid] == student}
    visible.update(own)
    top = sorted(visible, key=lambda mid: visible[mid], reverse=True)[:RECENT]
    ids = set(top)
    has_more = len(visible) > RECENT
    outside = has_more and bool(set(own) - ids)
    if has_more:
        ids |= set(own)
    return ids, has_more, outside


ASSISTANT_POSTS = 3  # 조교마다 쓰는 안내 글 수(--assistants일 때)


async def run_approval(base: str, setup: dict, prof: httpx2.Client, per_student: int, seed: int,
                       drop_one: bool, assistants: int = 0, assistant_setup: dict | None = None) -> dict:
    cid, sid = setup["cid"], setup["sid"]
    rng = random.Random(seed)
    if prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json={"mode": "approval"}).status_code != 200:
        raise RuntimeError("승인제로 바꾸지 못했습니다.")
    gate = asyncio.Semaphore(50)

    async def guarded(email: str) -> httpx2.AsyncClient:
        async with gate:
            return await enter(base, setup["token"], email)

    entered = await asyncio.gather(*(guarded(e) for e in setup["emails"]))
    # 쉬는 연결은 서버(uvicorn keep-alive 5초)보다 먼저 버린다. 같으면 서버가 닫는 순간에 다시 써서 ReadError가 난다
    limits = httpx2.Limits(
        max_connections=BROWSER_CONNECTIONS, max_keepalive_connections=BROWSER_CONNECTIONS, keepalive_expiry=4
    )
    students = [
        httpx2.AsyncClient(base_url=base, headers={"Origin": base}, timeout=120, limits=limits, cookies=e.cookies)
        for e in entered
    ]
    await asyncio.gather(*(e.aclose() for e in entered))
    teacher_http = httpx2.AsyncClient(base_url=base, headers={"Origin": base}, timeout=120, cookies=prof.cookies)
    helpers = [await enter_assistant(base, assistant_setup["token"], e) for e in (assistant_setup["emails"] if assistants else [])]
    url = ws_url(base, cid)
    chat_url = f"/api/class/{cid}/sessions/{sid}/chat"
    live_url = f"/api/class/{cid}/sessions/{sid}/live"
    sockets = []
    teacher = None
    assistant_sockets = []
    listeners: list[asyncio.Task] = []
    try:
        for s in students:
            ws = await connect(url, additional_headers={"Origin": base, "Cookie": cookie_header(s)}, open_timeout=30,
                               max_queue=None)
            await until(ws, "ready")
            sockets.append(ws)
        teacher = await connect(url, additional_headers={"Origin": base, "Cookie": cookie_header(prof)},
                                open_timeout=30, max_queue=None)
        await until(teacher, "ready")
        for helper in helpers:  # 조교 연결(`?as=assistant`)도 교수 연결처럼 운영 화면이다
            ws = await connect(url + "?as=assistant", additional_headers={"Origin": base, "Cookie": cookie_header(helper)},
                               open_timeout=30, max_queue=None)
            ready = await until(ws, "ready")
            if ready.get("role") != "assistant":
                raise RuntimeError(f"조교 연결의 역할이 다릅니다: {ready}")
            assistant_sockets.append(ws)
        if drop_one:
            await sockets[0].close()  # 스크립트 점검용: 한 학생이 받지 못한다

        received: list[dict[int, list[float]]] = [{} for _ in sockets]
        owner: dict[int, int] = {}  # 글 번호 → 쓴 학생
        pending_seq: dict[int, int] = {}  # 승인하지 않고 남긴 글 → seq
        approved: dict[int, dict] = {}  # 승인한 글 → {sent, done, seq}
        problems: list[str] = []
        approvers_n = max(1, assistants)
        queues: list[asyncio.Queue] = [asyncio.Queue() for _ in range(approvers_n)]
        created_seen: set[int] = set()
        teacher_seen: set[int] = set()  # 교수 화면이 본 승인 대기 글(조교가 승인할 때도 교수 화면에 같이 온다)
        assistant_seen: list[set[int]] = [set() for _ in helpers]
        assistant_posts: list[dict] = []

        async def listen(i: int, ws) -> None:
            try:
                async for raw in ws:
                    message = json.loads(raw)
                    if message["type"] == "chat.message":
                        received[i].setdefault(message["message"]["id"], []).append(time.time())
            except Exception:  # noqa: BLE001
                return

        async def listen_teacher() -> None:
            try:
                async for raw in teacher:
                    message = json.loads(raw)
                    if message["type"] != "chat.created" or message["message"].get("review") != "pending":
                        continue
                    m = message["message"]
                    found = ANSWERED.fullmatch(m.get("body", ""))
                    if found is None or m["id"] in created_seen:
                        continue
                    created_seen.add(m["id"])
                    teacher_seen.add(m["id"])
                    if not assistants and int(found.group(2)) != 1:
                        queues[0].put_nowait(m["id"])  # 첫 글은 승인하지 않고 둔다(뒤의 글이 쌓여 최근 30개 바깥으로 밀린다)
            except Exception:  # noqa: BLE001
                return

        async def listen_assistant(k: int, ws) -> None:
            """조교 k: 교수 화면과 같은 승인 대기를 받고, 번호를 조교 수로 나눈 나머지가 k인 글을 승인한다."""
            try:
                async for raw in ws:
                    message = json.loads(raw)
                    if message["type"] != "chat.created" or message["message"].get("review") != "pending":
                        continue
                    m = message["message"]
                    found = ANSWERED.fullmatch(m.get("body", ""))
                    if found is None or m["id"] in assistant_seen[k]:
                        continue
                    assistant_seen[k].add(m["id"])
                    if int(found.group(2)) != 1 and m["id"] % assistants == k:
                        queues[k].put_nowait(m["id"])
            except Exception:  # noqa: BLE001
                return

        async def approver(k: int) -> None:
            """승인하는 사람(교수 1명, 또는 조교 N명 각자): 알려 주는 대로 하나씩 승인한다."""
            http = helpers[k] if assistants else teacher_http
            queue = queues[k]
            while True:
                mid = await queue.get()
                if mid is None:
                    return
                sent = time.time()
                try:
                    r = await http.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{mid}/approve")
                except httpx2.HTTPError as err:
                    problems.append(f"승인 {mid}: {type(err).__name__}")
                    continue
                done = time.time()
                if r.status_code != 200 or r.json()["message"].get("review") != "approved":
                    problems.append(f"승인 {mid}: {r.status_code} {r.text[:80]}")
                    continue
                approved[mid] = {"sent": sent, "done": done, "seq": r.json()["message"]["seq"]}

        listeners = [asyncio.create_task(listen(i, ws)) for i, ws in enumerate(sockets)]
        listeners.append(asyncio.create_task(listen_teacher()))
        listeners += [asyncio.create_task(listen_assistant(k, ws)) for k, ws in enumerate(assistant_sockets)]
        approver_tasks = [asyncio.create_task(approver(k)) for k in range(approvers_n)]

        async def assistant_writer(k: int, began: float) -> None:
            """조교 k의 안내 글: 학생 글 사이에 몇 개를 쓴다(공개 대기 없이 바로 모두에게 간다)."""
            for j in range(ASSISTANT_POSTS):
                await asyncio.sleep(max(0.0, began + 1.0 + k * 0.7 + j * 4.0 - time.perf_counter()))
                sent = time.time()
                try:
                    r = await helpers[k].post(chat_url, json={"body": f"조교{k}의 안내 {j + 1}", "client_key": uuid.uuid4().hex})
                except httpx2.HTTPError as err:
                    problems.append(f"조교{k}: {type(err).__name__}")
                    continue
                if r.status_code != 201 or r.json()["message"].get("author") != "assistant":
                    problems.append(f"조교{k} 글: {r.status_code} {r.text[:80]}")
                    continue
                m = r.json()["message"]
                if set(m) != {"id", "seq", "author", "body", "at"}:
                    problems.append(f"조교{k} 글의 응답 모양이 다름: {sorted(m)}")
                assistant_posts.append({"id": m["id"], "seq": m["seq"], "sent": sent})

        async def refetch_all() -> list[dict]:
            start = asyncio.Event()

            async def one(s: httpx2.AsyncClient) -> dict:
                await start.wait()
                t0 = time.perf_counter()
                r = await s.get(live_url)
                ms = (time.perf_counter() - t0) * 1000
                if r.status_code != 200:
                    return {"ms": ms, "failure": f"HTTP {r.status_code}"}
                chat = r.json()["chat"]
                return {"ms": ms, "bytes": len(r.content), "ids": [m["id"] for m in chat["messages"]],
                        "has_more": chat.get("has_more"), "window_seq": chat.get("window_seq"),
                        "seqs": [m.get("seq") for m in chat["messages"]]}

            tasks = [asyncio.create_task(one(s)) for s in students]
            await asyncio.sleep(0.1)
            start.set()
            return await asyncio.gather(*tasks)

        empty = await refetch_all()
        posts: list[dict] = []
        starts = [rng.uniform(0, GAP_SECONDS) for _ in students]

        async def write(i: int, began: float) -> None:
            for k in range(per_student):
                await asyncio.sleep(max(0.0, began + starts[i] + k * GAP_SECONDS - time.perf_counter()))
                key = uuid.uuid4().hex
                for _ in range(5):
                    try:
                        r = await students[i].post(chat_url, json={"body": f"학생{i}의 {k + 1}번째 글", "client_key": key})
                    except httpx2.HTTPError as err:
                        problems.append(f"학생{i}: {type(err).__name__}")
                        break
                    if r.status_code == 429 and "retry_after" in r.json():
                        await asyncio.sleep(float(r.json()["retry_after"]) + 0.05)
                        continue
                    if r.status_code != 201:
                        problems.append(f"학생{i}: {r.status_code} {r.text[:80]}")
                        break
                    m = r.json()["message"]
                    if m.get("review") != "pending":
                        problems.append(f"학생{i}: 응답에 승인 대기 표시가 없음")
                    posts.append({"id": m["id"], "seq": m["seq"], "student": i, "k": k + 1})
                    owner[m["id"]] = i
                    break
                else:
                    problems.append(f"학생{i}: 제한에 계속 걸림")

        began = time.perf_counter() + 0.2
        await asyncio.gather(
            *(write(i, began) for i in range(len(students))), *(assistant_writer(k, began) for k in range(len(helpers)))
        )
        expected_approvals = sum(1 for p in posts if p["k"] != 1)
        deadline = time.perf_counter() + 120
        while len(approved) < expected_approvals and time.perf_counter() < deadline:
            await asyncio.sleep(0.05)
        for queue in queues:
            queue.put_nowait(None)
        await asyncio.gather(*approver_tasks)
        await asyncio.sleep(SETTLE_SECONDS)
        settled = time.time()
        for p in posts:
            if p["k"] == 1:
                pending_seq[p["id"]] = p["seq"]

        refetched = await refetch_all()
        alone = []
        for _ in range(5):
            t0 = time.perf_counter()
            r = await students[-1].get(live_url)
            alone.append((time.perf_counter() - t0) * 1000)
            if r.status_code != 200:
                raise RuntimeError(f"다시 받지 못했습니다: {r.status_code}")
    finally:
        for ws in [*sockets, *assistant_sockets, *([teacher] if teacher is not None else [])]:
            await ws.close()
        await asyncio.gather(*listeners, return_exceptions=True)
        await teacher_http.aclose()
        await asyncio.gather(*(h.aclose() for h in helpers))
        await asyncio.gather(*(s.aclose() for s in students))

    deliveries, lost, late, duplicates = [], 0, 0, 0
    for mid, a in approved.items():
        for per in received:
            got = per.get(mid)
            if not got:
                lost += 1
                continue
            duplicates += len(got) - 1
            if got[0] > settled:
                late += 1
                continue
            deliveries.append((got[0] - a["sent"]) * 1000)
    leaked = sum(1 for per in received for mid in pending_seq if mid in per)  # 승인하지 않은 글이 공개로 나갔다
    assistant_deliveries, assistant_lost, assistant_duplicates = [], 0, 0
    for post in assistant_posts:
        for per in received:
            got = per.get(post["id"])
            if not got:
                assistant_lost += 1
                continue
            assistant_duplicates += len(got) - 1
            assistant_deliveries.append((got[0] - post["sent"]) * 1000)
    # 교수 화면과 조교 화면 모두가 모든 승인 대기를 받았는지(교수·조교 동시 반영)
    all_pending = {p["id"] for p in posts}
    missed_events = sum(len(all_pending - seen) for seen in assistant_seen) + (len(all_pending - teacher_seen) if assistants else 0)
    seqs = {mid: a["seq"] for mid, a in approved.items()} | {p["id"]: p["seq"] for p in assistant_posts}  # 조교 글도 공개 목록에 낀다
    mismatch = 0
    for i, r in enumerate(refetched):
        if "ids" not in r:
            continue
        want, more, outside = approval_expected(seqs, owner, pending_seq, i)
        wrong_set = set(r["ids"]) != want or r["has_more"] is not more or (r["window_seq"] is not None) is not outside
        if wrong_set or r["seqs"] != sorted(r["seqs"]):  # 목록은 `seq` 순서다
            mismatch += 1
    return {
        "posts": posts,
        "approved": approved,
        "approve_ms": [(a["done"] - a["sent"]) * 1000 for a in approved.values()],
        "deliveries": deliveries,
        "lost": lost + late,
        "late": late,
        "duplicates": duplicates,
        "leaked": leaked,
        "receivers": len(received) - (1 if drop_one else 0),
        "problems": problems,
        "pending_left": len(pending_seq),
        "refetched": refetched,
        "refetch_mismatch": mismatch,
        "refetch_empty_ms": [r["ms"] for r in empty if "failure" not in r],
        "refetch_alone_ms": alone,
        "assistant_posts": assistant_posts,
        "assistant_delivery_ms": assistant_deliveries,
        "assistant_lost": assistant_lost,
        "assistant_duplicates": assistant_duplicates,
        "operating_events_missed": missed_events,
    }


def is_bad_approval(result: dict, posted: int, db_messages: int, db_holds: int, db_approves: int, within: bool,
                    refetch_failures: dict) -> bool:
    """승인제 측정이 실패인지(종료 코드 1). 정상 서버에서는 늘 0인 값이 많아 테스트가 직접 부른다."""
    return bool(
        result["lost"] or result["duplicates"] or result["problems"] or result["leaked"] or refetch_failures
        or result["refetch_mismatch"] or db_messages != posted or db_holds != posted
        or db_approves != len(result["approved"]) or len(result["approved"]) != posted - result["pending_left"]
        or not within
        or result.get("assistant_lost") or result.get("assistant_duplicates") or result.get("operating_events_missed")
    )


def main_approval(args: argparse.Namespace) -> int:
    n = args.students
    per_student = 5 if args.per_student == 3 else args.per_student  # 기본은 승인 대기 상한(5)
    workdir = Path(tempfile.mkdtemp(prefix="load-chat-"))
    db = workdir / "app.db"
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    proc = start_server(port, db)
    try:
        prof = professor(base)
        try:
            setup = setup_class(prof, n)
            assistant_setup = setup_assistants(prof, setup["cid"], args.assistants) if args.assistants else None
            started = time.perf_counter()
            result = asyncio.run(
                run_approval(base, setup, prof, per_student, args.seed, args.self_check_fail, args.assistants, assistant_setup)
            )
            elapsed = time.perf_counter() - started
        finally:
            prof.close()
        conn = sqlite3.connect(db)
        db_messages = conn.execute(
            "SELECT COUNT(*) FROM chat_messages WHERE session_id = ? AND author_kind = 'student'", (setup["sid"],)
        ).fetchone()[0]
        db_holds, db_approves = (
            conn.execute("SELECT COUNT(*) FROM chat_listing WHERE session_id = ? AND kind = ?", (setup["sid"], kind)).fetchone()[0]
            for kind in ("hold", "approve")
        )
        db_assistant_posts = conn.execute(
            "SELECT COUNT(*) FROM chat_messages WHERE session_id = ? AND author_kind = 'assistant'", (setup["sid"],)
        ).fetchone()[0]
        db_assistant_approvals = conn.execute(
            "SELECT COUNT(*) FROM chat_listing WHERE session_id = ? AND kind = 'approve' AND actor_kind = 'assistant'",
            (setup["sid"],),
        ).fetchone()[0]
        conn.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
    posted = len(result["posts"])
    refetched = result["refetched"]
    refetch_ok = [r for r in refetched if "failure" not in r]
    refetch_failures: dict[str, int] = {}
    for r in refetched:
        if "failure" in r:
            refetch_failures[r["failure"]] = refetch_failures.get(r["failure"], 0) + 1
    delivery, refetch = stats(result["deliveries"]), stats([r["ms"] for r in refetch_ok])
    within = delivery["p95"] <= LIMIT_MS and refetch["p95"] <= LIMIT_MS
    approved = len(result["approved"])
    report = {
        "students": n,
        "scenario": "approval",
        "per_student": per_student,
        "posted": posted,
        "db_messages": db_messages,
        "db_holds": db_holds,
        "db_approves": db_approves,
        "approved": approved,
        "pending_left": result["pending_left"],
        "receivers": result["receivers"],
        "expected_deliveries": approved * result["receivers"],
        "delivered": len(result["deliveries"]),
        "lost": result["lost"],
        "late": result["late"],
        "duplicates": result["duplicates"],
        "leaked": result["leaked"],
        "approve_request_ms": stats(result["approve_ms"]),
        "delivery_after_approve_ms": delivery,
        "refetch_ms": refetch,
        "refetch_bytes": stats([r["bytes"] for r in refetch_ok]),
        "refetch_messages": sorted({len(r["ids"]) for r in refetch_ok}),
        "refetch_failures": refetch_failures,
        "refetch_mismatch": result["refetch_mismatch"],
        "refetch_has_more": sum(1 for r in refetch_ok if r.get("has_more") is True),
        "refetch_with_window_seq": sum(1 for r in refetch_ok if r.get("window_seq") is not None),
        "refetch_empty_ms": stats(result["refetch_empty_ms"]),
        "refetch_alone_ms": stats(result["refetch_alone_ms"]),
        "problems": result["problems"][:10],
        "problem_count": len(result["problems"]),
        "assistants": args.assistants,
        "assistant_posts": len(result["assistant_posts"]),
        "db_assistant_posts": db_assistant_posts,
        "db_assistant_approvals": db_assistant_approvals,
        "assistant_post_delivery_ms": stats(result["assistant_delivery_ms"]) if result["assistant_delivery_ms"] else None,
        "assistant_lost": result["assistant_lost"],
        "assistant_duplicates": result["assistant_duplicates"],
        "operating_events_missed": result["operating_events_missed"],
        "elapsed_seconds": round(elapsed, 1),
        "within_limits": within,
    }
    bad = is_bad_approval(result, posted, db_messages, db_holds, db_approves, within, refetch_failures)
    if args.assistants:  # 승인은 조교가 했고, 조교 글이 모두 저장됐다(행위자 기록, AC29)
        bad = bad or db_assistant_approvals != approved or db_assistant_posts != len(result["assistant_posts"]) or (
            len(result["assistant_posts"]) != args.assistants * ASSISTANT_POSTS
        )
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        who = f"조교 {args.assistants}명이 나눠" if args.assistants else "교수 1명이 하나씩"
        print(f"승인제: 학생 {n}명이 글 {per_student}개씩 보내고 {who} 승인함: 저장 {posted}개 (DB {db_messages}개), "
              f"승인 {approved}개, 승인하지 않고 둔 글 {result['pending_left']}개")
        print(f"승인 요청 응답: p50 {report['approve_request_ms']['p50']}ms, p95 {report['approve_request_ms']['p95']}ms")
        print(f"승인 뒤 전달(승인 요청을 보낸 때부터 학생 화면이 받을 때까지): p50 {delivery['p50']}ms, p95 {delivery['p95']}ms, "
              f"최대 {delivery['max']}ms (기준 p95 {LIMIT_MS}ms {'이내' if delivery['p95'] <= LIMIT_MS else '초과'})")
        print(f"유실 {result['lost']}건(늦게 닿음 {result['late']}건 포함), 중복 {result['duplicates']}건, "
              f"승인하지 않은 글이 새어 나간 것 {result['leaked']}건 (받아야 할 것 {approved * result['receivers']}건, "
              f"받은 것 {len(result['deliveries'])}건), 어긋난 답 {len(result['problems'])}건")
        for p in report["problems"]:
            print(f"  - {p}")
        print(f"다시 받기(학생 {len(refetched)}명 동시): p50 {refetch['p50']}ms, p95 {refetch['p95']}ms, 최대 {refetch['max']}ms "
              f"(기준 p95 {LIMIT_MS}ms {'이내' if refetch['p95'] <= LIMIT_MS else '초과'}), 크기 최대 {report['refetch_bytes']['max']:.0f}바이트, "
              f"글 {report['refetch_messages']}개, 본인 대기 글 예외 {report['refetch_with_window_seq']}명, "
              f"기대와 다른 목록 {result['refetch_mismatch']}건, 실패 {refetch_failures or 0}")
        if args.assistants:
            ap = report["assistant_post_delivery_ms"] or {}
            print(f"조교 {args.assistants}명: 안내 글 {report['assistant_posts']}개(DB {db_assistant_posts}개), 승인은 조교가 한 것 "
                  f"{db_assistant_approvals}/{approved}개, 학생 화면 전달 p50 {ap.get('p50')}ms, p95 {ap.get('p95')}ms, "
                  f"유실 {result['assistant_lost']}건, 중복 {result['assistant_duplicates']}건, "
                  f"운영 화면(교수·조교)이 못 받은 승인 대기 {result['operating_events_missed']}건")
        print(f"  견줄 값: 글이 없을 때 {len(refetched)}명 동시 p95 {report['refetch_empty_ms']['p95']}ms, "
              f"다 쓴 뒤 한 명만 p50 {report['refetch_alone_ms']['p50']}ms")
    return 1 if bad else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="200명 채팅 측정")
    parser.add_argument("--students", type=int, default=200)
    parser.add_argument("--seconds", type=float, default=60, help="학생들이 글을 쓰는 시간")
    parser.add_argument("--scenario", choices=("class", "limit", "approval"), default="class",
                        help="class: 학생마다 몇 개를 몰림에 섞어(가), limit: 3초마다 끝까지(나), approval: 승인제(다, 007)")
    parser.add_argument("--per-student", type=int, default=3, help="class에서 학생마다 쓰는 글 수")
    parser.add_argument("--seed", type=int, default=4)
    parser.add_argument("--assistants", type=int, default=0, help="approval에서 승인을 나눠 하는 조교 수(007 T022, 기본 0 = 교수가 한다)")
    parser.add_argument("--reconnect", type=int, default=None,
                        help="쓰는 도중 끊었다 다시 붙는 학생 수(기본 N/20, plan 위험 1)")
    parser.add_argument("--json", action="store_true", help="결과를 JSON으로 출력")
    parser.add_argument("--self-check-fail", action="store_true", help=argparse.SUPPRESS)  # 유실을 일부러 만든다(스크립트 점검용)
    # 이전 글의 경계가 내려가지 않는 서버를 흉내 낸다(스크립트 점검용, 무한히 돌지 않고 실패하는지)
    parser.add_argument("--self-check-stuck-older", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.scenario == "approval":
        return main_approval(args)
    n = args.students

    workdir = Path(tempfile.mkdtemp(prefix="load-chat-"))
    db = workdir / "app.db"
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    proc = start_server(port, db)
    try:
        prof = professor(base)
        try:
            setup = setup_class(prof, n)
            started = time.perf_counter()
            reconnect = n // 20 if args.reconnect is None else args.reconnect
            result = asyncio.run(run(base, setup, prof, args.seconds, args.scenario, args.per_student, args.seed,
                                     args.self_check_fail, reconnect, args.self_check_stuck_older))
            elapsed = time.perf_counter() - started
        finally:
            prof.close()
        conn = sqlite3.connect(db)
        db_messages, db_distinct = conn.execute(
            # client_key가 없으면 || 가 NULL이 되어 가짜 중복으로 잡히지 않게 IFNULL을 쓴다(리뷰)
            "SELECT COUNT(*), COUNT(DISTINCT membership_id || ':' || IFNULL(client_key, '')) FROM chat_messages "
            "WHERE session_id = ? AND author_kind = 'student'",
            (setup["sid"],),
        ).fetchone()
        conn.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()

    posted = len(result["posts"])
    refetched = result["refetched"]
    refetch_ok = [r for r in refetched if "failure" not in r]
    refetch_failures: dict[str, int] = {}
    for r in refetched:
        if "failure" in r:
            refetch_failures[r["failure"]] = refetch_failures.get(r["failure"], 0) + 1
    refetch_counts = sorted({r["messages"] for r in refetch_ok})
    receivers = result["receivers"]
    delivery = stats(result["deliveries"])
    refetch = stats([r["ms"] for r in refetch_ok])
    duplicates = result["duplicates"] + (db_messages - db_distinct)
    within = delivery["p95"] <= LIMIT_MS and refetch["p95"] <= LIMIT_MS
    report = {
        "students": n,
        "scenario": args.scenario,
        "seconds": args.seconds,
        "posted": posted,
        "db_messages": db_messages,
        "rate_limited_retries": result["retries"],
        "last_sent_seconds": result["last_sent_seconds"],
        "receivers": receivers,
        "expected_deliveries": posted * receivers,
        "delivered": len(result["deliveries"]),
        "lost": result["lost"],
        "late": result["late"],
        "duplicates": duplicates,
        "reconnect_students": result["reconnect_students"],
        "reconnected": result["reconnected"],
        "reconnect_missed": result["reconnect_missed"],
        "delivery_after_visible_ms": delivery,
        "professor_created_ms": stats(result["created_ms"]),
        "professor_created_missing": result["missing_created"],
        "refetch_ms": refetch,
        "refetch_bytes": stats([r["bytes"] for r in refetch_ok]),
        "refetch_empty_ms": stats(result["refetch_empty_ms"]),  # 글이 없을 때 모두가 한꺼번에(견줄 값)
        "refetch_alone_ms": stats(result["refetch_alone_ms"]),  # 다 쓴 뒤 한 명만 차례로 5번
        "refetch_messages": refetch_counts[0] if len(refetch_counts) == 1 else refetch_counts,
        "refetch_failures": refetch_failures,
        "refetch_mismatch": result["refetch_mismatch"],
        "refetch_has_more": result["refetch_has_more"],
        # 이전 글 더 보기 요청마다. 쓰는 도중(부하 중) 다시 연결한 학생과, 다 쓴 뒤 한 학생이 혼자 차례로 따라간 것을 나눈다
        "older_reconnect_ms": stats(result["older_reconnect_ms"]),
        "reconnect_older_pages": sorted(result["reconnect_older_pages"]),
        "older_alone_ms": stats(result["older_alone_ms"]),
        "older_page_problems": result["older_page_problems"][:10],
        "older_pages_alone": result["older_pages_alone"],
        "older_alone_missed": result["older_alone_missed"],
        "professor_live_ms": stats(result["professor_live_ms"]),  # 견줄 값: 교수 화면 하나의 모든 글
        "professor_live_messages": result["professor_live_messages"],
        "refetch_empty_failures": result["refetch_empty_failures"],
        "problems": result["problems"][:10],
        "problem_count": len(result["problems"]),
        "elapsed_seconds": round(elapsed, 1),
        "within_limits": within,
    }
    bad = is_bad(result, posted, db_messages, duplicates, refetch_failures, refetch_counts, within)
    if args.json:
        print(json.dumps(report, ensure_ascii=False))
    else:
        created = report["professor_created_ms"]
        rb = report["refetch_bytes"]
        print(f"학생 {n}명이 {args.seconds:g}초 동안 글을 씀({args.scenario}): 저장 {posted}개 (DB {db_messages}개, "
              f"제한에 걸려 다시 보냄 {result['retries']}번, 마지막 글은 {result['last_sent_seconds']}초에 보냄)")
        print("  (측정 프로세스 하나가 학생 연결을 모두 맡는다. 받는 쪽이 바빠 지연이 실제보다 클 수 있다)")
        print(f"공개 뒤 전달: p50 {delivery['p50']}ms, p95 {delivery['p95']}ms, 최대 {delivery['max']}ms "
              f"(기준 p95 {LIMIT_MS}ms {'이내' if delivery['p95'] <= LIMIT_MS else '초과'})")
        print(f"유실 {result['lost']}건(늦게 닿음 {result['late']}건 포함), 중복 {duplicates}건 "
              f"(연결을 유지한 학생 {receivers}명, 받아야 할 것 {posted * receivers}건, 받은 것 {len(result['deliveries'])}건), "
              f"어긋난 답 {len(result['problems'])}건")
        print(f"다시 연결(쓰는 도중 끊었다 붙음): 학생 {result['reconnected']}/{result['reconnect_students']}명, "
              f"놓친 글 {result['reconnect_missed']}건 {result['reconnect_problems'] or ''}")
        for p in report["problems"]:
            print(f"  - {p}")
        print(f"교수 화면 chat.created: p50 {created['p50']}ms, p95 {created['p95']}ms, 최대 {created['max']}ms, "
              f"못 받음 {result['missing_created']}건")
        print(f"다시 받기(학생 {len(refetched)}명 동시): p50 {refetch['p50']}ms, p95 {refetch['p95']}ms, 최대 {refetch['max']}ms "
              f"(기준 p95 {LIMIT_MS}ms {'이내' if refetch['p95'] <= LIMIT_MS else '초과'}), 크기 최대 {rb['max']:.0f}바이트, "
              f"글 {report['refetch_messages']}개(더 볼 글 있음 {result['refetch_has_more']}명), "
              f"최근 {RECENT}개와 다른 목록 {result['refetch_mismatch']}건, 실패 {refetch_failures or 0}")
        oa, orc, plive = report["older_alone_ms"], report["older_reconnect_ms"], report["professor_live_ms"]
        print(f"이전 글 더 보기(다 쓴 뒤 한 학생이 끝까지 {result['older_pages_alone']}쪽): p50 {oa['p50']}ms, "
              f"p95 {oa['p95']}ms, 최대 {oa['max']}ms, 놓친 글 {result['older_alone_missed']}건")
        print(f"  쓰는 도중 다시 연결한 학생(쉬지 않고 끝까지, 최악 조건): 요청 {orc['count']}번 p50 {orc['p50']}ms, "
              f"p95 {orc['p95']}ms, 최대 {orc['max']}ms, 쪽 문제 {len(result['older_page_problems'])}건")
        empty, alone = report["refetch_empty_ms"], report["refetch_alone_ms"]
        print(f"  견줄 값: 글이 없을 때 {len(refetched)}명 동시 p95 {empty['p95']}ms(실패 {result['refetch_empty_failures']}건), "
              f"다 쓴 뒤 한 명만 p50 {alone['p50']}ms")
        print(f"  견줄 값: 교수 화면 live(모든 글 {result['professor_live_messages']}개) 한 명씩 p50 {plive['p50']}ms, "
              f"최대 {plive['max']}ms")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
