"""008 T022 필수 회귀(C2): 참여 점수·응답 횟수·오늘의 퀴즈 지정·면제 설정은 공개 경로에 나가지 않는다 (AC33).

점수·응답 횟수·지정·면제 설정이 있는 강좌에서 공개 입력을 전부 골라 파일을 만들어도(`build_files`), 공개 준비 화면(미리보기와 목록)을
읽어도 그 값과 낱말이 없다. 공개 모듈의 소스는 새 열과 참여 모듈을 이름으로도 언급하지 않고, 입력 형식의 필드는 그대로다.
마감한 오늘의 퀴즈 자체는 다른 마감 퀴즈처럼 후보가 될 수 있지만(006 AC11) 지정 표시는 공개물에 없다.
"""

import dataclasses
import json
import re
from pathlib import Path

import pytest
from conftest import ORIGIN
from participation_world import participation, seed
from test_publish_build import collect_inputs
from test_publish_preview import NOW, pub  # noqa: F401  (pub는 fixture)

from app.publish_build import PublishInputs, build_files

APP_DIR = Path(__file__).resolve().parent.parent / "app"
WORDS = ("참여", "오늘의 퀴즈", "면제", "결석", "응답률", "응답 횟수", "is_daily", "absence_exemption")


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
    quiz_selects = [
        line
        for p in sorted(APP_DIR.glob("publish*.py"))
        for line in p.read_text().splitlines()
        if re.search(r"FROM quizzes\b", line)
    ]
    assert quiz_selects and not [line for line in quiz_selects if re.search(r"SELECT\s+\*", line)]
