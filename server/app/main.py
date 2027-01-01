"""FastAPI 앱 조립. 클라이언트 빌드 결과를 같은 서버가 `/`에서 내려준다(같은 출처)."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse

from app.assistant_entry import router as assistant_entry_router
from app.assistants import router as assistants_router
from app.attendance import router as attendance_router
from app.attendance_core import WrongCodeLimiter
from app.auth import AuthProvider, GitHubProvider
from app.chat import router as chat_router
from app.chat_core import SendLimiter
from app.chat_messages import backfill_missing_listing
from app.chat_release import ChatReleaser
from app.chat_words import router as chat_words_router
from app.class_state import router as class_state_router
from app.classrooms import router as classrooms_router
from app.clock import Clock, SystemClock
from app.config import Settings, load_settings
from app.course_pdfs import router as course_pdfs_router
from app.db import MIGRATIONS_DIR, ConnectionPool, connect, migrate
from app.deck_files import router as deck_files_router
from app.deck_store import DeckStore
from app.decks import router as decks_router
from app.identity_lookups import router as identity_lookups_router
from app.invites import router as invites_router
from app.join import router as join_router
from app.join_requests import router as join_requests_router
from app.mail import Mailer, MailWorker, OutboxMailer
from app.participation import router as participation_router
from app.pdf_jobs import PdfBackfill
from app.pending_auth import router as pending_auth_router
from app.publish_connect import router as publish_connect_router
from app.publish_github import API_URL, GitHubClient
from app.publish_oauth import WEB_URL, AppOAuth
from app.publish_pdf import PdfStore
from app.publish_preview import router as publish_preview_router
from app.publish_records import router as publish_records_router
from app.publish_run import PublishRunner
from app.publish_run import router as publish_run_router
from app.purge import PurgeJob
from app.quiz_notify import QuizTallyNotifier
from app.quizzes import router as quizzes_router
from app.realtime import InMemoryRoomBus, RoomBus
from app.resend import mailer_from_settings
from app.routes_auth import router as auth_router
from app.session_items import router as session_items_router
from app.session_lifecycle import router as session_lifecycle_router
from app.session_pdfs import router as session_pdfs_router
from app.sessions import router as sessions_router
from app.slide_files import router as slide_files_router
from app.slidev_source import router as slidev_sync_router
from app.slidev_source_connect import router as slidev_source_router
from app.ws_admin import router as ws_admin_router
from app.ws_class import Presence
from app.ws_class import router as ws_class_router
from app.ws_heartbeat import HEARTBEAT_SECONDS

log = logging.getLogger(__name__)
NOT_BUILT = "클라이언트가 아직 빌드되지 않았습니다. client 폴더에서 npm run build를 실행하세요."
BAD_ORIGIN = "허용되지 않은 출처의 요청입니다. 서비스 주소에서 다시 시도해 주세요."
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
GUARDED_PREFIXES = {"api", "decks", "ws"}


def _safe_file(dist: Path, relative: str) -> Path | None:
    """dist 밖으로 나가는 경로는 파일로 인정하지 않는다."""
    root = dist.resolve()
    candidate = (root / relative).resolve()
    if candidate.is_file() and candidate.is_relative_to(root):
        return candidate
    return None


def _origin_of(url: str) -> str:
    parts = urlparse(url)
    return f"{parts.scheme}://{parts.netloc}"


def create_app(
    settings: Settings | None = None,
    clock: Clock | None = None,
    auth_provider: AuthProvider | None = None,
    mailer: Mailer | None = None,
    start_mail_worker: bool = True,
    bus: RoomBus | None = None,
    start_purge_job: bool | None = None,
    start_chat_releaser: bool | None = None,
    start_publish_recovery: bool | None = None,
    start_pdf_backfill: bool | None = None,
    publish_recovery_interval: float = 60.0,
    github_api_url: str = API_URL,
    github_web_url: str = WEB_URL,
    publish_sleep: Callable[[float], None] = time.sleep,
) -> FastAPI:
    settings = settings or load_settings()
    clock = clock or SystemClock()
    if auth_provider is None and settings.github_client_id and settings.github_client_secret:
        auth_provider = GitHubProvider(settings.github_client_id, settings.github_client_secret)

    mailer = mailer or mailer_from_settings(settings)  # 키가 없으면 메모리에만 모은다
    mail_worker = MailWorker(
        lambda: connect(settings.database_path), mailer, settings.server_secret, clock, settings.mail_rate_per_sec
    )
    # 보관 6개월 뒤 개인정보 정리(C11). 따로 정하지 않으면 메일 작업과 같이 켜고 끈다(테스트는 둘 다 끈다)
    purge_job = PurgeJob(lambda: connect(settings.database_path), clock, pdf_root=settings.pdf_root)
    run_purge = start_mail_worker if start_purge_job is None else start_purge_job
    # 004 학생 글을 공개 시각에 보내는 작업. 따로 정하지 않으면 메일 작업과 같이 켜고 끈다(테스트는 끄고 직접 부른다).
    # 버스는 그때그때 앱에서 읽는다(테스트가 바꿔 끼운다. app은 아래에서 만들어진다)
    chat_releaser = ChatReleaser(lambda: connect(settings.database_path), lambda: app.state.bus, clock)
    run_chat_releaser = start_mail_worker if start_chat_releaser is None else start_chat_releaser
    run_publish_recovery = start_mail_worker if start_publish_recovery is None else start_publish_recovery
    # 005 퀴즈 응답 수 알림(200ms 묶음). 채팅 공개 작업과 같이 켜고 끈다(테스트는 끄고 flush_due()를 직접 부른다)
    quiz_notifier = QuizTallyNotifier(lambda: connect(settings.database_path), lambda: app.state.bus, clock)

    # 011 회차 PDF 배경 생성. 따로 정하지 않으면 메일 작업과 같이 켜고 끈다(테스트는 끄고 run_once()를 직접 부른다)
    pdf_backfill = PdfBackfill(
        lambda: connect(settings.database_path), PdfStore(settings.pdf_root), lambda: app.state.bus, clock
    )
    run_pdf_backfill = start_mail_worker if start_pdf_backfill is None else start_pdf_backfill

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        # 서버가 뜰 때마다 DB를 열어 아직 적용하지 않은 마이그레이션을 적용한다(C13)
        conn = connect(settings.database_path)
        try:
            migrate(conn, MIGRATIONS_DIR, clock)
            backfill_missing_listing(conn)  # T001~T002 사이 chat_listing 없이 쓰인 옛 글 정리(007 T004)
        finally:
            conn.close()
        if isinstance(mailer, OutboxMailer):
            log.warning("메일 발송이 설정되지 않아 메일을 실제로 보내지 않고 메모리에만 모읍니다. 학생은 교수 대체 경로로 입장합니다.")
        # 아직 공개 시각이 오지 않은 학생 글을 다시 맡는다(C13). 테스트는 작업을 끄고 release_due()를 직접 부른다
        chat_releaser.load_pending()
        if start_mail_worker:
            mail_worker.start()
        if run_chat_releaser:
            chat_releaser.start()
            quiz_notifier.start()
        if run_purge:
            purge_job.start()
        if run_pdf_backfill:
            pdf_backfill.start()
        if run_publish_recovery and app.state.publish_runner is not None:
            app.state.publish_runner.start_recovery()  # 올렸는지 모르는 시도를 확인한다(006 T016)
        try:
            yield
        finally:
            try:
                chat_releaser.stop()  # 먼저 멈춘다(다른 작업이 멈추다 오류를 내도 남지 않게)
                quiz_notifier.stop()
                mail_worker.stop()
                purge_job.stop()
                pdf_backfill.stop()
                if app.state.publish_runner is not None:
                    app.state.publish_runner.shutdown()
            finally:
                app.state.db_pool.close()  # 위에서 멈추다 오류가 나도 닫는다

    app = FastAPI(title="강의 상호작용 도구", docs_url="/api/docs", redoc_url=None,
                  openapi_url="/api/openapi.json", swagger_ui_oauth2_redirect_url=None,
                  lifespan=lifespan)
    app.state.settings = settings
    app.state.db_pool = ConnectionPool(settings.database_path)  # 요청용 연결(#518)
    app.state.clock = clock
    app.state.mailer = mailer
    app.state.bus = bus or InMemoryRoomBus()
    app.state.attendance_limiter = WrongCodeLimiter()  # 003 틀린 코드 제한(메모리, plan 위험 5)
    app.state.chat_limiter = SendLimiter()  # 004 학생 보내기 3초 제한(메모리)
    app.state.chat_releaser = chat_releaser
    app.state.quiz_notifier = quiz_notifier
    app.state.heartbeat_seconds = HEARTBEAT_SECONDS  # 002 T053. 테스트가 짧게 바꾼다
    app.state.presence = Presence()  # 수업 화면의 따라가기 현황(메모리, DB에 쓰지 않는다)
    app.state.mail_worker = mail_worker
    app.state.purge_job = purge_job
    app.state.pdf_backfill = pdf_backfill
    app.state.deck_store = DeckStore(
        settings.deck_root, settings.deck_max_unzipped_bytes, settings.deck_max_files
    )  # 슬라이드 묶음 파일(002)
    app.state.pdf_store = PdfStore(settings.pdf_root)  # 회차 슬라이드 PDF(006)
    # 006 공개용 GitHub 앱. 설정이 없으면 None이고 수업 기능에는 영향이 없다. 화면 앞에서 기다리는 요청이라 다시 보내지 않는다
    app.state.publish_github = app.state.publish_oauth = app.state.publish_runner = None
    app.state.slidev_source_options = {}  # 012 산출물 저장소 접속. 시험이 바꿔 끼운다
    app.state.slidev_sync_busy = set()  # 동기화 중인 강좌(단일 프로세스)
    app.state.slidev_sync_lock = threading.Lock()
    app.state.publish_grants = {}  # 연결할 때 확인한 저장소(메모리, 10분)
    if settings.publish_configured:
        app.state.publish_github = GitHubClient(
            settings.github_app_id, settings.github_app_private_key,
            clock=clock, api_url=github_api_url, timeout=15, retries=False,
        )
        # 올리는 스레드용: 속도 제한을 기다리고 다시 보낸다(사람이 기다리는 요청이 아니다)
        app.state.publish_runner = PublishRunner(
            lambda: connect(settings.database_path),
            GitHubClient(
                settings.github_app_id, settings.github_app_private_key,
                clock=clock, api_url=github_api_url, sleep=publish_sleep,
            ),
            clock,
            recovery_interval=publish_recovery_interval,
        )
        app.state.publish_oauth = AppOAuth(
            settings.github_app_client_id, settings.github_app_client_secret,
            app_id=settings.github_app_id, slug=settings.github_app_slug,
            api_url=github_api_url, web_url=github_web_url,
        )
    app.state.auth_provider = auth_provider  # 설정이 없으면 None. 로그인 시작이 안내와 함께 503을 준다
    allowed_origin = _origin_of(settings.base_url)
    app.state.allowed_origin = allowed_origin

    @app.middleware("http")
    async def check_origin(request: Request, call_next):
        # 변경 요청(POST, PUT, PATCH, DELETE)은 서비스 주소에서 온 것만 받는다. SameSite=Lax에 더한 두 번째 방어
        if request.method in MUTATING and request.headers.get("origin") != allowed_origin:
            return JSONResponse(status_code=403, content={"detail": BAD_ORIGIN})
        return await call_next(request)

    # 아래의 모든 경로를 받는 클라이언트 라우트보다 먼저 등록한다
    app.include_router(auth_router)
    app.include_router(classrooms_router)
    app.include_router(attendance_router)
    app.include_router(chat_router)
    app.include_router(chat_words_router)
    app.include_router(quizzes_router)
    app.include_router(participation_router)
    app.include_router(identity_lookups_router)
    app.include_router(invites_router)
    app.include_router(assistants_router)
    app.include_router(assistant_entry_router)
    app.include_router(join_router)
    app.include_router(join_requests_router)
    app.include_router(pending_auth_router)
    app.include_router(sessions_router)
    app.include_router(session_lifecycle_router)
    app.include_router(class_state_router)
    app.include_router(session_items_router)
    app.include_router(ws_class_router)
    app.include_router(decks_router)
    app.include_router(deck_files_router)
    app.include_router(session_pdfs_router)
    app.include_router(slide_files_router)
    app.include_router(course_pdfs_router)
    app.include_router(publish_connect_router)
    app.include_router(publish_preview_router)
    app.include_router(publish_run_router)
    app.include_router(publish_records_router)
    app.include_router(slidev_source_router)
    app.include_router(slidev_sync_router)
    app.include_router(ws_admin_router)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/{full_path:path}", include_in_schema=False)
    def client_app(full_path: str):
        # API, 슬라이드 묶음, 수업 연결 주소는 화면 대체 경로로 빠지지 않는다. 전용 라우트(권한 판단 있음)가
        # 없으면 404다(C8, fail closed)
        if full_path.split("/", 1)[0] in GUARDED_PREFIXES:
            raise HTTPException(status_code=404, detail="찾을 수 없는 API 주소입니다.")
        dist = settings.client_dist
        asset = _safe_file(dist, full_path) if full_path else None
        if asset is not None:
            return FileResponse(asset)
        index = _safe_file(dist, "index.html")
        if index is None:
            raise HTTPException(status_code=503, detail=NOT_BUILT)
        return FileResponse(index)

    return app
