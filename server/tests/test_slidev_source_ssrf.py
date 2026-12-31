"""012 T005: Actions 산출물 다운로드의 SSRF 방어와 스트리밍 상한(AC2, AC5, AC15). 가짜 HTTP 서버를 쓴다."""

import http.client
import json
import socket
import ssl
import threading
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app import slidev_source_github as source
from app.clock import ManualClock
from app.publish_github import GitHubClient, PublishError

pytestmark = pytest.mark.constitution  # C3, C12

GOOD = "https://productionresultssa1.blob.core.windows.net/actions-results/x.zip?sig=secret"
PUBLIC_IP = "20.60.1.1"


class Server:
    """API(302)와 외부 저장소(200)를 한 서버가 흉내 낸다. 받은 요청의 헤더를 남긴다."""

    def __init__(self) -> None:
        self.location = GOOD
        self.api_status = 302
        self.api_message = ""
        self.status = 200
        self.body = b"PK" + b"x" * 1000
        self.length: int | None = -1  # -1이면 실제 길이, None이면 Content-Length 없음
        self.headers: dict[str, str] = {}
        self.seen: list[tuple[str, dict]] = []

    def __enter__(self):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                outer.seen.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
                if self.path.startswith("/repos/"):
                    self.send_response(outer.api_status)
                    if outer.location is not None:
                        self.send_header("Location", outer.location)
                    data = json.dumps({"message": outer.api_message}).encode()
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                self.send_response(outer.status)
                for name, value in outer.headers.items():
                    self.send_header(name, value)
                if outer.length is not None:
                    self.send_header("Content-Length", str(len(outer.body) if outer.length == -1 else outer.length))
                self.end_headers()
                self.wfile.write(outer.body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def server():
    with Server() as s:
        yield s


class Net:
    """DNS와 외부 연결을 대신한다. 검사를 지난 (호스트, IP, 포트)를 남기고 가짜 서버에 붙는다."""

    def __init__(self, server, addresses=(PUBLIC_IP,)):
        self.server, self.addresses, self.opened = server, addresses, []

    def resolve(self, host):
        return list(self.addresses)

    def open(self, host, ip, port, timeout):
        self.opened.append((host, ip, port))
        return http.client.HTTPConnection("127.0.0.1", self.server.server.server_address[1], timeout=timeout)


def repo(server, net, **options):
    client = GitHubClient(
        "1", "unused", clock=ManualClock(datetime(2026, 3, 1, tzinfo=UTC)),
        api_url=f"http://127.0.0.1:{server.server.server_address[1]}", retries=False,
    )
    return source.SourceRepo(client, "ghs_secret", "owner/repo", resolve=net.resolve, open_connection=net.open, **options)


def fetch(server, tmp_path, net=None, max_bytes=10_000, **options):
    net = net or Net(server)
    return repo(server, net, **options).download_artifact(55, tmp_path, max_bytes=max_bytes)


def refused(server, tmp_path, code, **options):
    with pytest.raises(PublishError) as caught:
        fetch(server, tmp_path, **options)
    assert caught.value.code == code
    assert list(tmp_path.iterdir()) == [], "임시 파일이 남았다"


def external(server):
    return [h for p, h in server.seen if not p.startswith("/repos/")]


@pytest.mark.parametrize("host", ["a.blob.core.windows.net", "pipelines.actions.githubusercontent.com"])
def test_one_redirect_to_an_allowed_host_without_the_token(server, tmp_path, host):
    server.location = f"https://{host}/r/x.zip?sig=abc"
    net = Net(server)
    path = fetch(server, tmp_path, net)
    assert path.parent == tmp_path and path.read_bytes() == server.body
    assert net.opened == [(host, PUBLIC_IP, 443)]
    (first_path, first), (second_path, second) = server.seen
    assert first_path == "/repos/owner/repo/actions/artifacts/55/zip"
    assert first["authorization"] == "Bearer ghs_secret"
    assert second_path == "/r/x.zip?sig=abc"
    assert "authorization" not in second and "cookie" not in second
    assert "ghs_secret" not in repr(second)


@pytest.mark.parametrize(
    "location",
    [
        "http://a.blob.core.windows.net/x.zip",
        "file:///etc/passwd",
        "//a.blob.core.windows.net/x.zip",
        "/repos/owner/repo/actions/artifacts/55/zip",
        "https://evil.example.com/x.zip",
        "https://.blob.core.windows.net/x.zip",
        "https://.a.blob.core.windows.net/x.zip",
        "https://a..blob.core.windows.net/x.zip",
        "https://blob.core.windows.net.evil.example.com/x.zip",
        "https://evilblob.core.windows.net.attacker.io/x.zip",
        "https://user:pw@a.blob.core.windows.net/x.zip",
        "https://a.blob.core.windows.net@evil.example.com/x.zip",
        "https://evil.example.com\\@a.blob.core.windows.net/x.zip",
        "https://a.blob.core.windows.net:8443/x.zip",
        "https://a.blob.core.windows.net:bad/x.zip",
        "https://127.0.0.1/x.zip",
        "https://[::1]/x.zip",
        "https://[broken/x.zip",
        "https://a.blob.core.windows.net/x y.zip",
        None,
    ],
)
def test_other_redirect_targets_are_refused_without_connecting(server, tmp_path, location):
    server.location = location
    net = Net(server)
    refused(server, tmp_path, "redirect", net=net)
    assert net.opened == [] and external(server) == []


@pytest.mark.parametrize(
    "address",
    [
        "10.0.0.5", "172.16.0.1", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
        "224.0.0.1", "240.0.0.1", "::1", "fe80::1", "fc00::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "ff02::1",
    ],
)
def test_a_name_that_resolves_to_an_internal_address_is_refused(server, tmp_path, address):
    net = Net(server, addresses=(PUBLIC_IP, address))  # 하나라도 안쪽이면 거절한다
    refused(server, tmp_path, "redirect", net=net)
    assert net.opened == []


def test_a_name_that_does_not_resolve_is_refused(server, tmp_path):
    refused(server, tmp_path, "unknown", net=Net(server, addresses=()))


@pytest.mark.parametrize("status", [301, 302, 307])
def test_a_second_redirect_is_refused(server, tmp_path, status):
    server.status, server.headers = status, {"Location": GOOD}
    refused(server, tmp_path, "redirect")
    assert len(external(server)) == 1


@pytest.mark.parametrize("length", [-1, None])
def test_a_download_over_the_limit_stops_and_leaves_nothing(server, tmp_path, length):
    server.body, server.length = b"x" * 300_000, length
    refused(server, tmp_path, "too_large", max_bytes=100_000)


def test_the_limit_itself_is_allowed(server, tmp_path):
    server.body = b"x" * 100_000
    assert fetch(server, tmp_path, max_bytes=100_000).stat().st_size == 100_000


def test_a_cut_off_download_leaves_nothing(server, tmp_path):
    server.length = len(server.body) + 10
    refused(server, tmp_path, "unknown")


def test_a_slow_download_is_given_up(server, tmp_path):
    ticks = iter(range(0, 10_000, 1000))
    refused(server, tmp_path, "unknown", monotonic=lambda: next(ticks))


def test_a_storage_error_leaves_nothing(server, tmp_path):
    server.status = 404
    refused(server, tmp_path, "unknown")


@pytest.mark.parametrize(
    ("status", "message", "code"),
    [
        (403, "Resource not accessible by integration", "actions_permission"),
        (403, "Forbidden", "no_access"),
        (404, "Not Found", "no_access"),
        (410, "Artifact has expired", "expired"),
        (200, "", "unknown"),
    ],
)
def test_api_refusals(server, tmp_path, status, message, code):
    server.api_status, server.api_message, server.location = status, message, None
    refused(server, tmp_path, code)


def test_the_real_connection_goes_to_the_checked_address_with_the_name_for_tls(monkeypatch):
    dialed, names = [], []

    class Context:
        def wrap_socket(self, sock, server_hostname):
            names.append(server_hostname)
            return sock

    monkeypatch.setattr(socket, "create_connection", lambda address, timeout=None: dialed.append(address) or object())
    conn = source.open_pinned("a.blob.core.windows.net", PUBLIC_IP, 443, 5)
    conn._context = Context()
    conn.connect()
    assert dialed == [(PUBLIC_IP, 443)] and names == ["a.blob.core.windows.net"]
    assert source.open_pinned("x", PUBLIC_IP, 443, 5)._context.check_hostname


def test_a_failed_tls_handshake_closes_the_socket(monkeypatch):
    closed = []

    class Sock:
        def close(self):
            closed.append(True)

    class Context:
        def wrap_socket(self, sock, server_hostname):
            raise ssl.SSLError("bad certificate")

    monkeypatch.setattr(socket, "create_connection", lambda address, timeout=None: Sock())
    conn = source.open_pinned("a.blob.core.windows.net", PUBLIC_IP, 443, 5)
    conn._context = Context()
    with pytest.raises(ssl.SSLError):
        conn.connect()
    assert closed == [True]


def test_errors_never_carry_the_signed_url_or_token(server, tmp_path):
    server.status = 500
    with pytest.raises(PublishError) as caught:
        fetch(server, tmp_path)
    assert "secret" not in str(caught.value) + repr(caught.value) + repr(repo(server, Net(server)))
    assert caught.value.__cause__ is None
