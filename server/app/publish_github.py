"""공개용 GitHub 클라이언트(006 T011, plan "GitHub 연동"·"한 번에 올리기", AC2·AC16·AC18, C3·C13·C17).

- 설치 토큰은 저장소 하나(`repository_ids`)로 한정해 `open()`마다 새로 받고 `Repo` 안에서만 쓴다. 저장하지 않는다.
- 올리기는 블롭 → 트리(`base_tree`) → 커밋 → ref 갱신이다. ref 갱신이 올라가는 순간이라 일부만 올라간 상태가 없다.
- 올릴 경로와 지울 경로는 요청을 보내기 전에 모두 `safe_path()`를 지난다.
- 실패는 `PublishError(code, uncertain)`로만 나간다. GitHub의 응답 글, 토큰, 키는 오류에 싣지 않고 로그도 남기지 않는다.
  `uncertain`이 참이면 올라갔을 수도 있다(T016이 커밋 표식으로 확인한다).

주소(`api_url`), 시계, 기다리는 함수(`sleep`)는 주입한다. 테스트는 가짜 GitHub 서버를 쓴다.
"""

from __future__ import annotations

import base64
import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

from app.clock import Clock
from app.publish_build import File
from app.publish_jwt import AppKeyError, app_jwt
from app.publish_paths import ROOT, safe_path

