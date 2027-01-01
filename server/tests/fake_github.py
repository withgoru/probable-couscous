"""가짜 GitHub 서버(테스트 도구, 006 T004). 실제 GitHub에 접속하지 않고 공개 기능의 GitHub 호출을 시험한다.

흉내 내는 것: 앱 JWT 검증과 설치 토큰 발급(`repository_ids`로 한정), 저장소 목록, 기본 브랜치 ref, 블롭·트리·커밋 만들기,
ref 갱신(빨리감기가 아니면 422), 최근 커밋 목록(올렸는지 모를 때 표식을 찾는 데 쓴다). 실패 주입: 임의 응답
(`inject`), 속도 제한(`rate_limit`), 요청을 처리하고도 응답이 사라지는 경우(`lose_response`), 다른 사람이 먼저 커밋한 경우
(`advance_head`).

자동 검사: 받은 모든 트리 항목이 `published/` 아래인지, ref를 강제로(`force`) 바꾸지 않았는지, 설치 토큰에 저장소가 한정됐는지를
기록한다. `assert_clean()`이 하나라도 걸리면 실패시킨다(plan 위험 6, 모든 통합 테스트가 끝날 때 부른다).
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Self
from urllib.parse import parse_qs, parse_qsl, unquote

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa


class _Server(ThreadingHTTPServer):
    request_queue_size = 128  # 블롭을 스레드 여러 개로 올려도 연결이 거절되지 않게 한다
    daemon_threads = True


@dataclass(frozen=True)
class RsaKey:
    private_pem: str
    public_pem: str


def make_rsa_key() -> RsaKey:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public = (
        key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    return RsaKey(private, public)


def call(
    method: str, url: str, token: str | None = None, body: Any = None, *, timeout: float = 10
) -> tuple[int, dict | list, dict[str, str]]:
    """테스트용 요청 도우미. 연결이 끊기면 urllib의 예외가 그대로 올라온다."""
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "fake-github-test"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status, raw, got = response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as err:
        status, raw, got = err.code, err.read(), dict(err.headers)
    return status, json.loads(raw or b"{}"), got


def _sha(*parts: str) -> str:
    return hashlib.sha1("\0".join(parts).encode()).hexdigest()


@dataclass
class _Injection:
    method: str
    pattern: re.Pattern
    status: int
    body: dict
    headers: dict[str, str]
    times: int


@dataclass
class FakeGitHub:
    app_id: str = "123456"
    key: RsaKey | None = None
    now: int | None = None  # None이면 JWT 만료를 검사하지 않는다
    installation_id: int = 777
    repo: str = "owner/repo"
    repo_id: int = 4242
    branch: str = "main"
    empty: bool = False
    # 앱이 설치된 다른 저장소(한정 발급 검사용)
    other_repos: dict[str, int] = field(default_factory=lambda: {"owner/other": 9999})

    def __post_init__(self) -> None:
        self.key = self.key or make_rsa_key()
        self._lock = threading.Lock()
        self.blobs: dict[str, bytes] = {}
        self.trees: dict[str, dict[str, str]] = {}  # 트리 번호 -> {경로: 블롭 번호}
        self.commits: dict[str, dict] = {}
        self.head: str | None = None
        self.tokens: dict[str, list[int] | None] = {}
        self.requests: list[tuple[str, str, Any]] = []
        self.violations: list[str] = []
        self._inject: list[_Injection] = []
        self._lose: list[list] = []  # [method, pattern, times]
        self._clock = 0
        self.private = True
        self.granted: set[str] = {"contents", "metadata", "actions"}  # 설치에서 교수가 승인한 권한(012)
        # 006 T012: 사용자 인증(OAuth)과 설치 목록
        self.oauth_codes: set[str] = {"good-code"}
        self.user_tokens: set[str] = set()
        self.user_installations: list[int] = [self.installation_id]
        self.readonly_tokens: set[str] = set()
        self.read_only_repos: set[str] = set()  # 사용자가 읽기만 할 수 있는 저장소 이름
        self.other_installations: list[dict] = []  # 다른 앱의 설치
        self.pages: dict | None = None  # None이면 Pages가 꺼져 있다(404)
        self.artifacts: list[dict] = []  # Actions 산출물(012)
        self.artifact_zips: dict[int, bytes] = {}
        self.before_ref_update: list = []  # ref 갱신 직전에 한 번씩 부른다(다른 사람이 먼저 커밋하는 상황)
        self.blob_delay = 0.0
        self.blob_peak = 0
        self._blobs_in_flight = 0
        self._flight_lock = threading.Lock()
        if not self.empty:
            self.advance_head({"README.md": b"# repo\n"}, "initial")

    # ---- 시작과 끝

    def __enter__(self) -> Self:
        self._server = _Server(("127.0.0.1", 0), self._handler())
        threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self._server.server_address[1]}"

    # ---- 시험에서 쓰는 조작

    def head_files(self) -> dict[str, bytes]:
        if self.head is None:
            return {}
        return {p: self.blobs[s] for p, s in self.trees[self.commits[self.head]["tree"]].items()}

    def advance_head(self, files: dict[str, bytes | None], message: str = "other commit") -> str:
        """다른 사람이 먼저 커밋한 것처럼 머리를 옮긴다(`None`은 지우기)."""
        with self._lock:
            tree = dict(self.trees[self.commits[self.head]["tree"]]) if self.head else {}
            for path, content in files.items():
                if content is None:
                    tree.pop(path, None)
                else:
                    sha = _sha("blob", path, str(len(self.blobs)), str(self._clock))
                    self.blobs[sha] = content
                    tree[path] = sha
            tree_sha = _sha("tree", json.dumps(tree, sort_keys=True))
            self.trees[tree_sha] = tree
            return self._add_commit(message, tree_sha, [self.head] if self.head else [])

    def add_artifact(
        self, data: bytes, *, name: str = "classroom-decks", branch: str | None = None,
        head_repo_id: int | None = None, expired: bool = False,
    ) -> int:
        """지금 머리 커밋에서 만들어진 Actions 산출물(012)."""
        number = 1000 + len(self.artifacts)
        self.artifacts.append({
            "id": number, "name": name, "size_in_bytes": len(data), "expired": expired,
            "workflow_run": {
                "id": number + 5000, "head_sha": self.head, "head_branch": branch or self.branch,
                "repository_id": self.repo_id, "head_repository_id": head_repo_id or self.repo_id,
            },
        })
        self.artifact_zips[number] = data
        return number

    def inject(
        self, method: str, pattern: str, status: int, body: dict | None = None,
        headers: dict[str, str] | None = None, times: int = 1,
    ) -> None:
        """조건에 맞는 다음 요청 `times`번에 정해 둔 응답을 준다(요청은 처리하지 않는다)."""
        self._inject.append(_Injection(method, re.compile(pattern), status, body or {}, headers or {}, times))

    def rate_limit(self, method: str = "POST", pattern: str = ".*", times: int = 1, *, secondary: bool = False) -> None:
        headers = {"Retry-After": "30"} if secondary else {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1800003600"}
        self.inject(method, pattern, 403, {"message": "API rate limit exceeded"}, headers, times)

    def lose_response(self, method: str, pattern: str, times: int = 1) -> None:
        """요청은 처리하지만 응답 없이 연결을 끊는다(올렸는지 모르는 경우)."""
        self._lose.append([method, re.compile(pattern), times])

    def assert_clean(self) -> None:
        assert not self.violations, f"가짜 GitHub 서버가 규칙 위반을 받았다: {self.violations}"

    def calls(self, method: str, pattern: str) -> list[Any]:
        rx = re.compile(pattern)
        return [b for m, p, b in self.requests if m == method and rx.search(p)]

    # ---- 내부 상태

    def _add_commit(self, message: str, tree: str, parents: list[str], *, move_head: bool = True) -> str:
        """커밋 만들기 API는 ref를 움직이지 않는다(ref 갱신이 올라가는 순간이다). 다른 사람의 커밋만 머리를 옮긴다."""
        self._clock += 1
        sha = _sha("commit", message, tree, ",".join(parents), str(self._clock))
        self.commits[sha] = {"tree": tree, "parents": parents, "message": message, "n": self._clock}
        if move_head:
            self.head = sha
        return sha

    def _repo_ids(self, token: str) -> list[int] | None:
        return self.tokens.get(token, [])

    def _all_repos(self) -> dict[str, int]:
        return {self.repo: self.repo_id, **self.other_repos}

    def _verify_app_jwt(self, bearer: str | None) -> bool:
        if not bearer:
            return False
        try:
            claims = jwt.decode(
                bearer, self.key.public_pem, algorithms=["RS256"], options={"verify_exp": False, "verify_iat": False}
            )
        except jwt.PyJWTError:
            return False
        if str(claims.get("iss")) != str(self.app_id):
            return False
        if self.now is not None:  # GitHub처럼 만료와 10분 한도를 검사한다
            return claims["iat"] <= self.now < claims["exp"] and claims["exp"] - claims["iat"] <= 600
        return True

    # ---- HTTP

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args: object) -> None:  # 시험 출력을 어지럽히지 않는다
                pass

            def _body(self) -> Any:
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                if self.headers.get("Content-Type", "").startswith("application/x-www-form-urlencoded"):
                    return dict(parse_qsl(raw.decode()))
                return json.loads(raw) if raw else None

            def _send(self, status: int, payload: Any, headers: dict[str, str] | None = None) -> None:
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)

            def _serve(self, method: str) -> None:
                path = self.path
                body = self._body()
                if method == "POST" and path.endswith("/git/blobs"):
                    with outer._flight_lock:
                        outer._blobs_in_flight += 1
                        outer.blob_peak = max(outer.blob_peak, outer._blobs_in_flight)
                    time.sleep(outer.blob_delay)
                    with outer._flight_lock:
                        outer._blobs_in_flight -= 1
                if method == "PATCH" and outer.before_ref_update:
                    outer.before_ref_update.pop(0)()
                with outer._lock:
                    outer.requests.append((method, path, body))
                    for inj in outer._inject:
                        if inj.times > 0 and inj.method == method and inj.pattern.search(path):
                            inj.times -= 1
                            return self._send(inj.status, inj.body, inj.headers)
                    status, payload, *extra = outer._route(method, path, body, self.headers.get("Authorization", ""))
                    lost = False
                    for entry in outer._lose:
                        if entry[2] > 0 and entry[0] == method and entry[1].search(path):
                            entry[2] -= 1
                            lost = True
                            break
                if lost:
                    self.close_connection = True
                    self.connection.close()
                    return
                self._send(status, payload, *extra)

            def do_GET(self) -> None:
                self._serve("GET")

            def do_POST(self) -> None:
                self._serve("POST")

            def do_PATCH(self) -> None:
                self._serve("PATCH")

            def do_PUT(self) -> None:
                self._serve("PUT")

            def do_DELETE(self) -> None:
                self._serve("DELETE")

        return Handler

    def _route(self, method: str, path: str, body: Any, auth: str) -> tuple[int, Any]:
        bearer = auth[7:] if auth.startswith("Bearer ") else None
        route, _, query = path.partition("?")
        params = {k: v[0] for k, v in parse_qs(query).items()}

        def page(items: list) -> list:
            size, number = int(params.get("per_page", 30)), int(params.get("page", 1))
            return items[(number - 1) * size : number * size]

        if route == "/login/oauth/access_token" and method == "POST":
            if (body or {}).get("code") not in self.oauth_codes:
                return 200, {"error": "bad_verification_code"}
            self.oauth_codes.discard(body["code"])  # 코드는 한 번만 쓴다
            token = f"ghu_fake_{len(self.user_tokens) + 1}"
            self.user_tokens.add(token)
            return 200, {"access_token": token, "token_type": "bearer"}

        if route == "/user/installations" and method == "GET":
            if bearer not in self.user_tokens:
                return 401, {"message": "Bad credentials"}
            found = self.other_installations + [{"id": i, "app_id": int(self.app_id)} for i in self.user_installations]
            return 200, {"total_count": len(found), "installations": page(found)}

        m = re.fullmatch(r"/app/installations/(\d+)/access_tokens", route)
        if m and method == "POST":
            if not self._verify_app_jwt(bearer):
                return 401, {"message": "A JSON web token could not be decoded"}
            if int(m.group(1)) != self.installation_id:
                return 404, {"message": "Not Found"}
            if not set((body or {}).get("permissions") or {}) <= self.granted:
                return 422, {"message": "The permissions requested are not granted to this installation."}
            ids = (body or {}).get("repository_ids")
            if ids and not set(ids) <= set(self._all_repos().values()):
                return 422, {"message": "There is at least one repository that does not exist or is not accessible to the parent installation."}
            token = f"ghs_fake_{len(self.tokens) + 1}"
            self.tokens[token] = list(ids) if ids else None
            if not ids and (body or {}).get("permissions") == {"metadata": "read"}:
                self.readonly_tokens.add(token)  # 저장소 목록만 읽는 토큰은 한정이 없어도 된다
            elif not ids:
                self.violations.append("설치 토큰이 저장소 한정(repository_ids) 없이 발급됐다")
            return 201, {"token": token, "expires_at": "2099-01-01T00:00:00Z", "permissions": {"contents": "write", "metadata": "read"}}

        m = re.fullmatch(r"/user/installations/(\d+)/repositories", route)
        if m and method == "GET":
            if bearer not in self.user_tokens or int(m.group(1)) not in self.user_installations:
                return 404, {"message": "Not Found"}
            repos = [
                {"id": i, "full_name": n, "permissions": {"pull": True, "push": n not in self.read_only_repos}}
                for n, i in self._all_repos().items()
            ]
            return 200, {"total_count": len(repos), "repositories": page(repos)}

        if bearer is None or bearer not in self.tokens:
            return 401, {"message": "Bad credentials"}
        allowed = self.tokens[bearer]
        if bearer in self.readonly_tokens and not (method == "GET" and route == "/installation/repositories"):
            self.violations.append(f"목록용 토큰을 다른 요청에 썼다: {method} {route}")

        def visible(full: str) -> bool:
            return allowed is None or self._all_repos()[full] in allowed

        if route == "/installation/repositories" and method == "GET":
            repos = [
                {"id": i, "full_name": n, "default_branch": self.branch, "private": self.private}
                for n, i in self._all_repos().items()
                if visible(n)
            ]
            return 200, {"total_count": len(repos), "repositories": page(repos)}

        m = re.fullmatch(r"/repos/([^/]+/[^/]+)(/.*)?", route)
        if not m:
            return 404, {"message": "Not Found"}
        full, rest = m.group(1), m.group(2) or ""
        if full not in self._all_repos() or not visible(full):
            return 404, {"message": "Not Found"}
        if full != self.repo:
            return 404, {"message": "Not Found"}

        if rest == "" and method == "GET":
            return 200, {"id": self.repo_id, "full_name": self.repo, "default_branch": self.branch}

        if rest == f"/git/ref/heads/{self.branch}" and method == "GET":
            if self.head is None:
                return 409, {"message": "Git Repository is empty."}
            return 200, {"ref": f"refs/heads/{self.branch}", "object": {"sha": self.head, "type": "commit"}}

        m = re.fullmatch(r"/contents/(.+)", rest)
        if m and method == "GET":
            sha = self.trees[self.commits[self.head]["tree"]].get(unquote(m.group(1))) if self.head else None
            return (404, {"message": "Not Found"}) if sha is None else (200, {"type": "file", "sha": sha})
        if m and method == "PUT":
            target = unquote(m.group(1))
            if not target.startswith("published/"):
                self.violations.append(f"내용 API 경로가 published/ 밖이다: {target}")
            if self.head is not None and target in self.trees[self.commits[self.head]["tree"]]:
                return 422, {"message": 'Invalid request. "sha" wasn\'t supplied.'}
            raw = base64.b64decode(body["content"])
            blob_sha = _sha("blob", hashlib.sha1(raw).hexdigest())
            self.blobs[blob_sha] = raw
            files = dict(self.trees[self.commits[self.head]["tree"]]) if self.head else {}
            files[target] = blob_sha
            tree_sha = _sha("tree", json.dumps(files, sort_keys=True))
            self.trees[tree_sha] = files
            sha = self._add_commit(body["message"], tree_sha, [self.head] if self.head else [])
            return 201, {"content": {"sha": blob_sha}, "commit": {"sha": sha}}

        if rest == "/pages" and method == "GET":
            return (404, {"message": "Not Found"}) if self.pages is None else (200, self.pages)
        if rest == "/pages":
            self.violations.append(f"Pages 설정을 바꾸려 했다: {method}")
            return 403, {"message": "Resource not accessible by integration"}

        if rest == "/git/blobs" and method == "POST":
            if self.head is None:
                return 409, {"message": "Git Repository is empty."}
            content = body["content"]
            raw = base64.b64decode(content) if body.get("encoding") == "base64" else content.encode()
            sha = _sha("blob", hashlib.sha1(raw).hexdigest())
            self.blobs[sha] = raw
            return 201, {"sha": sha}

        if rest == "/git/trees" and method == "POST":
            base_files = dict(self.trees.get(body.get("base_tree", ""), {}))
            for entry in body["tree"]:
                p = entry["path"]
                if not p.startswith("published/"):
                    self.violations.append(f"트리 항목이 published/ 밖이다: {p}")
                if entry.get("sha") is None:
                    if p not in base_files:
                        return 422, {"message": "GitRPC::BadObjectState"}
                    del base_files[p]
                elif entry["sha"] not in self.blobs:
                    return 422, {"message": "GitRPC::BadObjectState"}
                else:
                    base_files[p] = entry["sha"]
            sha = _sha("tree", json.dumps(base_files, sort_keys=True))
            self.trees[sha] = base_files
            return 201, {"sha": sha}

        if rest == "/actions/artifacts" and method == "GET":
            found = [a for a in reversed(self.artifacts) if params.get("name") in (None, a["name"])]
            return 200, {"total_count": len(found), "artifacts": page(found)}

        m = re.fullmatch(r"/actions/artifacts/(\d+)/zip", rest)
        if m and method == "GET":
            if int(m.group(1)) not in self.artifact_zips:
                return 404, {"message": "Not Found"}
            location = f"https://results.blob.core.windows.net/artifacts/{m.group(1)}?sig=secret"
            return 302, {}, {"Location": location}

        m = re.fullmatch(r"/git/blobs/([0-9a-f]+)", rest)
        if m and method == "GET":
            raw = self.blobs.get(m.group(1))
            if raw is None:
                return 404, {"message": "Not Found"}
            return 200, {"sha": m.group(1), "encoding": "base64", "content": base64.encodebytes(raw).decode()}

        m = re.fullmatch(r"/git/trees/([0-9a-f]+)", rest)
        if m and method == "GET":  # 트리 읽기(T017): 바로 아래만, `recursive`면 모든 파일. 커밋 번호도 받는다
            commit = self.commits.get(m.group(1))
            files = self.trees.get(commit["tree"] if commit else m.group(1))
            if files is None:
                return 404, {"message": "Not Found"}
            if params.get("recursive"):
                listing = [{"path": p, "type": "blob", "mode": "100644", "sha": s} for p, s in sorted(files.items())]
            else:
                listing, seen = [], set()
                for p, s in sorted(files.items()):
                    head, _, tail = p.partition("/")
                    if tail and head not in seen:
                        seen.add(head)
                        sub = {k[len(head) + 1 :]: v for k, v in files.items() if k.startswith(head + "/")}
                        sub_sha = _sha("tree", json.dumps(sub, sort_keys=True))
                        self.trees[sub_sha] = sub
                        listing.append({"path": head, "type": "tree", "mode": "040000", "sha": sub_sha})
                    elif not tail:
                        listing.append({"path": p, "type": "blob", "mode": "100644", "sha": s})
            return 200, {"sha": m.group(1), "tree": listing, "truncated": False}

        m = re.fullmatch(r"/git/commits/([0-9a-f]+)", rest)
        if m and method == "GET":
            c = self.commits.get(m.group(1))
            if c is None:
                return 404, {"message": "Not Found"}
            return 200, {"sha": m.group(1), "tree": {"sha": c["tree"]}, "message": c["message"]}

        if rest == "/git/commits" and method == "POST":
            if body["tree"] not in self.trees:
                return 422, {"message": "Tree SHA does not exist"}
            for parent in body.get("parents", []):
                if parent not in self.commits:
                    return 422, {"message": "Parent does not exist"}
            return 201, {"sha": self._add_commit(body["message"], body["tree"], body.get("parents", []), move_head=False)}

        if rest == f"/git/refs/heads/{self.branch}" and method == "PATCH":
            if body.get("force"):
                self.violations.append("ref를 강제로(force) 바꾸려 했다")
            sha = body["sha"]
            if sha not in self.commits:
                return 422, {"message": "Object does not exist"}
            if self.head is not None and self.head not in self._ancestors(sha):
                return 422, {"message": "Update is not a fast forward"}
            self.head = sha
            return 200, {"ref": f"refs/heads/{self.branch}", "object": {"sha": sha}}

        if rest == "/commits" and method == "GET":
            per_page = int(params.get("per_page", 30))
            number = int(params.get("page", 1))
            chain, sha = [], self.head
            while sha is not None and len(chain) < per_page * number:
                chain.append({"sha": sha, "commit": {"message": self.commits[sha]["message"], "committer": {"date": f"2026-12-09T00:{self.commits[sha]['n'] % 60:02d}:00Z"}}})
                parents = self.commits[sha]["parents"]
                sha = parents[0] if parents else None
            return 200, chain[(number - 1) * per_page :]

        m = re.fullmatch(r"/commits/([0-9a-f]+)", rest)
        if m and method == "GET":  # 올렸는지 모를 때 그 커밋이 바꾼 파일을 읽는다
            c = self.commits.get(m.group(1))
            if c is None:
                return 404, {"message": "Not Found"}
            after = self.trees[c["tree"]]
            before = self.trees[self.commits[c["parents"][0]]["tree"]] if c["parents"] else {}
            changed = [{"filename": p, "sha": s, "status": "modified" if p in before else "added"}
                       for p, s in sorted(after.items()) if before.get(p) != s]
            changed += [{"filename": p, "sha": before[p], "status": "removed"} for p in sorted(before) if p not in after]
            return 200, {"sha": m.group(1), "files": changed}

        return 404, {"message": "Not Found"}

    def _ancestors(self, sha: str) -> set[str]:
        seen, stack = set(), [sha]
        while stack:
            cur = stack.pop()
            if cur in seen:
                continue
            seen.add(cur)
            stack.extend(self.commits[cur]["parents"])
        return seen
