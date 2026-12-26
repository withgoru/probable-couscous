"""008 필수 회귀(T013~T017, T022, T023)가 함께 쓰는 시드. 시험 파일이 아니라 도구다(`attendance_world.py`와 같은 자리).

`seed`는 참여 점수와 응답 횟수가 0이 아닌 강좌를 만든다:
- 학생 셋(학번 `20240001`~`3`, 이름 `학생1씨`~`3씨`), 닉네임은 입장할 때 정해진다.
- 1회차: 오늘의 퀴즈(객관식)를 지정하고 열어 학생 1·2가 답한 뒤 마감하고 끝낸다. 출석은 학생 1·2(수기).
- 2회차: 오늘의 퀴즈(단답)를 지정하고 열어 학생 3이 비밀 글로 답한 뒤 마감하고 끝낸다. 출석은 학생 1(수기).
- 3회차: 수업 중(채팅 시험이 쓴다).
`chat_noise`는 3회차에 채팅 활동을 쌓는다: 학생·교수·조교 글, 숨김·복원, 승인제 전환·승인·보류, 금칙어 차단.
"""

from types import SimpleNamespace

from assistant_world import assistant_client, seed_assistant
from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_attendance_open import roster_ids
from test_attendance_table import change
from test_chat_approval import moderate as approval_moderate
from test_chat_approval import set_mode
from test_chat_filter import add as add_word
from test_chat_post import post
from test_quiz_answer import answer
from test_quiz_manage import CHOICE, SHORT, create, made
from test_quiz_run import run

EMAILS = ("s1@x.kr", "s2@x.kr", "s3@x.kr")
SECRET_TEXT = "비밀단답응답글"
BANNED = "금칙비밀낱말"


def designate(prof, cid, sid, qid, value=True):
    res = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/quizzes/{qid}/daily", json={"daily": value}, headers=ORIGIN)
    assert res.status_code == 200, res.text
    return res


def seed(world, name="참여 강좌", owner="kim"):
    prof, cid = make_classroom(world, owner=owner, name=name)
    kids = {
        email: entered_student(world, prof, cid, email, no=f"2024000{n}", name=f"학생{n}씨")
        for n, email in enumerate(EMAILS, start=1)
    }
    ids = roster_ids(prof, cid)
    first, second, third = (make_session(prof, cid, f"{n}회차") for n in (1, 2, 3))

    choice = made(create(
        prof, cid, first, {**CHOICE, "prompt": "문제비밀문장", "choices": ["선택비밀가", "선택비밀나", "선택비밀다"], "correct": 1}
    ))
    designate(prof, cid, first, choice["id"])
    assert act(prof, cid, first, "start").status_code == 200
    for email in EMAILS[:2]:
        assert change(prof, cid, first, ids[email], "present").status_code == 200
    assert run(prof, cid, first, choice["id"], "open").status_code == 200
    for n, email in enumerate(EMAILS[:2]):
        assert answer(kids[email], cid, first, choice["id"], choice_id=choice["choices"][n]["id"]).status_code == 201
    assert run(prof, cid, first, choice["id"], "close").status_code == 200
    assert act(prof, cid, first, "end").status_code == 200

    short = made(create(prof, cid, second, SHORT))
    designate(prof, cid, second, short["id"])
    assert act(prof, cid, second, "start").status_code == 200
    assert change(prof, cid, second, ids[EMAILS[0]], "present").status_code == 200
    assert run(prof, cid, second, short["id"], "open").status_code == 200
    assert answer(kids[EMAILS[2]], cid, second, short["id"], text=SECRET_TEXT).status_code == 201
    assert run(prof, cid, second, short["id"], "close").status_code == 200
    assert act(prof, cid, second, "end").status_code == 200

    assert act(prof, cid, third, "start").status_code == 200
    with world.db() as db:
        nicknames = [r[0] for r in db.execute("SELECT nickname FROM memberships WHERE classroom_id = ? ORDER BY id", (cid,))]
    return SimpleNamespace(
        prof=prof, cid=cid, kids=kids, ids=ids, sessions=(first, second, third), live=third,
        quizzes=(choice, short), nicknames=nicknames, secret_text=SECRET_TEXT,
    )


def participation(w, client=None):
    res = (client or w.prof).get(f"/api/classrooms/{w.cid}/participation")
    assert res.status_code == 200, res.text
    return res.json()


def stable(body):
    """`server_now`만 시계에 따라 달라지므로 뺀다."""
    return {k: v for k, v in body.items() if k != "server_now"}


def csv_bytes(w, client=None):
    res = (client or w.prof).get(f"/api/classrooms/{w.cid}/participation.csv")
    assert res.status_code == 200, res.text
    return res.content


def chat_counts(world):
    tables = ("chat_messages", "chat_moderation", "chat_listing", "chat_filter_words")
    with world.db() as db:
        return {t: db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in tables}


def chat_noise(world, w, tag="a"):
    """수업 중인 3회차에 채팅 활동을 쌓는다. 조교 글까지 포함한다."""
    prof, cid, sid = w.prof, w.cid, w.live
    _aid, token = seed_assistant(world, cid, name=f"조교{tag}")
    ta = assistant_client(world, cid, token)

    def step():
        world.clock.advance(seconds=4)  # 글 사이 제한(3초)

    for n, student in enumerate(w.kids.values()):
        assert post(student, cid, sid, f"{tag}-학생글{n}", key=f"{tag}-s{n}").status_code == 201
        step()
    assert post(prof, cid, sid, f"{tag}-교수글", key=f"{tag}-p").status_code == 201
    step()
    assert post(ta, cid, sid, f"{tag}-조교글", key=f"{tag}-t", headers={}).status_code == 201
    step()
    with world.db() as db:
        first = db.execute("SELECT id FROM chat_messages WHERE body = ?", (f"{tag}-학생글0",)).fetchone()[0]
    assert approval_moderate(prof, cid, sid, first, "hide").status_code == 200
    assert approval_moderate(prof, cid, sid, first, "restore").status_code == 200
    set_mode(prof, cid, sid, "approval")
    student = next(iter(w.kids.values()))
    held = post(student, cid, sid, f"{tag}-승인대기", key=f"{tag}-h")
    assert held.status_code == 201, held.text
    step()
    with world.db() as db:
        pending = db.execute("SELECT id FROM chat_messages WHERE body = ?", (f"{tag}-승인대기",)).fetchone()[0]
    assert approval_moderate(prof, cid, sid, pending, "approve").status_code == 200
    held_again = post(student, cid, sid, f"{tag}-또대기", key=f"{tag}-h2")
    assert held_again.status_code == 201
    step()
    set_mode(prof, cid, sid, "free")
    assert add_word(prof, cid, f"{BANNED}{tag}").status_code == 201
    blocked = post(student, cid, sid, f"{BANNED}{tag} 포함", key=f"{tag}-b")
    assert blocked.status_code in (400, 422), blocked.text