API_URL = "https://api.github.com"
README_PATH = f"{ROOT}/README.md"
README_MESSAGE = "docs: add published/README.md"
BLOB_SLOTS = 2  # 서버 전체에서 동시에 올리는 블롭 수(8개는 속도 제한에 걸렸다, 000 9번)
REBUILDS = 3  # 빨리감기가 아니면 새 머리로 다시 만드는 횟수
RATE_RETRIES = 5  # 요청 하나가 속도 제한으로 다시 보내는 횟수
MAX_WAIT = 120.0  # 이보다 오래 기다리라고 하면 바로 실패한다
COMMITS_PER_PAGE = 100
SERVER_RETRIES = 3  # 502·503·연결 끊김을 다시 보내는 횟수(ref 갱신은 빼고)
_BLOB_GATE = threading.BoundedSemaphore(BLOB_SLOTS)
_FULL_NAME = re.compile(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+")
_PROTECTED = ("protected branch", "rule violation", "through a pull request")


class PublishError(Exception):
    """올리지 못했다. `code`는 `rate_limit`·`no_access`·`app_key`·`conflict`·`protected`·`unknown` 중 하나다."""

    def __init__(self, code: str, *, uncertain: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.uncertain = uncertain


@dataclass(frozen=True)
class Committed:
    sha: str
    files: tuple[tuple[str, str], ...]  # (경로, 블롭 번호). publish_results에 남긴다


@dataclass(frozen=True)
class RepoInfo:
    id: int
    name: str  # 소유자/이름
    private: bool | None  # 모르면 None


@dataclass(frozen=True)
class Pages:
    state: str  # "on" | "off" | "unknown"
    url: str | None = None


@dataclass(frozen=True)
class _Reply:
    status: int
    body: Any
    headers: Any

    @property
    def message(self) -> str:
        value = self.body.get("message") if isinstance(self.body, dict) else None
        return value.lower() if isinstance(value, str) else ""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:  # 토큰이 다른 주소로 따라가지 않게 한다
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _items(body: dict) -> list[dict]:
    """저장소 목록 응답의 항목들. 모양이 다르면 `unknown`이다."""
    items = body.get("repositories")
    if not isinstance(items, list) or not all(isinstance(i, dict) for i in items):
        raise PublishError("unknown")
    return items


def _private(item: dict) -> bool | None:
    value = item.get("private")
    return value if isinstance(value, bool) else None


def _text(body: Any, *keys: str, uncertain: bool = False) -> str:
    """응답에서 글자 값을 꺼낸다. 성공 상태인데 모양이 다르면 `unknown`으로 알린다."""
    for key in keys:
        body = body.get(key) if isinstance(body, dict) else None
    if not isinstance(body, str) or not body:
        raise PublishError("unknown", uncertain=uncertain)
    return body


class GitHubClient:
    def __init__(
        self,
        app_id: str,
        private_key: str,
        *,
        clock: Clock,
        api_url: str = API_URL,
        sleep: Callable[[float], None] = time.sleep,
        timeout: float = 60,
        retries: bool = True,
    ) -> None:
        """`retries`가 거짓이면 기다리거나 다시 보내지 않는다(사람이 화면 앞에서 기다리는 요청)."""
        self._app_id = app_id
        self._private_key = private_key
        self._clock = clock
        self._api_url = api_url.rstrip("/")
        self._sleep = sleep
        self._timeout = timeout
        self._retries = retries

    def __repr__(self) -> str:
        return "GitHubClient()"

    def open(self, installation_id: int, repo_id: int) -> Repo:
        """저장소 하나짜리 설치 토큰을 받고, 지금 이름과 기본 브랜치를 번호로 찾는다(이름이 바뀌어도 따라간다)."""
        token = self._token(installation_id, {"repository_ids": [int(repo_id)]})
        listed = self._expect(self._send("GET", "/installation/repositories?per_page=100", token), 200)
        for item in _items(listed):
            name, branch = item.get("full_name"), item.get("default_branch")
            if item.get("id") == repo_id and isinstance(name, str) and _FULL_NAME.fullmatch(name) \
                    and isinstance(branch, str) and branch:
                if any(part in (".", "..") for part in name.split("/")):
                    break
                return Repo(self, token, name, branch, _private(item))
        raise PublishError("no_access")

    def installation_repos(self, installation_id: int) -> list[RepoInfo]:
        """이 설치에서 고를 수 있는 저장소 전부(연결 화면). 토큰은 `metadata` 읽기만 되고 여기서만 쓴다."""
        token = self._token(installation_id, {"permissions": {"metadata": "read"}})
        found: list[RepoInfo] = []
        page = 1
        while True:
            reply = self._send("GET", f"/installation/repositories?per_page=100&page={page}", token)
            items = _items(self._expect(reply, 200))
            for item in items:
                number, name = item.get("id"), item.get("full_name")
                if isinstance(number, int) and isinstance(name, str) and _FULL_NAME.fullmatch(name):
                    found.append(RepoInfo(number, name, _private(item)))
            if len(items) < 100:
                return found
            page += 1

    def _token(self, installation_id: int, body: dict) -> str:
        try:
            jwt_token = app_jwt(self._app_id, self._private_key, int(self._clock.now().timestamp()))
        except AppKeyError:  # 서버 설정 문제라 저장소 접근 문제와 문구를 나눈다
            raise PublishError("app_key") from None
        reply = self._send("POST", f"/app/installations/{int(installation_id)}/access_tokens", jwt_token, body)
        if reply.status == 422:  # 설치에서 뺀 저장소는 토큰 발급이 422다
            raise PublishError("no_access")
        return _text(self._expect(reply, 201), "token")

    # ---- 요청 하나

    def _send(self, method: str, path: str, token: str, body: Any = None, *, retry_broken: bool = True) -> _Reply:
        """속도 제한은 기다렸다 다시 보낸다. 502·503·연결 끊김은 `retry_broken`일 때만 다시 보낸다."""
        limited = broken = 0
        while True:
            try:
                reply = self._once(method, path, token, body)
            except Exception:  # noqa: BLE001 (연결 실패·끊김·읽을 수 없는 응답. 원인 문구는 싣지 않는다)
                reply = None
            if reply is None or reply.status in (502, 503):
                if self._retries and retry_broken and broken < SERVER_RETRIES:
                    broken += 1
                    self._sleep(2**broken)
                    continue
                if reply is None:
                    raise PublishError("unknown", uncertain=not retry_broken)
                return reply
            wait = self._rate_wait(reply)
            if wait is None:
                return reply
            if not self._retries or limited >= RATE_RETRIES or wait > MAX_WAIT:
                raise PublishError("rate_limit")
            limited += 1
            self._sleep(wait)

    def _once(self, method: str, path: str, token: str, body: Any) -> _Reply:
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "lecture-publish",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self._api_url + path, data=data, headers=headers, method=method)
        try:
            with _OPENER.open(request, timeout=self._timeout) as response:
                status, raw, got = response.status, response.read(), response.headers
        except urllib.error.HTTPError as err:
            status, raw, got = err.code, err.read(), err.headers
        try:
            payload = json.loads(raw or b"{}")
        except ValueError:
            if status < 400:
                raise
            payload = {}
        return _Reply(status, payload, got)

    def _rate_wait(self, reply: _Reply) -> float | None:
        """속도 제한이면 기다릴 초, 아니면 None."""
        if reply.status not in (403, 429):
            return None
        retry_after = reply.headers.get("Retry-After")
        if retry_after and retry_after.isdigit():
            return float(retry_after)
        if reply.headers.get("X-RateLimit-Remaining") == "0":
            reset = reply.headers.get("X-RateLimit-Reset", "")
            if reset.isdigit():
                return max(1.0, int(reset) - self._clock.now().timestamp())
        if reply.status == 429 or "rate limit" in reply.message or "abuse detection" in reply.message:
            return 60.0  # GitHub 문서의 기본 대기
        return None

    @staticmethod
    def _refusal(reply: _Reply, *, uncertain: bool = False) -> PublishError:
        if reply.status in (403, 409, 422) and any(word in reply.message for word in _PROTECTED):
            return PublishError("protected")
        if reply.status in (401, 403, 404):
            return PublishError("no_access")
        return PublishError("unknown", uncertain=uncertain and reply.status >= 500)

    def _expect(self, reply: _Reply, status: int) -> Any:
        if reply.status != status or not isinstance(reply.body, dict):
            raise self._refusal(reply)
        return reply.body


class Repo:
    """`GitHubClient.open()`이 준 저장소 하나. 시도 하나 동안만 쓴다."""

    def __init__(
        self, client: GitHubClient, token: str, full_name: str, default_branch: str, private: bool | None = None
    ) -> None:
        self._client = client
        self._token = token
        self.full_name = full_name
        self.default_branch = default_branch
        self.private = private

    def __repr__(self) -> str:
        return f"Repo({self.full_name!r}, {self.default_branch!r})"

    def _send(self, method: str, rest: str, body: Any = None, **kwargs: Any) -> _Reply:
        return self._client._send(method, f"/repos/{self.full_name}{rest}", self._token, body, **kwargs)

    def _get(self, rest: str) -> dict:
        return self._client._expect(self._send("GET", rest), 200)

    def _post(self, rest: str, body: dict) -> str:
        return _text(self._client._expect(self._send("POST", rest, body), 201), "sha")

    def _ref(self) -> str:
        return quote(self.default_branch, safe="/")

    def head(self) -> str | None:
        """기본 브랜치의 머리 커밋. 커밋이 없는 저장소면 None."""
        reply = self._send("GET", f"/git/ref/heads/{self._ref()}")
        if reply.status == 409:
            return None
        return _text(self._client._expect(reply, 200), "object", "sha")

    def pages(self) -> Pages:
        """GitHub Pages 상태(읽기만). 확인하지 못하면 `unknown`이고 오류를 내지 않는다."""
        try:
            reply = self._send("GET", "/pages")
        except PublishError:
            return Pages("unknown")
        if reply.status == 404:
            return Pages("off")
        url = reply.body.get("html_url") if reply.status == 200 and isinstance(reply.body, dict) else None
        return Pages("on", url) if isinstance(url, str) and url else Pages("unknown")

    def has_readme(self) -> bool:
        """`published/README.md`가 있는가. 첫 커밋의 응답이 사라졌을 때 확인한다."""
        path = safe_path(README_PATH)
        reply = self._send("GET", f"/contents/{quote(path, safe='/')}")
        if reply.status == 404:
            return False
        self._client._expect(reply, 200)
        return True

    def create_readme(self, content: str) -> str:
        """빈 저장소의 첫 커밋: 내용 API로 `published/README.md` 하나만 만든다. 이미 있으면 실패한다."""
        path = safe_path(README_PATH)
        reply = self._send(
            "PUT",
            f"/contents/{quote(path, safe='/')}",
            {"message": README_MESSAGE, "content": base64.b64encode(content.encode("utf-8")).decode()},
            retry_broken=False,
        )
        if reply.status != 201:
            raise self._client._refusal(reply, uncertain=True)
        return _text(reply.body, "commit", "sha", uncertain=True)

    def commit(
        self,
        files: list[File],
        delete_paths: list[str],
        message: str,
        *,
        attempt: str,
        owned: dict[str, str] | None = None,
        folder: str | None = None,
    ) -> Committed:
        """파일을 올리고 지우는 커밋 하나. 경로가 안전하지 않으면 아무것도 보내지 않고 `UnsafePath`.

        `owned`({경로: 블롭 번호})는 이 도구가 지난번에 올린 파일이다(T017). 커밋을 만들 때마다 그때의 머리에서 `folder`를 읽어,
        **지금도 있고 올린 그대로(같은 블롭)인 것 가운데 이번에 올리지 않는 것**만 지운다. 교수가 지웠거나 고친 파일은 건드리지 않는다.
        `published/README.md`는 어떤 경우에도 지우지 않는다. 올리거나 지울 것이 하나도 없으면 커밋을 만들지 않고 머리를 돌려준다.
        """
        paths = [safe_path(f.path) for f in files]
        explicit = [safe_path(p) for p in delete_paths]
        wanted = {safe_path(p): sha for p, sha in (owned or {}).items()}
        shas = self._blobs(files)
        adds = [{"path": p, "mode": "100644", "type": "blob", "sha": s} for p, s in zip(paths, shas, strict=True)]
        text = f"{message}\n\nPublish-Attempt: {attempt}"
        for _ in range(1 + REBUILDS):
            head = self.head()
            if head is None:
                raise PublishError("unknown")
            base = _text(self._get(f"/git/commits/{head}"), "tree", "sha")
            gone = list(explicit)
            if wanted:
                if folder is None:
                    raise PublishError("unknown")
                present = self._folder_blobs(base, safe_path(folder))
                gone += [p for p, sha in wanted.items() if present.get(p) == sha and p not in paths and p != README_PATH]
            entries = adds + [{"path": p, "mode": "100644", "type": "blob", "sha": None} for p in gone]
            if not entries:
                return Committed(head, ())
            tree = self._post("/git/trees", {"base_tree": base, "tree": entries})
            sha = self._post("/git/commits", {"message": text, "tree": tree, "parents": [head]})
            reply = self._send(
                "PATCH", f"/git/refs/heads/{self._ref()}", {"sha": sha, "force": False}, retry_broken=False
            )
            if reply.status == 200:
                return Committed(sha, tuple(zip(paths, shas, strict=True)))
            if not (reply.status == 422 and "fast forward" in reply.message or reply.status == 409):
                raise self._client._refusal(reply, uncertain=True)
        raise PublishError("conflict")

    def _tree(self, sha: str, *, recursive: bool = False) -> list[dict]:
        body = self._get(f"/git/trees/{sha}" + ("?recursive=1" if recursive else ""))
        entries = body.get("tree")
        if body.get("truncated") or not isinstance(entries, list):
            raise PublishError("unknown")  # 다 읽지 못하면 무엇이 있는지 모른다. 지우지 않고 실패로 한다
        return [e for e in entries if isinstance(e, dict)]

    def _folder_blobs(self, tree_sha: str, folder: str) -> dict[str, str]:
        """그 트리 안 `folder`(예: `published/1-회차`)에 있는 파일의 {경로: 블롭 번호}. 폴더가 없으면 빈 값."""
        current = tree_sha
        for segment in folder.split("/"):
            match = [e for e in self._tree(current) if e.get("path") == segment and e.get("type") == "tree"]
            if not match or not isinstance(match[0].get("sha"), str):
                return {}
            current = match[0]["sha"]
        found: dict[str, str] = {}
        for entry in self._tree(current, recursive=True):
            name, blob = entry.get("path"), entry.get("sha")
            if entry.get("type") == "blob" and isinstance(name, str) and isinstance(blob, str):
                found[f"{folder}/{name}"] = blob
        return found

    def commit_messages(self, *, since: str | None, page: int) -> list[tuple[str, str]]:
        """기본 브랜치의 최근 커밋 한 쪽(100개, 새것부터)의 (커밋 번호, 메시지). 커밋이 없는 저장소면 빈 목록.

        올렸는지 모를 때 커밋 표식으로 찾는 데 쓴다(T016). `since`는 ISO 시각이다.
        """
        query = f"sha={self._ref()}&per_page={COMMITS_PER_PAGE}&page={int(page)}"
        if since:
            query += f"&since={quote(since, safe='')}"
        reply = self._send("GET", f"/commits?{query}")
        if reply.status == 409:
            return []
        if reply.status != 200 or not isinstance(reply.body, list):
            raise self._client._refusal(reply)
        found: list[tuple[str, str]] = []
        for entry in reply.body:
            sha = entry.get("sha") if isinstance(entry, dict) else None
            commit = entry.get("commit") if isinstance(entry, dict) else None
            message = commit.get("message") if isinstance(commit, dict) else None
            if not isinstance(sha, str) or not isinstance(message, str):
                raise PublishError("unknown")
            found.append((sha, message))
        return found

    def changed_files(self, sha: str) -> list[tuple[str, str]]:
        """그 커밋이 더하거나 바꾼 파일의 (경로, 블롭 번호). 지운 파일은 뺀다."""
        if re.fullmatch(r"[0-9a-f]{40}", sha) is None:
            raise PublishError("unknown")
        body = self._client._expect(self._send("GET", f"/commits/{sha}?per_page=300"), 200)
        files = body.get("files")
        if not isinstance(files, list):
            raise PublishError("unknown")
        found: list[tuple[str, str]] = []
        for entry in files:
            path = entry.get("filename") if isinstance(entry, dict) else None
            blob = entry.get("sha") if isinstance(entry, dict) else None
            if not isinstance(path, str) or not isinstance(blob, str):
                raise PublishError("unknown")
            if entry.get("status") != "removed":
                found.append((path, blob))
        return found

    def _blobs(self, files: list[File]) -> list[str]:
        stop = threading.Event()

        def upload(file: File) -> str:
            with _BLOB_GATE:  # 기다리는 동안에도 자리를 잡고 있어 서버 전체가 함께 늦춘다
                if stop.is_set():
                    return ""
                try:
                    body = {"content": base64.b64encode(file.data).decode(), "encoding": "base64"}
                    return self._post("/git/blobs", body)
                except Exception:
                    stop.set()
                    raise

        with ThreadPoolExecutor(max_workers=BLOB_SLOTS) as pool:
            return list(pool.map(upload, files))
