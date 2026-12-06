"""005 T003: 보호 규칙 `quiz_results.protect`(필수 회귀 C4, AC22, AC24).

입력은 선택지 순서대로의 최종 답 수와 정답 선택지 순서뿐이다. 응답 시각·순위 같은 값은 들어갈 자리가 없다.
결과에는 응답 수가 없고 비율(정수 %)만 있다. 학생 화면에는 응답 인원이 없으므로(plan '화면'), 비율과 칸의 구성만
내보낸다. 보이는 칸이 5명 이상인지 같은 검사는 테스트가 입력의 수로 되짚어 본다.
"""

import dataclasses
import inspect
import random

import pytest

from app.quiz_results import Protected, _band, _other_positions, protect


def shown(result):
    """보이는 칸을 (선택지 순서, %) 목록으로."""
    return [(c.position, c.percent) for c in result.distribution]


# --- 응답 인원 10명 ---------------------------------------------------------------


@pytest.mark.constitution
def test_nine_respondents_get_no_distribution_and_a_band():
    res = protect([9, 0], correct=0)
    assert res.distribution is None and res.other is None
    assert res.correct_percent is None
    assert res.correct_band == 75  # 100% → "75% 이상"


def test_ten_respondents_get_a_distribution():
    res = protect([5, 5], correct=0)
    assert shown(res) == [(0, 50), (1, 50)]
    assert res.other is None
    assert (res.correct_percent, res.correct_band) == (50, None)


def test_no_respondents_get_nothing():
    # 응답이 없으면 정답률이 없다(0/0). 화면 문구는 결과를 그리는 작업에서 정한다(T003 노트)
    res = protect([0, 0, 0], correct=1)
    assert (res.distribution, res.other, res.correct_percent, res.correct_band) == (None, None, None, None)


# --- "기타" ------------------------------------------------------------------------


@pytest.mark.constitution
def test_cells_under_five_go_to_other_and_five_stays():
    # 4명 칸 둘 → "기타" 8명(두 칸), 5명 칸은 그대로
    res = protect([5, 4, 4, 7], correct=0)
    assert shown(res) == [(0, 25), (3, 35)]
    assert (res.other.positions, res.other.percent) == ((1, 2), 40)


@pytest.mark.constitution
def test_a_single_small_cell_pulls_in_the_smallest_other_cell():
    # 4명 한 칸만 "기타"면 그 칸이 복원된다. 남은 칸 중 가장 작은 6명 칸을 더한다
    res = protect([4, 6, 10], correct=2)
    assert shown(res) == [(2, 50)]
    assert (res.other.positions, res.other.percent) == ((0, 1), 50)


def test_ties_pull_in_the_later_cell():
    res = protect([4, 6, 6, 6], correct=0)
    assert shown(res) == [(1, 27), (2, 27)]
    assert res.other.positions == (0, 3)


@pytest.mark.constitution
def test_other_under_five_keeps_pulling_in():
    # 0명 두 칸과 3명 칸: "기타" 3명(세 칸)은 5명 미만이라 가장 작은 남은 칸(6명)을 더한다
    res = protect([0, 0, 3, 6, 11], correct=4)
    assert shown(res) == [(4, 55)]
    assert (res.other.positions, res.other.percent) == ((0, 1, 2, 3), 45)


@pytest.mark.constitution
def test_zero_cells_also_go_to_other():
    res = protect([0, 5, 5, 0], correct=1)
    # "기타"가 0명(두 칸)이라 5명 미만 → 가장 작은 남은 칸(같으면 뒤 순서, 2번)을 더한다
    assert shown(res) == [(1, 50)]
    assert (res.other.positions, res.other.percent) == ((0, 2, 3), 50)


@pytest.mark.constitution
def test_everything_goes_to_other_when_nothing_is_left():
    res = protect([4, 6], correct=1)
    assert res.distribution == ()
    assert (res.other.positions, res.other.percent) == ((0, 1), 100)
    assert (res.correct_percent, res.correct_band) == (None, 50)  # 60% → "50~75%"


def test_no_other_when_every_cell_has_five():
    res = protect([5, 5, 5, 5, 5], correct=2)
    assert res.other is None
    assert [p for _, p in shown(res)] == [20, 20, 20, 20, 20]


# --- 정답률 -------------------------------------------------------------------------


@pytest.mark.constitution
def test_correct_cell_in_other_shows_a_band():
    res = protect([3, 2, 10], correct=0)
    assert res.other.positions == (0, 1)
    assert (res.correct_percent, res.correct_band) == (None, 0)  # 20% → "25% 미만"


