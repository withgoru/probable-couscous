"""012 T006: `classroom.json` 매니페스트와 기본 폴더 규칙 파서 시험(AC5, AC6)."""

from __future__ import annotations

import json

import pytest

from app.slidev_source_inspect import (
    ManifestError,
    discover_sessions,
    parse_manifest,
    plan_from_repo_files,
    safe_rel_path,
)


def test_parse_manifest_preserves_order_title_artifact_and_exclusions():
    raw = json.dumps(
        {
            "version": 1,
            "sessions": [
                {"key": "02-api", "title": "API 설계", "artifact": "decks/api.zip", "order": 2},
                {"key": "01-intro", "title": "소개", "artifact": "deck-01-intro.zip", "order": 1},
                {"key": "03-draft", "title": "초안", "artifact": "deck-03-draft.zip", "exclude": True},
                {"key": "04-skip", "title": "제외됨", "artifact": "deck-04-skip.zip"},
            ],
            "exclude": ["04-skip"],
        }
    ).encode("utf-8")

    plan = parse_manifest(raw)
    assert plan.used_manifest is True
    assert [e.source_key for e in plan.entries] == ["01-intro", "02-api"]
    assert [e.title for e in plan.entries] == ["소개", "API 설계"]
    assert [e.artifact for e in plan.entries] == ["deck-01-intro.zip", "decks/api.zip"]
    assert set(plan.excluded_keys) == {"03-draft", "04-skip"}


def test_manifest_takes_priority_over_folder_rules():
    files = {
        "classroom.json": json.dumps(
            {"version": 1, "sessions": [{"key": "week-a", "title": "매니페스트 회차", "artifact": "custom.zip"}]}
        ).encode("utf-8"),
        "sessions/01-ignored/slides.md": b"# ignored",
    }
    plan = plan_from_repo_files(files)
    assert plan.used_manifest is True
    assert [e.source_key for e in plan.entries] == ["week-a"]
    assert plan.entries[0].artifact == "custom.zip"


def test_default_folder_rule_sorts_numerically():
    paths = [
        "README.md",
        "sessions/10-final/slides.md",
        "sessions/02-basics/slides.md",
        "sessions/1-intro/slides.md",
        "sessions/02-basics/assets/img.png",
        "sessions/notes/slides.md",  # 번호 접두 없음 → 무시
    ]
    plan = discover_sessions(paths)
    assert plan.used_manifest is False
    assert [e.source_key for e in plan.entries] == ["1-intro", "02-basics", "10-final"]
    assert [e.artifact for e in plan.entries] == [
        "deck-1-intro.zip",
        "deck-02-basics.zip",
        "deck-10-final.zip",
    ]
    assert [e.title for e in plan.entries] == ["intro", "basics", "final"]


@pytest.mark.parametrize(
    "bad_path",
    [
        "../evil.zip",
        "decks/../../evil.zip",
        "/abs/deck.zip",
        "C:/win/deck.zip",
        "a\\b.zip",
        "decks/./a.zip",
        "bad\x00.zip",
    ],
)
def test_safe_rel_path_rejects_traversal_and_absolute(bad_path):
    assert safe_rel_path(bad_path) is None


@pytest.mark.parametrize(
    "bad_payload,expected_path_part",
    [
        (b"{not json", "classroom.json"),
        (b"[]", "classroom.json"),
        (json.dumps({"version": 2, "sessions": []}).encode(), "version"),
        (json.dumps({"version": 1}).encode(), "sessions"),
        (json.dumps({"sessions": [{"key": "../bad", "artifact": "a.zip"}]}).encode(), "key"),
        (json.dumps({"sessions": [{"key": "a/b", "artifact": "a.zip"}]}).encode(), "key"),
        (
            json.dumps({"sessions": [{"key": "01-a", "artifact": "a.zip"}, {"key": "01-a", "artifact": "b.zip"}]}).encode(),
            "key",
        ),
        (json.dumps({"sessions": [{"key": "01-a", "artifact": "../escape.zip"}]}).encode(), "artifact"),
        (json.dumps({"sessions": [{"key": "01-a", "artifact": "/etc/passwd.zip"}]}).encode(), "artifact"),
        (json.dumps({"sessions": [{"key": "01-a", "artifact": "deck.txt"}]}).encode(), "artifact"),
        (json.dumps({"sessions": [{"key": "01-a", "path": "../../secret.md"}]}).encode(), "path"),
        (json.dumps({"sessions": [{"key": "01-a", "order": "1"}]}).encode(), "order"),
        (json.dumps({"sessions": [{"key": "01-a", "exclude": "yes"}]}).encode(), "exclude"),
        (json.dumps({"sessions": [], "exclude": ["../bad"]}).encode(), "exclude"),
    ],
)
def test_parse_manifest_rejects_invalid_schema_with_path_and_reason(bad_payload, expected_path_part):
    with pytest.raises(ManifestError) as exc_info:
        parse_manifest(bad_payload)
    assert expected_path_part in exc_info.value.path
    assert exc_info.value.reason


def test_discover_sessions_rejects_duplicate_key():
    with pytest.raises(ManifestError, match="중복"):
        discover_sessions(["sessions/01-intro/slides.md", "sessions/01-intro/slides.md"])


def test_trailing_newline_is_rejected_in_key_and_folder_rule():
    with pytest.raises(ManifestError):
        parse_manifest(json.dumps({"sessions": [{"key": "01-intro\n", "artifact": "a.zip"}]}).encode())
    plan = discover_sessions(["sessions/01-intro/slides.md\n"])
    assert plan.entries == ()


def test_discover_sessions_tiebreaks_by_source_key():
    plan = discover_sessions(["sessions/01-a/slides.md", "sessions/1-a/slides.md"])
    assert [e.source_key for e in plan.entries] == ["01-a", "1-a"]
