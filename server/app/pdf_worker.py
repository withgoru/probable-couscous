"""PDF 검사·잘라 내기를 별도 프로세스에서 돌린다(011 T003, C12).

악성 PDF는 CPU와 메모리를 많이 쓴다. 서버는 프로세스 하나라서 그 안에서 읽으면 수업 연결이 함께 멈춘다.
요청 처리와 배경 작업은 `pdf_slice`를 직접 부르지 말고 이 모듈의 `inspect_pdf`, `slice_pdf`를 쓴다.

- 시간 상한 30초. 넘으면 작업 프로세스를 죽이고 `PdfError("timeout")`.
- 메모리 상한은 작업 프로세스가 자기에게 건다(`RLIMIT_AS`). Linux에서만 확실히 적용된다.
- 작업 프로세스에는 서버의 환경 변수(비밀값)를 넘기지 않는다.
- `PdfError.code`가 `io`이면 일시 오류(디스크 부족, 프로세스를 못 띄움)라 나중에 다시 해 볼 수 있다.
  나머지는 같은 파일로 다시 해도 실패한다.
"""

import json
import os
import subprocess
import sys
import uuid
from collections.abc import Callable
from pathlib import Path

from app import pdf_slice
from app.pdf_slice import MAX_BYTES, MAX_PAGES, PdfError

TIMEOUT_SECONDS = 30
MEMORY_LIMIT = 1024 * 1024 * 1024
MEMORY_ENV = "PDF_WORKER_MEMORY_LIMIT"
SERVER_DIR = Path(__file__).resolve().parent.parent  # `app`을 가져올 수 있는 자리

MESSAGES = {
    "timeout": "PDF를 처리하는 데 시간이 너무 오래 걸립니다. 다시 내보내 올려 주세요.",
    "memory": "PDF를 처리하는 데 메모리가 너무 많이 듭니다. 다시 내보내 올려 주세요.",
    "crash": "PDF를 처리하지 못했습니다. 다시 내보내 올려 주세요.",
    "io": "PDF를 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
}


def _failure(code: str) -> PdfError:
    return PdfError(code, MESSAGES[code])


# --- 서버 쪽 ----------------------------------------------------------------------------------


def run(
    job: dict,
    *,
    timeout: float = TIMEOUT_SECONDS,
    memory_limit: int = MEMORY_LIMIT,
    command: list[str] | None = None,
) -> dict:
    """작업 프로세스에 `job`을 보내고 결과를 받는다. `command`는 시험에서만 바꾼다."""
    env = {k: os.environ[k] for k in ("PATH", "LANG", "LC_ALL", "SYSTEMROOT") if k in os.environ}
    env[MEMORY_ENV] = str(memory_limit)
    try:
        done = subprocess.run(  # 시간을 넘기면 `run`이 자식을 죽이고 거둔다
            command or [sys.executable, "-m", "app.pdf_worker"],
            input=json.dumps(job).encode(),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,  # 끝없이 쓰는 경고를 서버 메모리에 모으지 않는다
            timeout=timeout,
            cwd=SERVER_DIR,
            env=env,
            check=False,
        )
    except subprocess.TimeoutExpired as err:
        raise _failure("timeout") from err
    except OSError as err:
        raise _failure("io") from err
    try:
        if done.returncode != 0:
            raise ValueError
        reply = json.loads(done.stdout)
        if "error" in reply:
            code = reply["error"]
            raise PdfError(code, reply.get("message") or MESSAGES[code])
        return reply["result"]
    except (ValueError, KeyError, TypeError) as err:
        raise _failure("crash") from err


def inspect_pdf(
    path: Path, filename: str, *, max_bytes: int = MAX_BYTES, max_pages: int = MAX_PAGES
) -> int:
    """`pdf_slice.inspect_pdf`를 작업 프로세스에서 돌린다."""
    job = {
        "op": "inspect",
        "path": str(Path(path).resolve()),
        "filename": filename,
        "max_bytes": max_bytes,
        "max_pages": max_pages,
    }
    return run(job)["pages"]


def slice_pdf(
    source: Path,
    dest: Path,
    first: int,
    last: int,
    *,
    timeout: float = TIMEOUT_SECONDS,
    command: list[str] | None = None,
) -> int:
    """`pdf_slice.slice_pdf`를 작업 프로세스에서 돌린다. 성공했을 때만 `dest`가 생기거나 바뀐다.

    `dest`의 폴더는 호출하는 쪽이 먼저 만들어야 한다. 없으면 `PdfError("io")`다.
    """
    dest = Path(dest).resolve()
    temp = dest.with_name(f".{uuid.uuid4().hex}.tmp")  # 도중에 죽어도 여기서 지운다
    job = {
        "op": "slice",
        "source": str(Path(source).resolve()),
        "dest": str(temp),
        "first": first,
        "last": last,
    }
    try:
        pages = run(job, timeout=timeout, command=command)["pages"]
        try:
            os.replace(temp, dest)
        except OSError as err:
            raise _failure("io") from err
        return pages
    finally:
        temp.unlink(missing_ok=True)


# --- 작업 프로세스 쪽 --------------------------------------------------------------------------


def _limit_memory() -> None:
    limit = int(os.environ.get(MEMORY_ENV, MEMORY_LIMIT))
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    except (ImportError, ValueError, OSError):
        pass  # macOS·Windows는 걸 수 없다. 시간 상한은 그대로다


def _handle(job: dict) -> dict:
    if job["op"] == "inspect":
        pages = pdf_slice.inspect_pdf(
            Path(job["path"]),
            job["filename"],
            max_bytes=job["max_bytes"],
            max_pages=job["max_pages"],
        )
    else:
        pages = pdf_slice.slice_pdf(
            Path(job["source"]), Path(job["dest"]), job["first"], job["last"]
        )
    return {"pages": pages}


def serve(handler: Callable[[dict], dict] = _handle) -> None:
    """표준 입력의 작업 하나를 처리해 표준 출력에 JSON 한 줄로 답한다."""
    _limit_memory()
    try:
        reply = {"result": handler(json.load(sys.stdin))}
    except PdfError as err:
        reply = {"error": err.code, "message": str(err)}
    except MemoryError:
        reply = {"error": "memory"}
    except OSError:
        reply = {"error": "io"}
    sys.stdout.write(json.dumps(reply))


if __name__ == "__main__":
    serve()
