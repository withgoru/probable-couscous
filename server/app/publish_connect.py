"""저장소 연결(006 T012, plan "인터페이스" HTTP 연결, AC2·AC3·AC4·AC6·AC18의 README 예외).

흐름: `install` → GitHub 인증 → `setup`(설치가 있으면 카드로, 없으면 설치 화면에 갔다가 다시 `setup`) → 카드에서
`repos` 중 하나를 `link`. 이미 설치한 교수는 설치 화면에서 돌아온다는 보장이 없어 인증을 먼저 거친다(사용자 결정,
notes/T012). 연결 기록은 `publish_links`에 추가만 한다(C6). GitHub 호출은 쓰기 트랜잭션 밖에서 한다.
"""

from __future__ import annotations

import hmac
import re
import sqlite3
from dataclasses import dataclass
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel

from app.auth import AuthError, new_token
from app.authz import Action, Granted, _deny, decide, guard, guard_account
from app.classrooms import load_classroom
from app.config import PUBLISH_NOT_CONFIGURED
from app.db import get_db, transaction
from app.publish_github import GitHubClient, PublishError, Repo
from app.publish_oauth import COOKIE_SECONDS, WEB_URL, AppOAuth, sign, unsign
from app.publish_state import SessionState, checking_ids, session_states

router = APIRouter()

README = "# published\n\n수업 자료를 공개하는 폴더입니다.\n강의 상호작용 도구가 이 폴더에만 파일을 올립니다.\n"
MADE_README = "빈 저장소라 published/README.md를 만들었습니다."
EXPIRED = "GitHub 확인 시간이 지났습니다. '저장소 연결'을 다시 눌러 주세요."
NOT_LISTED = "고를 수 없는 저장소입니다. GitHub 설치 설정에서 저장소를 추가한 뒤 다시 골라 주세요."
UNREACHABLE = "저장소에 접근할 수 없습니다. GitHub에서 설치 상태를 확인하고 다시 연결해 주세요."
APP_KEY = (
    "서버의 GitHub 앱 개인 키를 읽을 수 없습니다. 서버 .env의 GITHUB_APP_PRIVATE_KEY가 PEM 형식인지"
    " (한 줄로 쓸 때는 줄바꿈을 \\n으로) 확인하고 서버를 다시 시작해 주세요."
)
UNKNOWN = "저장소 상태를 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요."
RATE_LIMITED = "GitHub가 잠시 요청을 막았습니다. 잠시 뒤 다시 눌러 주세요."

STATE_COOKIE = "publish_state"
STATE_PATH = "/api/publish/github"
SETUP_COOKIE = "publish_setup"
SETUP_PATH = "/api/classrooms"



@dataclass(frozen=True)
class Flow:
    """단일 콜백을 함께 쓰는 연결 흐름(012 T004). state 쿠키의 `flow`가 어느 것인지 담는다."""

    name: str
    action: Action
    back: str  # 돌아갈 화면. `{}`에 강좌 번호
    cookie: str  # 저장소 고르기 쿠키
    purpose: str  # 그 쿠키의 서명 용도


PUBLISH = Flow("publish", Action.PUBLISH_RUN, "/courses/{}/publish?publish=", SETUP_COOKIE, "setup")
SOURCE = Flow(
    "slidev_source", Action.SLIDEV_SYNC_RUN, "/courses/{}/settings?source=", "slidev_source_setup", "source_setup"
)
FLOWS = {flow.name: flow for flow in (PUBLISH, SOURCE)}

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ReadGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_READ, load_classroom))]
RunGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_RUN, load_classroom))]


def _configured(request: Request) -> tuple[GitHubClient, AppOAuth]:
    github, oauth = request.app.state.publish_github, request.app.state.publish_oauth
    if github is None:
        raise HTTPException(status_code=503, detail=PUBLISH_NOT_CONFIGURED)
    return github, oauth


def _signing(request: Request) -> dict:
    settings = request.app.state.settings
    return {
        "secrets": (settings.github_app_client_secret, settings.server_secret),
        "now": request.app.state.clock.now(),
    }


def _set_cookie(request: Request, response: Response, name: str, value: str, path: str) -> None:
    response.set_cookie(
        name, value, max_age=COOKIE_SECONDS, httponly=True, samesite="lax", path=path,
        secure=request.app.state.settings.base_url.lower().startswith("https://"),
    )


def _redirect_uri(request: Request) -> str:
    return request.app.state.settings.base_url.rstrip("/") + STATE_PATH + "/setup"


def _to_github(
    request: Request, classroom_id: int, professor: int, *, installing: bool, flow: Flow = PUBLISH
) -> RedirectResponse:
    _, oauth = _configured(request)
    state = new_token()
    cookie = sign(
        {"state": state, "classroom": classroom_id, "professor": professor, "installing": installing, "flow": flow.name},
        purpose="state",
        **_signing(request),
    )
    url = oauth.install_url(state) if installing else oauth.authorize_url(state, _redirect_uri(request))
    response = RedirectResponse(url, status_code=302)
    _set_cookie(request, response, STATE_COOKIE, cookie, STATE_PATH)
    return response


