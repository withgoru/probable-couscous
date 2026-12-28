"""설정 로더. 환경 변수가 `.env` 파일보다 우선한다. 키 목록은 저장소 루트의 `.env.example`과 같아야 한다."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field, fields
from pathlib import Path

PUBLISH_NOT_CONFIGURED = "공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요."

REPO_ROOT = Path(__file__).resolve().parents[2]


class ConfigError(ValueError):
    """설정 값이 잘못됐을 때. 어느 키를 어떻게 고치는지 메시지에 담는다."""


@dataclass(frozen=True)
class Settings:
    professor_github_ids: tuple[int, ...] = ()
    github_client_id: str = ""
    # 비밀 값은 설정을 출력하거나 로그에 남겨도 보이지 않게 한다(C17)
    github_client_secret: str = field(default="", repr=False)
    server_secret: str = field(default="", repr=False)
    base_url: str = "http://localhost:8000"
    resend_api_key: str = field(default="", repr=False)
    mail_from: str = ""
    mail_rate_per_sec: int = 8
    database_path: Path = REPO_ROOT / "server" / "data" / "app.db"
    client_dist: Path = REPO_ROOT / "client" / "build"
    # 슬라이드 묶음 등 DB 밖의 파일. 비우면 DB 파일과 같은 폴더(002 plan 위험 9: 백업할 때 함께 옮긴다)
    data_dir: Path | None = None
    deck_max_bytes: int = 100 * 1024 * 1024  # 올리는 zip(002 AC6)
    deck_max_unzipped_bytes: int = 300 * 1024 * 1024  # 풀었을 때(압축 폭탄 막기)
    deck_max_files: int = 5000
    # 006 수업 후 공개: GitHub 앱. 다섯 값이 모두 있어야 공개 기능이 켜진다
    github_app_id: str = ""
    github_app_slug: str = ""
    github_app_client_id: str = ""
    github_app_client_secret: str = field(default="", repr=False)
    github_app_private_key: str = field(default="", repr=False)
    pdf_max_bytes: int = 100 * 1024 * 1024  # 강좌 PDF(011 AC3)
    pdf_max_pages: int = 500

    @property
    def deck_root(self) -> Path:
        return (self.data_dir or self.database_path.parent) / "decks"

    @property
    def pdf_root(self) -> Path:
        """회차 슬라이드 PDF(006)를 둘 폴더. 묶음과 같은 자료 폴더 아래에 따로 둔다(`/decks`로는 나가지 않는다)."""
        return (self.data_dir or self.database_path.parent) / "pdfs"

    @property
    def publish_configured(self) -> bool:
        return all(
            v.strip()
            for v in (
                self.github_app_id,
                self.github_app_slug,
                self.github_app_client_id,
                self.github_app_client_secret,
                self.github_app_private_key,
            )
        )

    def publish_setup_problem(self) -> str | None:
        """공개 기능을 쓸 수 없으면 화면에 보일 문구, 쓸 수 있으면 None. 수업 기능에는 영향이 없다."""
        return None if self.publish_configured else PUBLISH_NOT_CONFIGURED

    @classmethod
    def env_names(cls) -> list[str]:
        return [f.name.upper() for f in fields(cls)]


def _parse_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key.strip()] = value
    return values


def _to_int(key: str, value: str) -> int:
    try:
        return int(value.strip())
    except ValueError:
        raise ConfigError(f"{key}는 숫자여야 합니다. 현재 값: {value!r}") from None


def _to_positive_int(key: str, value: str) -> int:
    number = _to_int(key, value)
    if number <= 0:
        raise ConfigError(f"{key}는 0보다 큰 숫자여야 합니다. 현재 값: {value!r}")
    return number


def _to_id_list(key: str, value: str) -> tuple[int, ...]:
    parts = [p.strip() for p in value.split(",") if p.strip()]
    try:
        return tuple(int(p) for p in parts)
    except ValueError:
        raise ConfigError(f"{key}는 쉼표로 구분한 숫자(GitHub 숫자 ID)여야 합니다. 현재 값: {value!r}") from None


def load_settings(
    env: Mapping[str, str] | None = None,
    dotenv_path: Path | None = None,
) -> Settings:
    merged = _parse_dotenv(dotenv_path if dotenv_path is not None else REPO_ROOT / ".env")
    merged.update(os.environ if env is None else env)

    kwargs: dict[str, object] = {}
    for f in fields(Settings):
        key = f.name.upper()
        raw = merged.get(key, "")
        if raw.strip() == "":  # 비어 있으면 설정하지 않은 것으로 보고 기본값을 쓴다
            continue
        if f.name == "professor_github_ids":
            kwargs[f.name] = _to_id_list(key, raw)
        elif f.name in ("mail_rate_per_sec", "deck_max_bytes", "deck_max_unzipped_bytes", "deck_max_files"):
            kwargs[f.name] = _to_int(key, raw)
        elif f.name in ("pdf_max_bytes", "pdf_max_pages"):
            kwargs[f.name] = _to_positive_int(key, raw)
        elif f.name == "github_app_id":
            if not raw.strip().isdigit():
                raise ConfigError(f"{key}는 숫자여야 합니다(GitHub 앱 설정 화면의 App ID).")
            kwargs[f.name] = raw.strip()
        elif f.name == "github_app_private_key":
            # .env에서는 한 줄로 쓸 수 있게 글자 그대로의 \n을 줄바꿈으로 바꾼다
            kwargs[f.name] = raw.replace("\\n", "\n")
        elif f.name in ("database_path", "client_dist", "data_dir"):
            kwargs[f.name] = Path(raw)
        else:
            kwargs[f.name] = raw
    return Settings(**kwargs)
