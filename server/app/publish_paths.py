"""올리거나 지울 경로 검사(006 AC18, C2, C3, plan "`published/`만 쓰기").

GitHub 앱의 권한은 저장소 전체 쓰기라 `published/` 밖을 건드리지 못하게 막는 일은 이 모듈뿐이다. 올릴 경로와
지울 경로는 모두 `safe_path()`를 지난다. 하나라도 걸리면 호출한 쪽이 시도 전체를 실패로 한다.

거절하는 것: 문자열이 아닌 값, `published/` 아래가 아닌 경로, 절대 경로, `\\`, 빈 조각·`.`·`..`, `.git`으로 시작하는
조각(`.github`, `.gitmodules` 포함), 조각 끝의 점·공백과 앞의 공백, 제어·서식·짝 없는 문자, NFC가 아닌 글자,
호환 문자(`．．`, `／` 등 NFKC에서 모양이 바뀌는 글자), 길이 제한 초과. 오류 문구에는 경로를 싣지 않는다.
"""

import re
import unicodedata

ROOT = "published"
MAX_PATH = 240
MAX_SEGMENT = 120
# publish_attempts.folder의 길이 제한과 같다
MAX_FOLDER = 200
MAX_SLUG = 40
_BASE_SEGMENT = re.compile(r"[A-Za-z0-9._~%-]+")


class UnsafePath(ValueError):
    """올릴 수 없는 경로. 메시지에 경로를 넣지 않는다(비밀·개인 정보가 이름에 있을 수 있다)."""


def _segment_problem(segment: str) -> str | None:
    if segment == "":
        return "빈 조각"
    if segment in (".", ".."):
        return "상대 경로 조각"
    if segment.casefold().startswith(".git"):
        return ".git 조각"
    if segment != segment.strip() or segment.endswith("."):
        return "끝의 점이나 앞뒤 공백"
    if len(segment) > MAX_SEGMENT:
        return "조각이 너무 김"
    return None


def safe_path(path: str) -> str:
    """`published/` 아래의 안전한 경로면 그대로 돌려주고, 아니면 `UnsafePath`를 올린다."""
    if not isinstance(path, str):
        raise UnsafePath("경로가 글자가 아닙니다")
    if len(path) > MAX_PATH:
        raise UnsafePath("경로가 너무 깁니다")
    if "\\" in path:
        raise UnsafePath("역슬래시가 있습니다")
    if any(unicodedata.category(ch).startswith("C") for ch in path):
        raise UnsafePath("제어·서식 문자가 있습니다")
    if unicodedata.normalize("NFC", path) != path:
        raise UnsafePath("NFC가 아닙니다")
    if unicodedata.normalize("NFKC", path) != path:
        raise UnsafePath("호환 문자가 있습니다")
    segments = path.split("/")
    if segments[0] != ROOT or len(segments) < 2:
        raise UnsafePath("published/ 아래가 아닙니다")
    for segment in segments:
        problem = _segment_problem(segment)
        if problem:
            raise UnsafePath(problem)
    return path


def _positive_int(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise UnsafePath("번호가 양의 정수가 아닙니다")
    return value


def _ascii_slug(name: str) -> str:
    """이름의 ASCII 조각만 남긴다. 한글·공백·특수문자는 `-`로 접고, 남는 것이 없으면 빈 문자열이다."""
    folded = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "-", folded.lower())[:MAX_SLUG].strip("-")


def session_folder(classroom_id: int, session_id: int, name: str) -> str:
    """`published/c{강좌}/s{회차}-{이름의 ASCII 조각}`. 처음 공개할 때 한 번 정하고 이름이 바뀌어도 옮기지 않는다."""
    folder = f"{ROOT}/c{_positive_int(classroom_id)}/s{_positive_int(session_id)}"
    slug = _ascii_slug(name) if isinstance(name, str) else ""
    if slug:
        folder = f"{folder}-{slug}"
    if len(folder) > MAX_FOLDER:  # 번호가 매우 큰 경우만. 조각을 줄여 맞춘다
        folder = folder[:MAX_FOLDER].rstrip("-")
    return safe_path(folder)


def folder_file(folder: str, relative: str) -> str:
    """회차 폴더 안의 파일 경로. 폴더와 합친 결과를 `safe_path`로 검사한다(올릴 때도 지울 때도 쓴다)."""
    safe_path(folder)
    if len(folder.split("/")) < 3:
        raise UnsafePath("회차 폴더가 아닙니다")
    if not isinstance(relative, str):
        raise UnsafePath("경로가 글자가 아닙니다")
    return safe_path(f"{folder}/{relative}")


def safe_base(path: str) -> str:
    """파일 안에 써 넣을 사이트 경로(`/…/`). 따옴표·공백·`..`처럼 코드를 깨거나 벗어날 수 있는 것은 거절한다."""
    if not isinstance(path, str) or not path.startswith("/") or not path.endswith("/") or len(path) > MAX_PATH * 2:
        raise UnsafePath("사이트 경로가 아닙니다")
    for segment in path[1:-1].split("/") if path != "/" else []:
        if segment in (".", "..") or not _BASE_SEGMENT.fullmatch(segment):
            raise UnsafePath("사이트 경로에 쓸 수 없는 조각이 있습니다")
    return path
