"""E2E(Playwright) 전용 서버. 운영 서버가 아니다.

- 빌드한 클라이언트(client/build)를 FastAPI가 같은 출처에서 내려준다(운영과 같은 구성).
- 교수 로그인은 가짜 GitHub(누르면 바로 kim으로 로그인)이고, 메일은 실제로 보내지 않고 메모리(OutboxMailer)에 모은다.
- 테스트만 쓰는 경로 `GET /api/test/last-code?to=이메일`이 그 주소로 마지막에 보낸 코드를 알려 준다(plan: 메일은 OutboxMailer로 확인).
- 006 T027: 공개 기능은 가짜 GitHub 서버(server/tests/fake_github.py)에 연결돼 있다. 같은 프로세스에서 떠 있고,
  테스트만 쓰는 경로 `GET /api/test/github`(받은 모든 파일·커밋·규칙 위반)와 `POST /api/test/github/oauth-code`(새 인증 코드)가 있다.
- 실행할 때마다 새 임시 DB로 시작한다.

실행: python e2e/server.py <포트> [DB 파일]  (server/ 의 패키지가 설치된 파이썬으로)
DB 파일을 주면 그 파일을 쓴다(부하 측정 스크립트가 저장된 행을 세려고 쓴다).
"""

import base64
import importlib.util
import re
import sys
import tempfile
from pathlib import Path

import uvicorn
from fastapi import HTTPException

from app.auth import GitHubProfile
from app.config import Settings
from app.mail import OutboxMailer
from app.main import create_app

CLIENT_DIR = Path(__file__).resolve().parents[1]


def load_fake_github():
    """서버 시험이 쓰는 가짜 GitHub 서버를 파일 경로로 불러온다(이름이 아래 FakeGitHub와 겹치지 않게 별칭을 쓴다)."""
    path = CLIENT_DIR.parent / "server" / "tests" / "fake_github.py"
    spec = importlib.util.spec_from_file_location("e2e_fake_github", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.FakeGitHub


class FakeGitHub:
    def authorize_url(self, state: str, redirect_uri: str) -> str:
        return f"{redirect_uri}?code=kim&state={state}"

    def exchange(self, code: str, redirect_uri: str) -> GitHubProfile:
        if code == "lee":  # 008 T034: 다른 교수 거절을 보려면 콜백에 code=lee를 직접 준다
            return GitHubProfile(github_id=102, login="lee")
        return GitHubProfile(github_id=101, login="kim")


def build_app(port: int, db: Path | None = None, github=None):
    db = db or Path(tempfile.mkdtemp(prefix="e2e-")) / "app.db"
    settings = Settings(
        base_url=f"http://127.0.0.1:{port}",
        professor_github_ids=(101, 102),
        github_client_id="e2e",
        github_client_secret="e2e",
        server_secret="e2e-only-secret",
        database_path=db,
        client_dist=CLIENT_DIR / "build",
        github_app_id=github.app_id,
        github_app_slug="e2e-publisher",
        github_app_client_id="Iv1.e2e",
        github_app_client_secret="e2e-app-secret",
        github_app_private_key=github.key.private_pem,
    )
    mailer = OutboxMailer()
    app = create_app(
        settings, auth_provider=FakeGitHub(), mailer=mailer, github_api_url=github.url, github_web_url=github.url
    )
    routes_before = len(app.router.routes)

    @app.get("/api/test/github")
    def github_state():
        """가짜 GitHub가 받은 것: 머리 커밋의 파일, 모든 블롭(원문), 모든 커밋 메시지, 규칙 위반."""
        return {
            "url": github.url,
            "head_files": {p: base64.b64encode(c).decode() for p, c in github.head_files().items()},
            "blobs": [base64.b64encode(b).decode() for b in github.blobs.values()],
            "paths": sorted({p for tree in github.trees.values() for p in tree}),
            "commit_messages": [c["message"] for c in github.commits.values()],
            "violations": list(github.violations),
        }

    @app.post("/api/test/github/oauth-code")
    def github_oauth_code():
        """인증 코드는 한 번만 쓸 수 있어, 연결할 때마다 새로 받는다."""
        github.oauth_codes.add("e2e-code")
        return {"code": "e2e-code"}

    @app.get("/api/test/last-code")
    def last_code(to: str):
        for message in reversed(mailer.sent):
            if message.to == to:
                return {"code": re.search(r"\b(\d{6})\b", message.text).group(1)}
        raise HTTPException(status_code=404, detail="아직 보낸 메일이 없습니다.")

    added = app.router.routes[routes_before:]  # 테스트 전용 경로 셋을 클라이언트 라우트(모든 경로)보다 먼저
    del app.router.routes[routes_before:]
    app.router.routes[0:0] = added
    return app


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8799
    db = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    with load_fake_github()(other_repos={}) as github:  # 쓸 수 있는 저장소가 하나라 연결이 바로 끝난다
        uvicorn.run(build_app(port, db, github), host="127.0.0.1", port=port, log_level="warning")
