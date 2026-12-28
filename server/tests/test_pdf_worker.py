"""011 T003: PDF 검사·잘라 내기는 시간·메모리 상한이 있는 별도 프로세스에서 돈다(AC3, C12)."""

import os
import sys
import textwrap

import pytest
from pdf_fixtures import page_text, simple_pdf

from app import pdf_slice, pdf_worker
from app.pdf_slice import PdfError

TIMEOUT = "PDF를 처리하는 데 시간이 너무 오래 걸립니다. 다시 내보내 올려 주세요."
MEMORY = "PDF를 처리하는 데 메모리가 너무 많이 듭니다. 다시 내보내 올려 주세요."
CRASH = "PDF를 처리하지 못했습니다. 다시 내보내 올려 주세요."


def fake(code: str) -> list[str]:
    """진짜 작업 대신 돌릴 작업 프로세스."""
    return [sys.executable, "-c", textwrap.dedent(code)]


def failure(call) -> tuple[str, str]:
    with pytest.raises(PdfError) as caught:
        call()
    return caught.value.code, str(caught.value)


def test_작업_프로세스에서_검사하고_잘라_낸다(tmp_path):
    source = simple_pdf(tmp_path / "a.pdf", 3)
    assert pdf_worker.inspect_pdf(source, "a.pdf") == 3
    out = tmp_path / "slice.pdf"
    assert pdf_worker.slice_pdf(source, out, 2, 3) == 2
    assert page_text(out) == ["PAGE-2", "PAGE-3"]
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a.pdf", "slice.pdf"]


def test_검사_오류는_코드와_문구가_그대로_온다(tmp_path):
    bad = tmp_path / "a.pdf"
    bad.write_bytes(b"PK\x03\x04")
    assert failure(lambda: pdf_worker.inspect_pdf(bad, "a.pdf")) == ("not_pdf", pdf_slice.NOT_PDF)
    source = simple_pdf(tmp_path / "b.pdf", 1)
    out = tmp_path / "slice.pdf"
    assert failure(lambda: pdf_worker.slice_pdf(source, out, 1, 2))[0] == "range"
    assert not out.exists()


def test_상한은_30초다():
    assert pdf_worker.TIMEOUT_SECONDS == 30


def test_시간을_넘으면_프로세스를_끝내고_임시_파일을_지운다(tmp_path):
    pid_file = tmp_path / "pid"
    out = tmp_path / "out" / "slice.pdf"
    out.parent.mkdir()
    command = fake(f"""
        import json, os, sys, time
        job = json.load(sys.stdin)
        open(job["dest"], "wb").write(b"half")
        open({str(pid_file)!r}, "w").write(str(os.getpid()))
        time.sleep(60)
    """)
    source = simple_pdf(tmp_path / "a.pdf", 1)

    result = failure(
        lambda: pdf_worker.slice_pdf(source, out, 1, 1, timeout=3, command=command)
    )

    assert result == ("timeout", TIMEOUT)
    assert list(out.parent.iterdir()) == []
    with pytest.raises(ProcessLookupError):
        os.kill(int(pid_file.read_text()), 0)


@pytest.mark.parametrize(
    "code",
    [
        "import os; os._exit(3)",
        "import os, signal; os.kill(os.getpid(), signal.SIGKILL)",
        "raise RuntimeError('boom')",
        "print('not json')",
        "pass",
    ],
)
def test_비정상_종료는_한국어_오류이고_파일이_남지_않는다(tmp_path, code):
    source = simple_pdf(tmp_path / "a.pdf", 1)
    out = tmp_path / "slice.pdf"
    command = fake(code)
    assert failure(lambda: pdf_worker.slice_pdf(source, out, 1, 1, command=command)) == (
        "crash",
        CRASH,
    )
    assert [p.name for p in tmp_path.iterdir()] == ["a.pdf"]


@pytest.mark.parametrize(
    ("raised", "code"), [("MemoryError()", "memory"), ("OSError(28, 'full')", "io")]
)
def test_작업_중_메모리_부족과_디스크_오류를_구분한다(raised, code):
    command = fake(f"""
        from app.pdf_worker import serve
        def handler(job):
            raise {raised}
        serve(handler)
    """)
    assert failure(lambda: pdf_worker.run({}, command=command))[0] == code


@pytest.mark.skipif(sys.platform != "linux", reason="RLIMIT_AS는 Linux에서만 확실히 적용된다")
def test_메모리_상한을_넘으면_한국어_오류다():
    command = fake("""
        from app.pdf_worker import serve
        serve(lambda job: {"size": len(bytearray(2 * 1024**3))})
    """)
    result = failure(
        lambda: pdf_worker.run({}, command=command, memory_limit=512 * 1024**2)
    )
    assert result == ("memory", MEMORY)


def test_작업_프로세스에_서버_환경_변수를_넘기지_않는다(monkeypatch):
    monkeypatch.setenv("SESSION_SECRET", "do-not-leak")
    command = fake("""
        import os
        from app.pdf_worker import serve
        serve(lambda job: {"seen": "SESSION_SECRET" in os.environ})
    """)
    assert pdf_worker.run({}, command=command) == {"seen": False}


def test_시작하지_못하면_일시_오류다():
    assert failure(lambda: pdf_worker.run({}, command=["/no/such/python"]))[0] == "io"


def test_작업_프로세스의_표준_오류는_모으지_않는다(monkeypatch):
    seen = {}
    real = pdf_worker.subprocess.run

    def spy(*args, **kwargs):
        done = real(*args, **kwargs)
        seen["stderr"] = done.stderr
        return done

    monkeypatch.setattr(pdf_worker.subprocess, "run", spy)
    command = fake("""
        import sys
        from app.pdf_worker import serve
        sys.stderr.write("x" * 1_000_000)
        serve(lambda job: {"ok": True})
    """)
    assert pdf_worker.run({}, command=command) == {"ok": True}
    assert seen["stderr"] is None
