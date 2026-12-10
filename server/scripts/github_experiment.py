"""006 T005: 실제 GitHub로 하는 실험(plan 위험 1·3·5·7). 테스트용 앱과 저장소에서만 돌린다.

값은 `.env`의 `GITHUB_APP_*`에서 읽고 토큰·키·secret은 어디에도 출력하지 않는다. 쓰는 곳은 저장소의 `published/_experiments/` 아래뿐이다.
사용: python scripts/github_experiment.py whoami | commit-size ... (아래 명령 참고)
"""

import base64
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from app.publish_jwt import app_jwt

API = "https://api.github.com"
ENV = Path(__file__).resolve().parents[2] / ".env"
REQUESTS = {"count": 0}


def load_env() -> dict[str, str]:
    """`.env`를 읽는다. 비밀키를 줄바꿈 그대로 여러 줄로 붙여 넣은 경우(BEGIN~END)도 한 값으로 모은다."""
    values: dict[str, str] = {}
    key: str | None = None
    for line in ENV.read_text().splitlines():
        if key is not None:  # 여러 줄 값의 이어지는 줄
            values[key] += "\n" + line
            if "-----END" in line:
                key = None
            continue
        if "=" in line and not line.lstrip().startswith("#"):
            name, _, value = line.partition("=")
            name, value = name.strip(), value.strip().strip('"').replace("\\n", "\n")
            values[name] = value
            if "-----BEGIN" in value and "-----END" not in value:
                key = name
    return values


