"""012 소스 저장소의 GitHub 호출(T004·T005, plan "SSRF 방어", AC2·AC5·AC15, C3·C12).

- 토큰은 저장소 하나(`repository_ids`)에 `contents:read`와 `actions:read`만 담아 받는다. 소스 저장소에는 쓰지 않는다.
- 산출물 zip은 GitHub API가 302로 알려 주는 외부 저장소에서 받는다. 그 주소는 믿지 않는다:
  `https`(443)의 허용 호스트만, 1홉만, DNS 결과가 모두 공인 주소일 때만, **검사한 그 주소로** 접속한다(다시 조회하지
  않는다). 외부 저장소에는 `Authorization`을 보내지 않는다. 크기와 시간 상한을 넘으면 멈추고 임시 파일을 지운다.
- 실패는 006의 `PublishError(code)`로만 나간다. 서명 주소, 토큰, GitHub의 응답 글은 싣지 않는다. 더하는 코드:
  `actions_permission`, `redirect`, `too_large`, `expired`.
"""

from __future__ import annotations

import base64
import binascii
import http.client
import ipaddress
import os
import re
import socket
import ssl
import tempfile
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlsplit

from app.publish_github import _FULL_NAME, _OPENER, GitHubClient, PublishError, _items
from app.publish_jwt import AppKeyError, app_jwt

PERMISSIONS = {"contents": "read", "actions": "read"}
# GitHub Actions 산출물이 실제로 놓이는 곳. 앞의 점이 하위 호스트만 받게 한다
ALLOWED_SUFFIXES = (".blob.core.windows.net", ".actions.githubusercontent.com")
DOWNLOAD_SECONDS = 300.0  # 한 산출물을 받는 전체 시간 상한(느린 응답이 작업을 붙잡지 않게)
SOCKET_SECONDS = 30.0
CHUNK = 64 * 1024
_UNGRANTED = ("permissions requested are not granted", "resource not accessible by integration")

_SHA = re.compile(r"[0-9a-f]{40}")

Resolve = Callable[[str], list[str]]
OpenConnection = Callable[[str, str, int, float], http.client.HTTPConnection]


def resolve_host(host: str) -> list[str]:
    return [info[4][0] for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]


@dataclass(frozen=True)
class Artifact:
    id: int
    run_id: int | None
    commit_sha: str


def _int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


class _Pinned(http.client.HTTPSConnection):
    """검사한 IP에 붙고, 인증서와 SNI는 원래 호스트 이름으로 확인한다."""

    def __init__(self, host: str, ip: str, port: int, timeout: float) -> None:
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._ip = ip

    def connect(self) -> None:
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise


def open_pinned(host: str, ip: str, port: int, timeout: float) -> http.client.HTTPConnection:
    return _Pinned(host, ip, port, timeout)


