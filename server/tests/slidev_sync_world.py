"""012 T008~T010 시험 공용: 수업용 묶음 zip, 산출물, 가짜 외부 저장소 접속, 미리 보기·동기화 호출."""

import io
import json
import zipfile

from conftest import ORIGIN
from test_publish_connect import query, setup

SENTINEL_INDEX = b'<!doctype html><script src="/__deck__/app.js"></script>'


def zipped(files: dict[str, bytes | str]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return out.getvalue()


def deck(slides: int = 3, body: str = "v1", note: str = "", **extra: bytes | str) -> bytes:
    meta = {"format": 1, "slide_count": slides,
            "slides": [{"no": i + 1, "title": f"{i + 1}", "note": note} for i in range(slides)]}
    return zipped({"index.html": SENTINEL_INDEX, "app.js": f"const v = '{body}'",
                   "classroom-deck.json": json.dumps(meta, ensure_ascii=False), **extra})


def publish_artifact(gh, decks: dict[str, bytes], *, manifest: dict | None = None, **options) -> int:
    """저장소에 회차 폴더(또는 매니페스트)를 커밋하고 그 커밋의 산출물을 올린다."""
    files = {f"sessions/{key}/slides.md": b"# s\n" for key in decks}
    if manifest is not None:
        files["classroom.json"] = json.dumps(manifest).encode()
    old = gh.trees[gh.commits[gh.head]["tree"]]
    gone = {p: None for p in old if (p.startswith("sessions/") or p == "classroom.json") and p not in files}
    gh.advance_head({**gone, **files})
    return gh.add_artifact(zipped({f"deck-{k}.zip": v for k, v in decks.items()}), **options)


class _Response:
    def __init__(self, data: bytes) -> None:
        self.status, self.length, self._data = 200, len(data), io.BytesIO(data)

    def read1(self, size: int) -> bytes:
        return self._data.read(size)


class _Storage:
    def __init__(self, gh) -> None:
        self._gh = gh

    def request(self, method, path, headers=None):
        assert "authorization" not in {k.lower() for k in headers}
        self._path = path

    def getresponse(self):
        number = int(self._path.split("?")[0].rsplit("/", 1)[1])
        return _Response(self._gh.artifact_zips[number])

    def close(self):
        pass


def use_fake_storage(app, gh) -> None:
    app.state.slidev_source_options = {
        "resolve": lambda host: ["20.60.1.1"],
        "open_connection": lambda host, ip, port, timeout: _Storage(gh),
    }


def base(classroom: int) -> str:
    return f"/api/classrooms/{classroom}/slidev-source"


def connect(client, classroom: int, gh, repo_id: int = 4242) -> None:
    gh.oauth_codes.add("good-code")
    install = client.get(f"{base(classroom)}/github/install")
    setup(client, query(install)["state"])
    response = client.post(f"{base(classroom)}/link", json={"repo_id": repo_id}, headers=ORIGIN)
    assert response.status_code == 200, response.text


def preview(client, classroom: int):
    return client.post(f"{base(classroom)}/preview", headers=ORIGIN)


def sync(client, classroom: int):
    return client.post(f"{base(classroom)}/sync", headers=ORIGIN)


def actions(response) -> dict[str, str]:
    assert response.status_code == 200, response.text
    return {item["source_key"]: item["action"] for item in response.json()["items"]}


COUNTED = ("class_sessions", "decks", "slidev_sync_runs", "slidev_sync_items", "slidev_session_links", "events")


def counts(world) -> dict[str, int]:
    with world.db() as db:
        return {t: db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in COUNTED}


def rows(world, sql: str, *args) -> list[dict]:
    with world.db() as db:
        return [dict(r) for r in db.execute(sql, args)]
