"""008 T022 필수 회귀(C2): 참여 점수·응답 횟수·오늘의 퀴즈 지정·면제 설정은 공개 경로에 나가지 않는다 (AC33).

점수·응답 횟수·지정·면제 설정이 있는 강좌에서 공개 입력을 전부 골라 파일을 만들어도(`build_files`), 공개 준비 화면(미리보기와 목록)을
읽어도 그 값과 낱말이 없다. 공개 모듈의 소스는 새 열과 참여 모듈을 이름으로도 언급하지 않고, 입력 형식의 필드는 그대로다.
마감한 오늘의 퀴즈 자체는 다른 마감 퀴즈처럼 후보가 될 수 있지만(006 AC11) 지정 표시는 공개물에 없다.
"""

import ast
import dataclasses
import json
import re
from pathlib import Path

import pytest
from conftest import ORIGIN
from participation_world import designate, participation, seed
from test_publish_build import collect_inputs
from test_publish_preview import NOW, pub  # noqa: F401  (pub는 fixture)
from test_quiz_answer import answer
from test_quiz_manage import SHORT, create, made
from test_quiz_run import run

from app.publish_build import PublishInputs, build_files

APP_DIR = Path(__file__).resolve().parent.parent / "app"
WORDS = ("참여", "오늘의 퀴즈", "면제", "결석", "응답률", "응답 횟수", "is_daily", "absence_exemption", "exemption_limit", "daily_rate", "daily_answered")