def _public(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def _target(location: str | None) -> tuple[str, str]:
    """리다이렉트 주소를 검사해 (호스트, 요청 경로)를 돌려준다. 해석이 갈릴 수 있는 글자는 처음부터 거절한다."""
    if not location or not location.isascii() or any(c <= " " or c in '\\\x7f' for c in location):
        raise PublishError("redirect")
    try:
        parts = urlsplit(location)
        port = parts.port
    except ValueError:
        raise PublishError("redirect") from None
    host = parts.hostname or ""
    if (
        parts.scheme != "https"
        or port not in (None, 443)
        or "@" in parts.netloc
        or host.startswith(".")
        or ".." in host
        or not any(host.endswith(suffix) and len(host) > len(suffix) for suffix in ALLOWED_SUFFIXES)
    ):
        raise PublishError("redirect")
    return host, (parts.path or "/") + (f"?{parts.query}" if parts.query else "")


def _ungranted(status: int, message: str) -> bool:
    return status in (403, 422) and any(word in message for word in _UNGRANTED)


class SourceRepo:
    """소스 저장소 하나. 읽기 전용 토큰은 이 객체 안에서만 쓰고 저장하지 않는다."""

    def __init__(
        self,
        client: GitHubClient,
        token: str,
        full_name: str,
        *,
        resolve: Resolve = resolve_host,
        open_connection: OpenConnection = open_pinned,
        monotonic: Callable[[], float] = time.monotonic,
        repo_id: int | None = None,
        default_branch: str | None = None,
    ) -> None:
        self._repo_id = repo_id
        self._default_branch = default_branch
        self._client = client
        self._token = token
        self.full_name = full_name
        self._resolve = resolve
        self._open_connection = open_connection
        self._monotonic = monotonic

    def __repr__(self) -> str:
        return f"SourceRepo({self.full_name!r})"

    def _get(self, path: str) -> dict:
        reply = self._client._send("GET", f"/repos/{self.full_name}{path}", self._token)
        if _ungranted(reply.status, reply.message):
            raise PublishError("actions_permission")
        return self._client._expect(reply, 200)

    def latest_artifact(self, name: str) -> Artifact | None:
        """이 저장소의 기본 브랜치에서 만든, 만료되지 않은 가장 새 산출물. 없으면 None.

        산출물 목록에는 포크의 PR 실행이 올린 것도 섞인다. 그런 것은 남의 코드가 만든 파일이라 읽지 않는다(C3).
        """
        listed = self._get(f"/actions/artifacts?per_page=100&name={quote(name, safe='')}").get("artifacts")
        if not isinstance(listed, list):
            raise PublishError("unknown")
        found: list[Artifact] = []
        for item in listed:
            run = item.get("workflow_run") if isinstance(item, dict) else None
            if not isinstance(run, dict) or item.get("expired") is not False or item.get("name") != name:
                continue
            sha = run.get("head_sha")
            if (
                _int(item.get("id"))
                and run.get("head_repository_id") == self._repo_id
                and self._default_branch is not None
                and run.get("head_branch") == self._default_branch
                and isinstance(sha, str)
                and _SHA.fullmatch(sha)
            ):
                found.append(Artifact(item["id"], run["id"] if _int(run.get("id")) else None, sha))
        return max(found, key=lambda a: a.id, default=None)

    def file_blobs(self, commit_sha: str) -> dict[str, tuple[str, int]]:
        """그 커밋의 파일 {경로: (블롭 번호, 크기)}. 다 읽지 못하면 `unknown`이다."""
        body = self._get(f"/git/trees/{commit_sha}?recursive=1")
        entries = body.get("tree")
        if body.get("truncated") or not isinstance(entries, list):
            raise PublishError("unknown")
        found: dict[str, tuple[str, int]] = {}
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("type") != "blob":
                continue
            path, sha, size = entry.get("path"), entry.get("sha"), entry.get("size", 0)
            if isinstance(path, str) and isinstance(sha, str) and _SHA.fullmatch(sha) and _int(size):
                found[path] = (sha, size)
        return found

    def blob(self, sha: str) -> bytes:
        content = self._get(f"/git/blobs/{sha}").get("content")
        if not isinstance(content, str):
            raise PublishError("unknown")
        try:
            return base64.b64decode(content)
        except (binascii.Error, ValueError):
            raise PublishError("unknown") from None

    def download_artifact(self, artifact_id: int, directory: Path, *, max_bytes: int) -> Path:
        """산출물 zip을 `directory`의 새 임시 파일로 받아 경로를 돌려준다. 지우는 것은 부른 쪽이 한다."""
        host, path = _target(self._redirect(int(artifact_id)))
        try:
            addresses = self._resolve(host)
        except OSError:
            raise PublishError("unknown") from None
        if not addresses:
            raise PublishError("unknown")
        if not all(_public(a) for a in addresses):
            raise PublishError("redirect")
        return self._stream(host, addresses[0], path, Path(directory), max_bytes)

    def _redirect(self, artifact_id: int) -> str | None:
        """GitHub API에 묻는다. 토큰은 이 요청에만 싣고, 리다이렉트는 따라가지 않고 주소만 받는다."""
        request = urllib.request.Request(
            f"{self._client._api_url}/repos/{self.full_name}/actions/artifacts/{artifact_id}/zip",
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {self._token}",
                "User-Agent": "lecture-publish",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with _OPENER.open(request, timeout=SOCKET_SECONDS):
                raise PublishError("unknown")  # 302가 아닌 성공 응답은 모르는 모양이다
        except urllib.error.HTTPError as err:
            with err:  # 응답 소켓을 닫는다
                if err.code == 302:
                    return err.headers.get("Location")
                message = err.read(4096).decode("utf-8", "replace").lower()
                if _ungranted(err.code, message):
                    raise PublishError("actions_permission") from None
                if err.code == 410:
                    raise PublishError("expired") from None
                if "rate limit" in message or err.code == 429:
                    raise PublishError("rate_limit") from None
                raise PublishError("no_access" if err.code in (401, 403, 404) else "unknown") from None
        except (OSError, http.client.HTTPException):
            raise PublishError("unknown") from None
        except ValueError:  # urllib이 리다이렉트 주소를 읽다가 실패했다
            raise PublishError("redirect") from None

    def _stream(self, host: str, ip: str, path: str, directory: Path, max_bytes: int) -> Path:
        deadline = self._monotonic() + DOWNLOAD_SECONDS
        conn = self._open_connection(host, ip, 443, SOCKET_SECONDS)
        target: Path | None = None
        done = False
        try:
            # 헤더를 새로 만든다. 토큰과 쿠키는 외부 저장소로 가지 않는다
            conn.request("GET", path, headers={"Host": host, "User-Agent": "lecture-publish", "Accept": "*/*"})
            response = conn.getresponse()
            if 300 <= response.status < 400:
                raise PublishError("redirect")  # 1홉까지만
            if response.status != 200:
                raise PublishError("unknown")
            declared = response.length
            if declared is not None and declared > max_bytes:
                raise PublishError("too_large")
            handle, name = tempfile.mkstemp(prefix="artifact-", suffix=".zip", dir=directory)
            target = Path(name)
            total = 0
            with os.fdopen(handle, "wb") as out:
                while chunk := response.read1(CHUNK):
                    total += len(chunk)
                    if total > max_bytes:
                        raise PublishError("too_large")
                    if self._monotonic() > deadline:
                        raise PublishError("unknown")
                    out.write(chunk)
            if declared is not None and total != declared:
                raise PublishError("unknown")  # 중간에 끊겼다
            done = True
            return target
        except (OSError, http.client.HTTPException):
            raise PublishError("unknown") from None
        finally:
            conn.close()
            if not done and target is not None:
                target.unlink(missing_ok=True)


def open_source(client: GitHubClient, installation_id: int, repo_id: int, **options) -> SourceRepo:
    """읽기 전용 토큰을 받고 저장소의 지금 이름을 번호로 찾는다. 권한을 승인하지 않았으면 `actions_permission`."""
    try:
        jwt_token = app_jwt(client._app_id, client._private_key, int(client._clock.now().timestamp()))
    except AppKeyError:
        raise PublishError("app_key") from None
    reply = client._send(
        "POST",
        f"/app/installations/{int(installation_id)}/access_tokens",
        jwt_token,
        {"permissions": PERMISSIONS, "repository_ids": [int(repo_id)]},
    )
    if _ungranted(reply.status, reply.message):
        raise PublishError("actions_permission")
    if reply.status == 422:  # 설치에서 뺀 저장소
        raise PublishError("no_access")
    token = client._expect(reply, 201).get("token")
    if not isinstance(token, str) or not token:
        raise PublishError("unknown")
    listed = client._expect(client._send("GET", "/installation/repositories?per_page=100", token), 200)
    for item in _items(listed):
        name = item.get("full_name")
        if item.get("id") == repo_id and isinstance(name, str) and _FULL_NAME.fullmatch(name):
            if any(part in (".", "..") for part in name.split("/")):
                break
            branch = item.get("default_branch")
            return SourceRepo(
                client, token, name, repo_id=repo_id,
                default_branch=branch if isinstance(branch, str) else None, **options,
            )
    raise PublishError("no_access")