@router.get("/api/publish/github/install")
def install(request: Request, granted: RunGuard):
    return _to_github(request, granted.resource.id, granted.actor.github_id, installing=False)


@router.get("/api/publish/github/setup")
def setup(
    request: Request,
    granted: Annotated[Granted, Depends(guard_account(Action.ME_READ))],
    db: Db,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    installation_id: int | None = None,
):
    _, oauth = _configured(request)
    started = unsign(request.cookies.get(STATE_COOKIE), purpose="state", **_signing(request))

    def back(path: str) -> RedirectResponse:
        response = RedirectResponse(path, status_code=302)
        response.delete_cookie(STATE_COOKIE, path=STATE_PATH)  # state는 한 번만 쓴다
        return response

    if (
        started is None
        or not state
        or not hmac.compare_digest(started["state"].encode(), state.encode())
        or started["professor"] != granted.actor.github_id
    ):
        return back("/courses?publish=expired")
    classroom_id = started["classroom"]
    flow = FLOWS[started.get("flow", PUBLISH.name)]
    card = flow.back.format(classroom_id)
    classroom = load_classroom(classroom_id, db)
    if classroom is None or not decide(granted.actor, flow.action, classroom):
        return back(card + "refused")
    if error:
        return back(card + ("cancelled" if error == "access_denied" else "github"))
    if not code:
        return back(card + "github")
    try:
        found = oauth.writable_repos(code, _redirect_uri(request))
    except AuthError:
        return back(card + "github")

    if installation_id is not None:  # 위조할 수 있는 값이라 교수의 설치 목록에 있을 때만 쓴다
        found = {repo: i for repo, i in found.items() if i == installation_id}
    if not found:
        if installation_id is None and not started["installing"]:
            return _to_github(request, classroom_id, granted.actor.github_id, installing=True, flow=flow)
        return back(card + "not_installed")
    response = back(card + "choose")
    now = request.app.state.clock.now().timestamp()
    grants: dict = request.app.state.publish_grants
    for old in [key for key, (expires, _) in list(grants.items()) if expires <= now]:
        grants.pop(old, None)
    grant = new_token()
    grants[grant] = (now + COOKIE_SECONDS, found)
    cookie = sign(
        {"classroom": classroom_id, "professor": granted.actor.github_id, "grant": grant},
        purpose=flow.purpose,
        **_signing(request),
    )
    _set_cookie(request, response, flow.cookie, cookie, SETUP_PATH)
    return response


def _allowed(request: Request, granted: Granted, flow: Flow = PUBLISH) -> dict[int, int]:
    """방금 인증에서 확인한, 이 교수가 쓸 수 있는 저장소 `{저장소 번호: 설치 번호}`. 메모리에만 10분 둔다."""
    data = unsign(request.cookies.get(flow.cookie), purpose=flow.purpose, **_signing(request))
    if data is None or data["classroom"] != granted.resource.id or data["professor"] != granted.actor.github_id:
        raise HTTPException(status_code=409, detail=EXPIRED)
    entry = request.app.state.publish_grants.get(data["grant"])
    if entry is None:  # 서버를 다시 시작했다
        raise HTTPException(status_code=409, detail=EXPIRED)
    return entry[1]


def _github_failure(err: PublishError) -> HTTPException:
    message = {"no_access": UNREACHABLE, "rate_limit": RATE_LIMITED, "app_key": APP_KEY}.get(err.code, UNKNOWN)
    return HTTPException(status_code=502, detail=message)


def _visibility(private: bool | None) -> str:
    return "unknown" if private is None else "private" if private else "public"


@router.get("/api/classrooms/{classroom_id}/publish/repos")
def repositories(request: Request, granted: RunGuard):
    github, oauth = _configured(request)
    allowed = _allowed(request, granted)
    try:
        repos = [
            r for i in sorted(set(allowed.values())) for r in github.installation_repos(i) if allowed.get(r.id) == i
        ]
    except PublishError as err:
        raise _github_failure(err) from None
    return JSONResponse(
        {
            "repos": [{"id": r.id, "name": r.name, "visibility": _visibility(r.private)} for r in repos],
            "settings_url": oauth.settings_url,
        },
        headers={"Cache-Control": "no-store"},
    )


class LinkBody(BaseModel):
    repo_id: int


def current_link(db: sqlite3.Connection, classroom_id: int) -> sqlite3.Row | None:
    """지금 연결. 강좌의 마지막 기록이 `connect`일 때만 있다."""
    row = db.execute(
        "SELECT * FROM publish_links WHERE classroom_id = ? ORDER BY id DESC LIMIT 1", (classroom_id,)
    ).fetchone()
    return row if row is not None and row["kind"] == "connect" else None


def _add_link(
    db: sqlite3.Connection, classroom_id: int, kind: str, installation: int, repo_id: int, name: str,
    reason: str | None, now: str,
) -> None:
    db.execute(
        "INSERT INTO publish_links(classroom_id, kind, installation_id, repo_id, repo_name, reason, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (classroom_id, kind, installation, repo_id, name, reason, now),
    )