def seeded_publishing_classroom(pub):  # noqa: F811
    w = seed(pub)
    res = w.prof.put(f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": 0}, headers=ORIGIN)
    assert res.status_code == 200
    with pub.db() as db:
        db.execute(
            "INSERT INTO publish_links(classroom_id, kind, installation_id, repo_id, repo_name, created_at) "
            "VALUES (?, 'connect', 777, 4242, 'owner/repo', ?)",
            (w.cid, NOW),
        )
        db.commit()
    return w


def values_that_must_not_leak(w):
    body = participation(w)
    scores = {s["score"] for s in body["students"] if s["score"] is not None}
    rates = {s["daily_rate"] for s in body["students"] if s["daily_rate"] is not None}
    assert {"66.7", "33.3"} <= scores and rates  # 시험이 헛돌지 않게: 소수 점수와 응답률이 실제로 있다
    return sorted(s for s in scores | rates if "." in s)


@pytest.mark.constitution
def test_no_participation_value_or_word_reaches_any_published_file(pub):  # noqa: F811
    w = seeded_publishing_classroom(pub)
    leaks = values_that_must_not_leak(w)
    with pub.db() as db:
        built = 0
        for sid in w.sessions[:2]:  # 끝난 회차: 오늘의 퀴즈(마감)가 후보로 들어간다
            files = build_files(collect_inputs(db, w.cid, sid))
            text = "\n".join(f.path + "\0" + f.data.decode("utf-8", "replace") for f in files)
            assert "퀴즈" in text  # 마감한 오늘의 퀴즈는 보통 퀴즈로 후보가 된다(지정 표시만 없다)
            for word in (*WORDS, *leaks):
                assert word not in text, (sid, word)
            built += 1
        assert built == 2


@pytest.mark.constitution
def test_the_publish_screens_show_no_participation_values_either(pub):  # noqa: F811
    w = seeded_publishing_classroom(pub)
    leaks = values_that_must_not_leak(w)
    screens = {
        "list": pub_get(w, f"/api/classrooms/{w.cid}/publish"),
        "records": pub_get(w, f"/api/classrooms/{w.cid}/publish/records"),
    }
    for sid in w.sessions[:2]:
        screens[f"preview {sid}"] = pub_get(w, f"/api/classrooms/{w.cid}/sessions/{sid}/publish/preview")
    for name, res in screens.items():
        assert res.status_code == 200, (name, res.text)
        text = json.dumps(res.json(), ensure_ascii=False)
        for word in (*WORDS, *leaks):
            assert word not in text, (name, word)
        assert '"daily"' not in text, name


def pub_get(w, url):
    return w.prof.get(url)


def published_outputs(pub, w):  # noqa: F811
    """끝난 두 회차의 공개 파일과 공개 화면 응답 전부."""
    with pub.db() as db:
        files = [
            (f.path, f.data) for sid in w.sessions[:2] for f in build_files(collect_inputs(db, w.cid, sid))
        ]
    urls = [f"/api/classrooms/{w.cid}/publish", f"/api/classrooms/{w.cid}/publish/records"]
    urls += [f"/api/classrooms/{w.cid}/sessions/{sid}/publish/preview" for sid in w.sessions[:2]]
    screens = {url: pub_get(w, url).json() for url in urls}
    return files, screens


@pytest.mark.constitution
def test_changing_participation_values_changes_nothing_that_is_published(pub):  # noqa: F811
    """정수 응답률(50)이나 면제 횟수(0)는 날짜·번호에도 흔해 글자로 찾으면 오탐이 난다. 값을 바꿔도 공개물이 그대로인지 본다."""
    w = seeded_publishing_classroom(pub)

    def values():
        body = participation(w)
        return body["exemption_limit"], [(s["score"], s["daily_rate"]) for s in body["students"]]

    before_values, before = values(), published_outputs(pub, w)
    res = w.prof.put(f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": 97}, headers=ORIGIN)
    assert res.status_code == 200
    # 열린 퀴즈의 지정은 못 바꾼다. 수업 중인 3회차에서 오늘의 퀴즈를 하나 더 열고 답해 응답률을 바꾼다
    quiz = made(create(w.prof, w.cid, w.live, SHORT))
    designate(w.prof, w.cid, w.live, quiz["id"])
    assert run(w.prof, w.cid, w.live, quiz["id"], "open").status_code == 200
    assert answer(next(iter(w.kids.values())), w.cid, w.live, quiz["id"], text="답").status_code == 201
    assert run(w.prof, w.cid, w.live, quiz["id"], "close").status_code == 200
    after_values = values()
    assert after_values[0] != before_values[0]
    assert [r for _, r in after_values[1]] != [r for _, r in before_values[1]]  # 시험이 헛돌지 않게
    assert published_outputs(pub, w) == before


@pytest.mark.constitution
def test_the_publish_modules_and_input_shape_do_not_know_the_participation_data():
    offenders = [
        (p.name, word)
        for p in sorted(APP_DIR.glob("publish*.py"))
        for word in ("is_daily", "absence_exemption_limit", "participation", "quiz_daily")
        if word in p.read_text()
    ]
    assert offenders == [] and len(list(APP_DIR.glob("publish*.py"))) >= 10
    assert {f.name for f in dataclasses.fields(PublishInputs)} == {
        "folder", "title", "started_at", "items", "quizzes", "deck_files", "pdf", "deck_base",
    }
    # 공개 모듈이 읽는 퀴즈 열은 명시한 목록이다: 새 열이 `SELECT *`로 따라 들어갈 길이 없다
    quiz_selects = [sql for p in sorted(APP_DIR.glob("publish*.py")) for sql in quiz_queries(p.read_text())]
    assert quiz_selects and not [sql for sql in quiz_selects if STAR.search(sql)]


STAR = re.compile(r"SELECT\s+(?:DISTINCT\s+)?(?:\w+\.)?\*", re.IGNORECASE)


def quiz_queries(source):
    """소스의 글 상수 가운데 quizzes를 읽는 것. 줄을 나눠 이어 붙인 글은 한 상수가 되고, 줄바꿈은 `\\s`가 받는다."""
    return [
        node.value
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
        and re.search(r"\b(?:FROM|JOIN)\s+quizzes\b", node.value, re.IGNORECASE)
    ]


def test_the_star_check_sees_queries_split_over_lines():
    for source in ('q = """SELECT *\nFROM quizzes"""', 'q = ("SELECT q.* "\n     "FROM\\n quizzes q")'):
        assert [sql for sql in quiz_queries(source) if STAR.search(sql)], source