def test_correct_cell_shown_gives_a_rounded_percent():
    # 2/3 = 66.67% → 67. 반올림은 .5에서 올린다(7/8 = 87.5% → 88)
    assert protect([10, 5], correct=0).correct_percent == 67
    assert protect([35, 5], correct=0).correct_percent == 88
    assert protect([5, 35], correct=0).correct_percent == 13  # 12.5% → 13


@pytest.mark.parametrize(
    ("correct", "total", "band"),
    [
        (249, 1000, 0),  # 24.9% → "25% 미만"
        (250, 1000, 25),  # 25% → "25~50%"
        (499, 1000, 25),  # 49.9%
        (500, 1000, 50),  # 50% → "50~75%"
        (749, 1000, 50),  # 74.9%
        (750, 1000, 75),  # 75% → "75% 이상"
        (1000, 1000, 75),  # 100%
        (0, 9, 0),  # 0%
    ],
)
def test_band_edges(correct, total, band):
    # 경계는 반올림 전의 정확한 비율로 나눈다(24.9%가 25%로 올라가 "25~50%"가 되지 않는다)
    assert _band(correct, total) == band


@pytest.mark.constitution
def test_band_is_used_below_ten_respondents_even_when_the_correct_cell_is_large():
    res = protect([3, 6], correct=1)
    assert (res.correct_percent, res.correct_band) == (None, 50)  # 66.7% → "50~75%"


# --- 무작위 표(C4 필수 회귀) --------------------------------------------------------------


@pytest.mark.constitution
def test_random_tables_never_reveal_a_small_cell():
    rng = random.Random(20261206)
    for _ in range(5000):
        n = rng.randint(2, 5)
        total = rng.randint(0, 200)
        counts = [0] * n
        for _ in range(total):
            counts[rng.choices(range(n), weights=[1, 2, 3, 5, 8][:n])[0]] += 1
        correct = rng.randrange(n)
        res = protect(counts, correct=correct)

        if total < 10:
            assert res.distribution is None and res.other is None and res.correct_percent is None
            assert (res.correct_band is None) == (total == 0)
            continue

        visible = [c.position for c in res.distribution]
        other = list(res.other.positions) if res.other else []
        # 모든 선택지가 보이는 칸이나 "기타" 중 한 곳에만 있다
        assert sorted(visible + other) == list(range(n))
        # 보이는 칸은 모두 5명 이상
        assert all(counts[p] >= 5 for p in visible)
        # "기타"는 있으면 5명 이상이고 두 칸 이상의 합. 응답 인원 − 보이는 칸의 합 = "기타"
        if other:
            other_sum = sum(counts[p] for p in other)
            assert len(other) >= 2 and other_sum >= 5
            assert total - sum(counts[p] for p in visible) == other_sum
        # 정답 칸이 "기타"면 구간, 아니면 정수 %
        if correct in other:
            assert res.correct_percent is None and res.correct_band in (0, 25, 50, 75)
        else:
            assert res.correct_band is None and 0 <= res.correct_percent <= 100


# --- 내보내는 값의 모양 ------------------------------------------------------------------


@pytest.mark.constitution
def test_protect_takes_only_counts_and_the_correct_position():
    assert list(inspect.signature(protect).parameters) == ["counts", "correct"]


@pytest.mark.constitution
def test_result_has_no_room_for_counts_times_or_ranks():
    names = {f.name for f in dataclasses.fields(Protected)}
    assert names == {"distribution", "other", "correct_percent", "correct_band"}
    res = protect([5, 4, 4, 7], correct=0)
    assert {f.name for f in dataclasses.fields(res.distribution[0])} == {"position", "percent"}
    assert {f.name for f in dataclasses.fields(res.other)} == {"positions", "percent"}


def test_other_cells_are_listed_in_choice_order():
    # 선택지가 많아도 "기타"의 칸은 선택지 순서다(집합의 순서에 기대지 않는다)
    assert protect([5, 1, 5, 5, 5, 5, 5, 5, 4, 5], correct=0).other.positions == (1, 8)


def test_merging_stops_when_every_cell_is_in_other():
    assert _other_positions([1, 2]) == {0, 1}


@pytest.mark.parametrize(("counts", "correct"), [([5], 0), ([5, 5], 2), ([5, 5], -1), ([5, -1], 0)])
def test_protect_rejects_impossible_input(counts, correct):
    with pytest.raises(ValueError):
        protect(counts, correct=correct)
