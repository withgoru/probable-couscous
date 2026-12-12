"""공개용 GitHub 앱의 사용자 인증과 연결에 쓰는 서명 쿠키(006 T012, AC2, C17).

사용자 토큰은 "이 교수가 이 설치를 갖고 있는가"를 확인하는 데만 쓰고 바로 버린다. 설정 주소의 `installation_id`는
위조할 수 있어 `GET /user/installations`의 목록만 믿는다.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import json
import urllib.error
import urllib.request
from datetime import datetime
from urllib.parse import urlencode

from app.auth import USER_AGENT, AuthError, HttpFn

WEB_URL = "https://github.com"
COOKIE_SECONDS = 600
_MAX_PAGES = 10


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:  # 토큰이 다른 주소로 따라가지 않게 한다
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _http(method: str, url: str, headers: dict[str, str], body: dict[str, str] | None) -> tuple[int, dict]:
    data = urlencode(body).encode() if body is not None else None
    if data is not None:
        headers = {**headers, "Content-Type": "application/x-www-form-urlencoded"}
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _OPENER.open(request, timeout=10) as response:
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as err:
        status, raw = err.code, err.read()
    try:
        payload = json.loads(raw or b"{}")
    except ValueError:
        payload = {}
    return status, payload if isinstance(payload, dict) else {}


class AppOAuth:
    def __init__(
        self,
        client_id: str,
        client_secret: str,
        *,
        app_id: str,
        slug: str,
        api_url: str,
        web_url: str = WEB_URL,
        http: HttpFn = _http,
    ) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._app_id = app_id
        self._slug = slug
        self._api_url = api_url.rstrip("/")
        self._web_url = web_url.rstrip("/")
        self._http = http

    def __repr__(self) -> str:
        return "AppOAuth()"

    @property
    def settings_url(self) -> str:
        """설치할 저장소를 더하거나 빼는 GitHub 화면."""
        return f"{self._web_url}/apps/{self._slug}/installations/new"

    @property
    def web_url(self) -> str:
        return self._web_url

    def install_url(self, state: str) -> str:
        return f"{self.settings_url}?{urlencode({'state': state})}"

    def authorize_url(self, state: str, redirect_uri: str) -> str:
        query = urlencode({"client_id": self._client_id, "redirect_uri": redirect_uri, "state": state})
        return f"{self._web_url}/login/oauth/authorize?{query}"

    def writable_repos(self, code: str, redirect_uri: str) -> dict[int, int]:
        """인증 코드로 이 교수가 **쓸 수 있는** 저장소를 읽는다. `{저장소 번호: 설치 번호}`.

        설치 목록에는 읽기만 되는 남의 설치도 나오므로, 저장소마다 `push` 권한을 확인한다.
        사용자 토큰은 돌려주지도 저장하지도 않는다.
        """
        try:
            status, body = self._http(
                "POST",
                f"{self._web_url}/login/oauth/access_token",
                {"Accept": "application/json", "User-Agent": USER_AGENT},
                {
                    "client_id": self._client_id,
                    "client_secret": self._client_secret,
                    "code": code,
                    "redirect_uri": redirect_uri,
                },
            )
            token = body.get("access_token")
            if status != 200 or "error" in body or not isinstance(token, str) or not token:
                raise AuthError("GitHub가 인증 코드를 받아들이지 않았습니다.")
            headers = {
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "User-Agent": USER_AGENT,
            }
            found: dict[int, int] = {}
            for installation in self._pages("/user/installations", "installations", headers):
                number = installation.get("id")
                if not isinstance(number, int) or str(installation.get("app_id")) != self._app_id:
                    continue
                for repo in self._pages(f"/user/installations/{number}/repositories", "repositories", headers):
                    permissions = repo.get("permissions")
                    if isinstance(repo.get("id"), int) and isinstance(permissions, dict) and permissions.get("push") is True:
                        found[repo["id"]] = number
        except (OSError, http.client.HTTPException) as err:
            raise AuthError("GitHub에 연결하지 못했습니다.") from err
        return found

    def _pages(self, path: str, key: str, headers: dict[str, str]) -> list[dict]:
        found: list[dict] = []
        for page in range(1, _MAX_PAGES + 1):
            status, body = self._http("GET", f"{self._api_url}{path}?per_page=100&page={page}", headers, None)
            items = body.get(key)
            if status != 200 or not isinstance(items, list):
                raise AuthError("GitHub 설치 정보를 읽지 못했습니다.")
            found += [i for i in items if isinstance(i, dict)]
            if len(items) < 100:
                break
        return found


def _key(client_secret: str, server_secret: str) -> bytes:
    # 앱의 비밀 값은 공개 기능이 켜져 있으면 항상 있다. 서버 비밀이 비어 있어도 위조할 수 없게 함께 쓴다
    return hmac.new(client_secret.encode(), b"publish-cookie\0" + server_secret.encode(), hashlib.sha256).digest()


def sign(data: dict, *, purpose: str, secrets: tuple[str, str], now: datetime) -> str:
    payload = {**data, "purpose": purpose, "expires": int(now.timestamp()) + COOKIE_SECONDS}
    body = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    return f"{body}.{hmac.new(_key(*secrets), body.encode(), hashlib.sha256).hexdigest()}"


def unsign(value: str | None, *, purpose: str, secrets: tuple[str, str], now: datetime) -> dict | None:
    """서명·용도·만료가 모두 맞으면 담은 값, 아니면 None."""
    body, _, signature = (value or "").partition(".")
    if not body or not signature.isascii():
        return None
    expected = hmac.new(_key(*secrets), body.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        return None
    data = json.loads(base64.urlsafe_b64decode(body))
    if data.get("purpose") != purpose or data.get("expires", 0) <= now.timestamp():
        return None
    return data