def _first_commit(repo: Repo) -> bool:
    """빈 저장소면 안내 파일 하나로 시작한다. 만들었으면 참, 커밋이 이미 있으면 거짓."""
    if repo.head() is not None:
        return False
    try:
        repo.create_readme(README)
    except PublishError as err:
        if not (err.uncertain and repo.has_readme()):  # 응답만 사라졌을 수 있다
            raise
    return True


@router.post("/api/classrooms/{classroom_id}/publish/link")
def connect_repository(body: LinkBody, request: Request, granted: RunGuard, db: Db):
    github, _ = _configured(request)
    chosen = _allowed(request, granted).get(body.repo_id)
    if chosen is None:
        raise HTTPException(status_code=422, detail=NOT_LISTED)
    try:
        if all(r.id != body.repo_id for r in github.installation_repos(chosen)):
            raise HTTPException(status_code=422, detail=NOT_LISTED)  # 그사이 설치에서 뺐다
        repo = github.open(chosen, body.repo_id)
        readme_created = _first_commit(repo)
    except PublishError as err:
        raise _github_failure(err) from None

    classroom_id = granted.resource.id
    now = request.app.state.clock.now().isoformat()
    with transaction(db):
        decision = decide(granted.actor, Action.PUBLISH_RUN, load_classroom(classroom_id, db))
        if not decision:
            raise _deny(decision)  # GitHub를 부르는 사이 보관됐다
        current = current_link(db, classroom_id)
        same = current is not None and (current["installation_id"], current["repo_id"]) == (chosen, body.repo_id)
        if current is not None and not same:
            _add_link(
                db, classroom_id, "disconnect", current["installation_id"], current["repo_id"],
                current["repo_name"], "change", now,
            )
        if not same:
            _add_link(db, classroom_id, "connect", chosen, body.repo_id, repo.full_name, None, now)
    return {
        "repo": repo.full_name,
        "visibility": _visibility(repo.private),
        "readme_created": readme_created,
        "message": MADE_README if readme_created else None,
    }


@router.delete("/api/classrooms/{classroom_id}/publish/link", status_code=204)
def disconnect_repository(request: Request, granted: RunGuard, db: Db):
    classroom_id = granted.resource.id
    now = request.app.state.clock.now().isoformat()
    with transaction(db):
        current = current_link(db, classroom_id)
        if current is not None:
            _add_link(
                db, classroom_id, "disconnect", current["installation_id"], current["repo_id"],
                current["repo_name"], None, now,
            )
    return Response(status_code=204)


def open_connection(github: GitHubClient | None, link: sqlite3.Row) -> tuple[dict, Repo | None]:
    """연결 상태와 공개 여부는 볼 때마다 읽고 저장하지 않는다. 이름이 바뀌었으면 지금 이름을 보인다. 열었으면 저장소도 돌려준다."""
    name, status, visibility, message, repo = link["repo_name"], "unknown", "unknown", None, None
    if github is not None:
        try:
            repo = github.open(link["installation_id"], link["repo_id"])
            name, status, visibility = repo.full_name, "connected", _visibility(repo.private)
        except PublishError as err:
            status, message = {
                "no_access": ("unreachable", UNREACHABLE),
                "app_key": ("unknown", APP_KEY),
            }.get(err.code, ("unknown", UNKNOWN))
    return {"repo": name, "status": status, "visibility": visibility, "message": message}, repo


def _connection(github: GitHubClient | None, link: sqlite3.Row) -> dict:
    return open_connection(github, link)[0]


SHA = re.compile(r"[0-9a-f]{40}")


def _session_card(web: str, link: sqlite3.Row | None, session_id: int, got: SessionState) -> dict:
    """회차 한 줄. 주소는 공개 상태가 있고 지금 연결이 있을 때만 만든다(저장소 이름은 연결 때 적은 값)."""
    commit_url = folder_url = None
    if got.commit_sha is not None and got.folder is not None and link is not None and SHA.fullmatch(got.commit_sha):
        base = f"{web}/{quote(link['repo_name'], safe='/')}"
        commit_url = f"{base}/commit/{got.commit_sha}"
        folder_url = f"{base}/tree/{got.commit_sha}/{quote(got.folder, safe='/')}"
    return {
        "session_id": session_id,
        "state": got.state,
        "last_published_at": got.last_published_at,
        "commit_url": commit_url,
        "folder_url": folder_url,
    }


@router.get("/api/classrooms/{classroom_id}/publish")
def publish_card(request: Request, granted: ReadGuard, db: Db):
    github, oauth = request.app.state.publish_github, request.app.state.publish_oauth
    link = current_link(db, granted.resource.id)
    web = WEB_URL if oauth is None else oauth.web_url
    states = session_states(db, granted.resource.id, None if link is None else link["id"], checking_ids(request))
    return JSONResponse(
        {
            "configured": github is not None,
            "message": None if github is not None else PUBLISH_NOT_CONFIGURED,
            "connection": None if link is None else _connection(github, link),
            "settings_url": None if oauth is None else oauth.settings_url,
            "sessions": [_session_card(web, link, sid, got) for sid, got in states.items()],
        },
        headers={"Cache-Control": "no-store"},
    )