def call(method: str, path: str, token: str, body: dict | None = None, ok: tuple = (200, 201, 204)):
    """(상태, 본문 dict, 응답 헤더). 요청 수를 센다."""
    REQUESTS["count"] += 1
    req = urllib.request.Request(
        API + path if path.startswith("/") else path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "lecture-tool-experiment",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            raw = res.read()
            return res.status, (json.loads(raw) if raw else {}), dict(res.headers)
    except urllib.error.HTTPError as err:
        raw = err.read()
        try:
            data = json.loads(raw)
        except ValueError:
            data = {"raw": raw[:200].decode(errors="replace")}
        return err.code, data, dict(err.headers)


def app_token(env: dict[str, str]) -> str:
    return app_jwt(env["GITHUB_APP_ID"], env["GITHUB_APP_PRIVATE_KEY"], int(time.time()))


def installation_token(env: dict[str, str], installation_id: int, repo_ids: list[int] | None = None) -> str:
    body = {"repository_ids": repo_ids} if repo_ids else None
    status, data, _ = call("POST", f"/app/installations/{installation_id}/access_tokens", app_token(env), body)
    if status != 201:
        sys.exit(f"설치 토큰을 받지 못했습니다: {status} {data.get('message')}")
    return data["token"]


def whoami() -> None:
    env = load_env()
    status, app, _ = call("GET", "/app", app_token(env))
    print("GET /app", status, {k: app.get(k) for k in ("slug", "name", "id", "permissions", "events")} if status == 200 else app)
    status, installs, _ = call("GET", "/app/installations", app_token(env))
    print("GET /app/installations", status)
    for inst in installs if status == 200 else []:
        print(" installation", inst["id"], inst["account"]["login"], inst["repository_selection"], inst["permissions"])
        token = installation_token(env, inst["id"])
        s, repos, _ = call("GET", "/installation/repositories", token)
        for repo in repos.get("repositories", []):
            print("  repo", repo["id"], repo["full_name"], "private" if repo["private"] else "public", repo["default_branch"], "size_kb", repo["size"])




REPO = "withgoru/lms-sample-material-repo"
REPO_ID = 1490015484
INSTALLATION = 191144917
BASE = "published/_experiments"


def scoped_token(env):
    return installation_token(env, INSTALLATION, [REPO_ID])


def empty_probe() -> None:
    """위험 7: 빈 저장소에서 Git 데이터 API가 어떻게 응답하나(블롭 만들기)."""
    env = load_env()
    token = scoped_token(env)
    s, data, _ = call("GET", f"/repos/{REPO}/git/ref/heads/main", token)
    print("ref main:", s, data.get("message"))
    s, data, _ = call("POST", f"/repos/{REPO}/git/blobs", token, {"content": "x", "encoding": "utf-8"})
    print("blob:", s, data.get("message"))


def seed() -> None:
    """빈 저장소면 Contents API로 첫 커밋을 만든다(위험 7: 빈 저장소는 이 방식이 필요한지)."""
    env = load_env()
    token = scoped_token(env)
    body = {"message": "experiment: first commit", "content": base64.b64encode(b"T005 experiments\n").decode(), "branch": "main"}
    s, data, _ = call("PUT", f"/repos/{REPO}/contents/{BASE}/README.md", token, body)
    print("contents PUT:", s, data.get("message"), (data.get("commit") or {}).get("sha"))


def commit(case: str, files: int, per_file: int, workers: int = 4) -> None:
    """파일 `files`개(각 `per_file`바이트, 무작위)를 `BASE/case` 아래에 한 커밋으로 올리고 시간과 요청 수를 잰다."""
    import os
    from concurrent.futures import ThreadPoolExecutor

    env = load_env()
    token = scoped_token(env)
    REQUESTS["count"] = 0
    started = time.time()
    s, ref, _ = call("GET", f"/repos/{REPO}/git/ref/heads/main", token)
    if s != 200:
        sys.exit(f"ref: {s} {ref.get('message')}")
    head = ref["object"]["sha"]
    s, head_commit, _ = call("GET", f"/repos/{REPO}/git/commits/{head}", token)
    base_tree = head_commit["tree"]["sha"]
    payloads = [(f"{BASE}/{case}/f{i:04d}.bin", os.urandom(per_file)) for i in range(files)]
    total = sum(len(d) for _, d in payloads)
    remaining: list[tuple[int, str]] = []
    limited: list[int] = []

    def blob(item):
        path, data = item
        for attempt in range(6):
            st, res, hdr = call("POST", f"/repos/{REPO}/git/blobs", token, {"content": base64.b64encode(data).decode(), "encoding": "base64"})
            if st == 201:
                return path, res["sha"], hdr.get("x-ratelimit-remaining")
            if st in (403, 429):
                limited.append(1)
                time.sleep(float(hdr.get("Retry-After") or 60))
            else:
                time.sleep(2 * (attempt + 1))
        remaining.append((st, res.get("message", "")))
        return path, None, None

    t0 = time.time()
    with ThreadPoolExecutor(workers) as pool:
        done = list(pool.map(blob, payloads))
    t_blobs = time.time() - t0
    if remaining:
        sys.exit(f"블롭 실패 {len(remaining)}건: {remaining[:3]}")
    t0 = time.time()
    tree_items = [{"path": p, "mode": "100644", "type": "blob", "sha": sha} for p, sha, _ in done]
    for attempt in range(4):
        s, tree, _ = call("POST", f"/repos/{REPO}/git/trees", token, {"base_tree": base_tree, "tree": tree_items})
        print("tree:", s, tree.get("message", ""), f"{time.time() - t0:.1f}s", f"(시도 {attempt + 1})")
        if s == 201 or s < 500:
            break
        time.sleep(5 * (attempt + 1))
    if s != 201:
        sys.exit(1)
    s, new, _ = call("POST", f"/repos/{REPO}/git/commits", token, {"message": f"experiment {case}", "tree": tree["sha"], "parents": [head]})
    print("commit:", s, new.get("message", ""))
    s, upd, _ = call("PATCH", f"/repos/{REPO}/git/refs/heads/main", token, {"sha": new["sha"]})
    print("ref update:", s, upd.get("message", ""))
    remain = [r for _, _, r in done if r][-1:]
    print(f"[{case}] 파일 {files}개 {total / 1e6:.1f}MB: 전체 {time.time() - started:.1f}s (블롭 {t_blobs:.1f}s), 요청 {REQUESTS['count']}건, 남은 한도 {remain}, 속도 제한에 걸린 횟수 {len(limited)}, 동시 {workers}")


def device() -> None:
    """위험 5: device flow로 사용자 토큰을 받아 `GET /user/installations`가 위조한 설치 번호를 거르는지 본다. 토큰은 출력·저장하지 않는다."""
    import urllib.parse

    env = load_env()

    def post(url, data):
        req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode(), headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                return json.load(res)
        except urllib.error.HTTPError as err:
            return json.loads(err.read() or b"{}")

    first = post("https://github.com/login/device/code", {"client_id": env["GITHUB_APP_CLIENT_ID"]})
    if "device_code" not in first:
        sys.exit(f"device flow 시작 실패: {first.get('error')}")
    print("코드:", first["user_code"], "주소:", first["verification_uri"], f"({first['expires_in']}초 안에)", flush=True)
    user_token = None
    deadline = time.time() + first["expires_in"]
    while time.time() < deadline and not user_token:
        time.sleep(first["interval"] + 1)
        res = post(
            "https://github.com/login/oauth/access_token",
            {
                "client_id": env["GITHUB_APP_CLIENT_ID"],
                "device_code": first["device_code"],
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            },
        )
        user_token = res.get("access_token")
        if res.get("error") not in (None, "authorization_pending", "slow_down"):
            sys.exit(f"인증 실패: {res.get('error')}")
    if not user_token:
        sys.exit("시간이 지났습니다.")
    print("사용자 토큰 받음(값은 출력하지 않음). 만료 초:", res.get("expires_in"), "scope:", repr(res.get("scope")))
    s, data, _ = call("GET", "/user/installations", user_token)
    ids = [i["id"] for i in data.get("installations", [])] if s == 200 else []
    print("GET /user/installations", s, "설치 번호:", ids, "총", data.get("total_count"))
    forged = [1, INSTALLATION + 1, 0]
    for fake in forged:
        s, d, _ = call("GET", f"/user/installations/{fake}/repositories", user_token)
        print(f"  위조 번호 {fake}: 목록에 있나={fake in ids}, 저장소 조회 {s} {d.get('message', '')[:40]}")
    s, d, _ = call("GET", f"/user/installations/{INSTALLATION}/repositories", user_token)
    print(f"  진짜 번호 {INSTALLATION}: 목록에 있나={INSTALLATION in ids}, 저장소 조회 {s}", [r["full_name"] for r in d.get("repositories", [])])
    # 앱 쪽에서 본 설치: 사용자가 어느 계정인가
    s, d, _ = call("GET", "/user", user_token)
    print("  사용자:", s, d.get("login"))


if __name__ == "__main__":
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "commit":
        commit(args[0], int(args[1]), int(args[2]), int(args[3]) if len(args) > 3 else 4)
    else:
        {"whoami": whoami, "empty": empty_probe, "seed": seed, "device": device}[cmd]()
