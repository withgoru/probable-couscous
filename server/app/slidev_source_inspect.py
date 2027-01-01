"""Slidev 저장소 산출물 매니페스트·폴더 규칙·2중 zip 검증·노트 유출 차단(012 T006~T007, AC5~AC6, AC10~AC11).

외부 의존성 없이 표준 라이브러리(`hashlib`, `io`, `json`, `re`, `stat`, `zipfile`)와
기존 `deck_store`·`publish_deck`의 검증·노트 스캔 패턴만 재사용한다(C2, C3, C17).
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile
import zlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Literal

from app.deck_store import META_NAME, SENTINEL, DeckError, _is_symlink, _member_path, _parse_meta
from app.publish_deck import _NOTE_HTML, _Notes

MANIFEST_NAME = "classroom.json"
BLOCKED_NOTES = "발표자 노트가 포함된 묶음은 가져올 수 없습니다. 노트를 제외한 수업용 묶음으로 다시 빌드해 주세요."
BAD_ZIP = "슬라이드 묶음 zip 파일을 읽을 수 없습니다."
MISSING_DECK_FILES = "수업용 묶음에 필요한 파일(index.html, classroom-deck.json)이 없습니다."
MISSING_SENTINEL = "수업용 묶음 형식이 아닙니다. slides-template의 build:classroom으로 빌드해 주세요."

MAX_ZIP_BYTES = 100 * 1024 * 1024  # 단일 zip 100MB
MAX_UNZIPPED_BYTES = 300 * 1024 * 1024  # 압축 해제 총 300MB
MAX_FILES = 5000  # 파일 5,000개
MAX_COMPRESSION_RATIO = 100.0  # 압축 폭탄 방지(1MB 이상 파일에 적용)
RATIO_CHECK_MIN_BYTES = 1024 * 1024
INDEX_MAX_BYTES = 4 * 1024 * 1024
READ_CHUNK = 64 * 1024

TEXT_SCAN_SUFFIXES = (".html", ".js", ".mjs", ".cjs", ".json")

_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\Z")
_FOLDER_RE = re.compile(r"^sessions/([0-9]+)-([^/]+)/slides\.md\Z")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


class ManifestError(ValueError):
    """`classroom.json` 또는 폴더 규칙이 잘못됐다."""

    def __init__(self, path: str, reason: str) -> None:
        self.path = path
        self.reason = reason
        super().__init__(f"{path}: {reason}")


class ZipSafetyError(ValueError):
    """zip 구조나 크기·압축비 한도 위반."""

    def __init__(self, reason_code: str, message: str) -> None:
        self.reason_code = reason_code
        super().__init__(message)


@dataclass(frozen=True)
class SourceEntry:
    source_key: str
    title: str
    artifact: str
    source_path: str | None = None
    order: int = 0


@dataclass(frozen=True)
class SourcePlan:
    entries: tuple[SourceEntry, ...]
    excluded_keys: tuple[str, ...] = ()
    used_manifest: bool = False


@dataclass(frozen=True)
class DeckInspection:
    status: Literal["ok", "blocked_notes", "blocked_invalid"]
    reason_code: str | None = None
    message: str | None = None
    slide_count: int | None = None
    content_hash: str | None = None
    file_count: int = 0
    unzipped_bytes: int = 0


@dataclass(frozen=True)
class ArtifactInspection:
    plan: SourcePlan
    results: dict[str, DeckInspection] = field(default_factory=dict)


def safe_rel_path(raw: str) -> PurePosixPath | None:
    """경로 순회(`..`)·절대 경로·드라이브 문자·역슬래시·제어 문자를 모두 거절한다."""
    if not isinstance(raw, str) or not raw:
        return None
    if "\\" in raw or raw.startswith("/") or (len(raw) > 1 and raw[1] == ":"):
        return None
    if _CONTROL_RE.search(raw):
        return None
    if any(part in ("", ".", "..") for part in raw.split("/")):
        return None
    path = PurePosixPath(raw)
    if not path.parts:
        return None
    return path


def _valid_source_key(key: object) -> str | None:
    if not isinstance(key, str):
        return None
    if not _KEY_RE.match(key) or ".." in key:
        return None
    return key


def parse_manifest(raw: bytes | str) -> SourcePlan:
    """저장소 루트 `classroom.json`을 파싱·검증한다(AC6)."""
    try:
        text = raw.decode("utf-8") if isinstance(raw, bytes) else raw
        data = json.loads(text)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ManifestError(MANIFEST_NAME, "올바른 JSON 형식이 아닙니다.") from None

    if not isinstance(data, dict):
        raise ManifestError(MANIFEST_NAME, "최상위 값은 JSON 객체여야 합니다.")

    if "version" in data:
        version = data["version"]
        if isinstance(version, bool) or version != 1:
            raise ManifestError(f"{MANIFEST_NAME}.version", "지원하지 않는 매니페스트 버전입니다(1만 지원).")

    raw_sessions = data.get("sessions")
    if not isinstance(raw_sessions, list):
        raise ManifestError(f"{MANIFEST_NAME}.sessions", "sessions 배열이 필요합니다.")

    global_exclude: set[str] = set()
    raw_exclude = data.get("exclude", [])
    if not isinstance(raw_exclude, list):
        raise ManifestError(f"{MANIFEST_NAME}.exclude", "exclude는 문자열 배열이어야 합니다.")
    for idx, item in enumerate(raw_exclude):
        key = _valid_source_key(item)
        if key is None:
            raise ManifestError(f"{MANIFEST_NAME}.exclude[{idx}]", "올바르지 않은 회차 키입니다.")
        global_exclude.add(key)

    seen_keys: set[str] = set()
    entries: list[tuple[int, int, SourceEntry]] = []
    excluded: list[str] = []

    for idx, item in enumerate(raw_sessions):
        item_path = f"{MANIFEST_NAME}.sessions[{idx}]"
        if not isinstance(item, dict):
            raise ManifestError(item_path, "회차 항목은 객체여야 합니다.")

        key = _valid_source_key(item.get("key"))
        if key is None:
            raise ManifestError(f"{item_path}.key", "올바르지 않은 회차 키입니다.")
        if key in seen_keys:
            raise ManifestError(f"{item_path}.key", f"중복된 회차 키입니다: {key}")
        seen_keys.add(key)

        raw_order = item.get("order", idx)
        if isinstance(raw_order, bool) or not isinstance(raw_order, int):
            raise ManifestError(f"{item_path}.order", "order는 정수여야 합니다.")

        raw_title = item.get("title", key)
        if not isinstance(raw_title, str) or not raw_title.strip():
            raise ManifestError(f"{item_path}.title", "title은 비어 있지 않은 문자열이어야 합니다.")
        title = raw_title.strip()

        raw_artifact = item.get("artifact", f"deck-{key}.zip")
        artifact_path = safe_rel_path(raw_artifact) if isinstance(raw_artifact, str) else None
        if artifact_path is None or artifact_path.suffix.lower() != ".zip":
            raise ManifestError(f"{item_path}.artifact", "artifact는 안전한 상대 .zip 경로여야 합니다.")

        source_path: str | None = None
        if "path" in item and item["path"] is not None:
            p = safe_rel_path(item["path"]) if isinstance(item["path"], str) else None
            if p is None:
                raise ManifestError(f"{item_path}.path", "path는 안전한 상대 경로여야 합니다.")
            source_path = p.as_posix()

        item_exclude = item.get("exclude", False)
        if not isinstance(item_exclude, bool):
            raise ManifestError(f"{item_path}.exclude", "exclude는 불리언이어야 합니다.")

        if item_exclude or key in global_exclude:
            excluded.append(key)
            continue

        entries.append(
            (
                raw_order,
                idx,
                SourceEntry(
                    source_key=key,
                    title=title,
                    artifact=artifact_path.as_posix(),
                    source_path=source_path,
                    order=raw_order,
                ),
            )
        )

    entries.sort(key=lambda t: (t[0], t[1]))
    ordered = tuple(t[2] for t in entries)
    for k in sorted(global_exclude):
        if k not in excluded:
            excluded.append(k)
    return SourcePlan(entries=ordered, excluded_keys=tuple(excluded), used_manifest=True)


def discover_sessions(paths: Iterable[str]) -> SourcePlan:
    """`classroom.json`이 없을 때 `sessions/NN-slug/slides.md` 번호 순으로 회차를 찾는다(AC6)."""
    found: list[tuple[int, str, SourceEntry]] = []
    seen_keys: set[str] = set()

    for raw in paths:
        if not isinstance(raw, str):
            continue
        match = _FOLDER_RE.match(raw)
        if not match:
            continue
        rel = safe_rel_path(raw)
        if rel is None:
            raise ManifestError(raw, "안전하지 않은 경로입니다.")
        number_str, slug = match.group(1), match.group(2)
        key = f"{number_str}-{slug}"
        if _valid_source_key(key) is None:
            raise ManifestError(raw, f"올바르지 않은 회차 키입니다: {key}")
        if key in seen_keys:
            raise ManifestError(raw, f"중복된 회차 키입니다: {key}")
        seen_keys.add(key)
        order = int(number_str)
        title = slug.replace("-", " ").replace("_", " ").strip() or key
        found.append(
            (
                order,
                slug,
                SourceEntry(
                    source_key=key,
                    title=title,
                    artifact=f"deck-{key}.zip",
                    source_path=rel.as_posix(),
                    order=order,
                ),
            )
        )

    found.sort(key=lambda t: (t[0], t[1], t[2].source_key))
    return SourcePlan(entries=tuple(t[2] for t in found), used_manifest=False)


def plan_from_repo_files(files: Mapping[str, bytes]) -> SourcePlan:
    """루트 `classroom.json`이 있으면 우선 파싱하고, 없으면 기본 폴더 규칙을 적용한다."""
    if MANIFEST_NAME in files:
        return parse_manifest(files[MANIFEST_NAME])
    return discover_sessions(files.keys())


def _check_ratio(uncompressed: int, compressed: int, max_ratio: float) -> None:
    if uncompressed < RATIO_CHECK_MIN_BYTES:
        return
    if compressed <= 0 or (uncompressed / compressed) > max_ratio:
        raise ZipSafetyError("compression_ratio", "압축 비율이 안전 한도를 초과했습니다.")


def validate_zip_file(
    zf: zipfile.ZipFile,
    *,
    max_zip_bytes: int = MAX_ZIP_BYTES,
    max_unzipped_bytes: int = MAX_UNZIPPED_BYTES,
    max_files: int = MAX_FILES,
    max_ratio: float = MAX_COMPRESSION_RATIO,
    declared_zip_bytes: int | None = None,
) -> list[tuple[zipfile.ZipInfo, PurePosixPath]]:
    """zip의 경로 순회·심볼릭 링크·중복 엔트리·파일 수·총 용량·압축비를 검사한다."""
    if declared_zip_bytes is not None and declared_zip_bytes > max_zip_bytes:
        raise ZipSafetyError("too_large", "zip 파일 크기가 한도를 초과했습니다.")

    infos = zf.infolist()
    members: list[tuple[zipfile.ZipInfo, PurePosixPath]] = []
    seen_paths: set[str] = set()
    file_count = 0
    total_size = 0

    for info in infos:
        rel = _member_path(info)
        if (
            rel is None
            or not rel.parts
            or _CONTROL_RE.search(info.filename)
            or any(part in ("", ".", "..") for part in info.filename.rstrip("/").split("/"))
        ):
            raise ZipSafetyError("path_traversal", f"안전하지 않은 zip 경로가 포함되어 있습니다: {info.filename}")
        if _is_symlink(info):
            raise ZipSafetyError("symlink", f"심볼릭 링크가 포함된 zip은 허용되지 않습니다: {info.filename}")
        if info.is_dir():
            continue
        norm = rel.as_posix()
        if norm in seen_paths:
            raise ZipSafetyError("duplicate_entry", f"중복된 zip 엔트리가 포함되어 있습니다: {norm}")
        seen_paths.add(norm)
        file_count += 1
        if file_count > max_files:
            raise ZipSafetyError("too_many_files", "zip 안의 파일 수가 한도를 초과했습니다.")
        _check_ratio(info.file_size, info.compress_size, max_ratio)
        total_size += info.file_size
        if total_size > max_unzipped_bytes:
            raise ZipSafetyError("too_large", "압축 해제 크기가 한도를 초과했습니다.")
        members.append((info, rel))

    if declared_zip_bytes is not None and declared_zip_bytes >= 0 and total_size >= RATIO_CHECK_MIN_BYTES:
        _check_ratio(total_size, declared_zip_bytes, max_ratio)

    return members


def _read_member_bounded(
    zf: zipfile.ZipFile,
    info: zipfile.ZipInfo,
    budget: list[int],
    *,
    max_ratio: float = MAX_COMPRESSION_RATIO,
    max_single_bytes: int | None = None,
) -> bytes:
    """선언된 크기를 믿지 않고 실제로 읽은 바이트를 세며 안전 한도를 지킨다."""
    out = bytearray()
    with zf.open(info) as src:
        while chunk := src.read(READ_CHUNK):
            budget[0] -= len(chunk)
            if budget[0] < 0:
                raise ZipSafetyError("too_large", "압축 해제 크기가 한도를 초과했습니다.")
            if max_single_bytes is not None and len(out) + len(chunk) > max_single_bytes:
                raise ZipSafetyError("too_large", "zip 파일 크기가 한도를 초과했습니다.")
            out.extend(chunk)
            if len(out) >= RATIO_CHECK_MIN_BYTES:
                _check_ratio(len(out), info.compress_size, max_ratio)
    return bytes(out)


def _extract_notes(meta_raw: bytes) -> tuple[int, list[str]]:
    """`classroom-deck.json`은 메타데이터로만 읽고 노트 문자열 목록을 뽑는다."""
    meta = _parse_meta(meta_raw)
    notes = [slide.get("note") for slide in meta.slides]
    if any(note is not None and not isinstance(note, str) for note in notes):
        raise DeckError(BLOCKED_NOTES)
    return meta.slide_count, [note for note in notes if note]


def _scan_for_notes(relative: str, data: bytes, notes: _Notes) -> bool:
    """파일명에는 상시, 본문은 `.html`/`.js`/`.mjs`/`.cjs`/`.json`에서 `_NOTE_HTML`과 20자 조각 잔존을 검사한다."""
    if notes.leaks_in(relative.encode("utf-8")):
        return True
    suffix = PurePosixPath(relative).suffix.lower()
    if suffix not in TEXT_SCAN_SUFFIXES:
        return False
    if _NOTE_HTML.search(data):
        return True
    return bool(notes.leaks_in(data))


def inspect_deck_zip(
    source: Path | bytes,
    *,
    max_zip_bytes: int = MAX_ZIP_BYTES,
    max_unzipped_bytes: int = MAX_UNZIPPED_BYTES,
    max_files: int = MAX_FILES,
    max_ratio: float = MAX_COMPRESSION_RATIO,
    remaining_unzipped_bytes: list[int] | None = None,
    remaining_files: list[int] | None = None,
) -> DeckInspection:
    """단일 수업용 묶음 zip을 안전 검사 + 발표자 노트 유출 검사한다(C2, C3)."""
    try:
        zip_size = source.stat().st_size if isinstance(source, Path) else len(source)
    except OSError:
        return DeckInspection(status="blocked_invalid", reason_code="bad_zip", message=BAD_ZIP)

    if zip_size > max_zip_bytes:
        return DeckInspection(
            status="blocked_invalid",
            reason_code="too_large",
            message="zip 파일 크기가 한도를 초과했습니다.",
        )

    effective_max_unzipped = (
        min(max_unzipped_bytes, remaining_unzipped_bytes[0])
        if remaining_unzipped_bytes is not None
        else max_unzipped_bytes
    )
    effective_max_files = (
        min(max_files, remaining_files[0]) if remaining_files is not None else max_files
    )

    file_obj: Path | io.BytesIO = source if isinstance(source, Path) else io.BytesIO(source)
    try:
        with zipfile.ZipFile(file_obj) as zf:
            members = validate_zip_file(
                zf,
                max_zip_bytes=max_zip_bytes,
                max_unzipped_bytes=effective_max_unzipped,
                max_files=effective_max_files,
                max_ratio=max_ratio,
                declared_zip_bytes=zip_size,
            )
            by_name = {rel.as_posix(): info for info, rel in members}
            if "index.html" not in by_name or META_NAME not in by_name:
                return DeckInspection(
                    status="blocked_invalid",
                    reason_code="missing_files",
                    message=MISSING_DECK_FILES,
                )

            budget = remaining_unzipped_bytes if remaining_unzipped_bytes is not None else [max_unzipped_bytes]
            index_info = by_name["index.html"]
            if index_info.file_size > INDEX_MAX_BYTES:
                return DeckInspection(
                    status="blocked_invalid",
                    reason_code="bad_deck",
                    message=MISSING_SENTINEL,
                )
            index_bytes = _read_member_bounded(zf, index_info, budget, max_ratio=max_ratio, max_single_bytes=INDEX_MAX_BYTES)
            if SENTINEL not in index_bytes:
                return DeckInspection(
                    status="blocked_invalid",
                    reason_code="missing_sentinel",
                    message=MISSING_SENTINEL,
                )

            meta_bytes = _read_member_bounded(zf, by_name[META_NAME], budget, max_ratio=max_ratio)
            try:
                slide_count, note_texts = _extract_notes(meta_bytes)
            except DeckError:
                return DeckInspection(
                    status="blocked_notes",
                    reason_code="notes_unreadable",
                    message=BLOCKED_NOTES,
                )
            notes = _Notes(note_texts)

            hasher = hashlib.sha256()
            file_count = 0
            unzipped_bytes = 0
            if remaining_files is not None:
                remaining_files[0] -= 1  # classroom-deck.json
                if remaining_files[0] < 0:
                    raise ZipSafetyError("too_many_files", "zip 안의 파일 수가 한도를 초과했습니다.")

            # classroom-deck.json은 메타로만 읽고 서빙 대상·콘텐츠 해시에서 제외한다.
            for rel_name in sorted(by_name):
                if rel_name == META_NAME:
                    continue
                if remaining_files is not None:
                    remaining_files[0] -= 1
                    if remaining_files[0] < 0:
                        raise ZipSafetyError("too_many_files", "zip 안의 파일 수가 한도를 초과했습니다.")
                if rel_name == "index.html":
                    data = index_bytes
                else:
                    data = _read_member_bounded(zf, by_name[rel_name], budget, max_ratio=max_ratio)

                if _scan_for_notes(rel_name, data, notes):
                    return DeckInspection(
                        status="blocked_notes",
                        reason_code="notes_detected",
                        message=BLOCKED_NOTES,
                    )

                file_count += 1
                unzipped_bytes += len(data)
                hasher.update(rel_name.encode("utf-8"))
                hasher.update(b"\x00")
                hasher.update(str(len(data)).encode("ascii"))
                hasher.update(b"\x00")
                hasher.update(data)

            if zip_size >= 0 and unzipped_bytes >= RATIO_CHECK_MIN_BYTES:
                _check_ratio(unzipped_bytes, zip_size, max_ratio)

            return DeckInspection(
                status="ok",
                slide_count=slide_count,
                content_hash=hasher.hexdigest(),
                file_count=file_count,
                unzipped_bytes=unzipped_bytes,
            )
    except ZipSafetyError as err:
        return DeckInspection(status="blocked_invalid", reason_code=err.reason_code, message=str(err))
    except (zipfile.BadZipFile, OSError, RuntimeError, zlib.error):  # 암호화·모르는 압축 방식·깨진 데이터
        return DeckInspection(status="blocked_invalid", reason_code="bad_zip", message=BAD_ZIP)


def inspect_artifact_zip(
    artifact_zip: Path | bytes,
    *,
    plan: SourcePlan | None = None,
    max_zip_bytes: int = MAX_ZIP_BYTES,
    max_unzipped_bytes: int = MAX_UNZIPPED_BYTES,
    max_files: int = MAX_FILES,
    max_ratio: float = MAX_COMPRESSION_RATIO,
) -> ArtifactInspection:
    """Actions `upload-artifact` 2중 zip(바깥 zip → 안쪽 `deck-*.zip`)을 누적 예산으로 단계별 검증한다."""
    try:
        outer_size = artifact_zip.stat().st_size if isinstance(artifact_zip, Path) else len(artifact_zip)
    except OSError as err:
        raise ZipSafetyError("bad_zip", BAD_ZIP) from err

    if outer_size > max_zip_bytes:
        raise ZipSafetyError("too_large", "바깥 zip 파일 크기가 한도를 초과했습니다.")

    file_obj: Path | io.BytesIO = artifact_zip if isinstance(artifact_zip, Path) else io.BytesIO(artifact_zip)
    try:
        with zipfile.ZipFile(file_obj) as outer:
            members = validate_zip_file(
                outer,
                max_zip_bytes=max_zip_bytes,
                max_unzipped_bytes=max_unzipped_bytes,
                max_files=max_files,
                max_ratio=max_ratio,
                declared_zip_bytes=outer_size,
            )
            by_name = {rel.as_posix(): info for info, rel in members}
            remaining_unzipped = [max_unzipped_bytes]
            remaining_files = [max_files]

            if plan is None:
                if MANIFEST_NAME in by_name:
                    remaining_files[0] -= 1
                    manifest_raw = _read_member_bounded(outer, by_name[MANIFEST_NAME], remaining_unzipped, max_ratio=max_ratio)
                    plan = parse_manifest(manifest_raw)
                else:
                    plan = discover_sessions(by_name.keys())

            results: dict[str, DeckInspection] = {}
            artifact_cache: dict[str, DeckInspection] = {}
            for entry in plan.entries:
                if entry.artifact in artifact_cache:
                    results[entry.source_key] = artifact_cache[entry.artifact]
                    continue
                info = by_name.get(entry.artifact)
                if info is None:
                    res = DeckInspection(
                        status="blocked_invalid",
                        reason_code="artifact_missing",
                        message=f"산출물 zip을 찾을 수 없습니다: {entry.artifact}",
                    )
                    results[entry.source_key] = res
                    artifact_cache[entry.artifact] = res
                    continue
                if remaining_files[0] <= 0:
                    res = DeckInspection(
                        status="blocked_invalid",
                        reason_code="too_many_files",
                        message="zip 안의 파일 수가 한도를 초과했습니다.",
                    )
                    results[entry.source_key] = res
                    artifact_cache[entry.artifact] = res
                    continue
                remaining_files[0] -= 1
                try:
                    inner_bytes = _read_member_bounded(
                        outer,
                        info,
                        remaining_unzipped,
                        max_ratio=max_ratio,
                        max_single_bytes=max_zip_bytes,
                    )
                except ZipSafetyError as err:
                    res = DeckInspection(
                        status="blocked_invalid",
                        reason_code=err.reason_code,
                        message=str(err),
                    )
                    results[entry.source_key] = res
                    artifact_cache[entry.artifact] = res
                    continue
                res = inspect_deck_zip(
                    inner_bytes,
                    max_zip_bytes=max_zip_bytes,
                    max_unzipped_bytes=max_unzipped_bytes,
                    max_files=max_files,
                    max_ratio=max_ratio,
                    remaining_unzipped_bytes=remaining_unzipped,
                    remaining_files=remaining_files,
                )
                results[entry.source_key] = res
                artifact_cache[entry.artifact] = res

            return ArtifactInspection(plan=plan, results=results)
    except (zipfile.BadZipFile, RuntimeError, zlib.error):  # 암호화·모르는 압축 방식·깨진 데이터
        raise ZipSafetyError("bad_zip", BAD_ZIP) from None
