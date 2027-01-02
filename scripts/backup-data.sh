#!/usr/bin/env bash
# 운영 자료 백업: 실행 중인 SQLite(WAL)의 일관된 사본 + DATA_DIR의 decks/, pdfs/ 를 tar.gz 하나로 묶는다.
# 자료가 있는 컴퓨터(Fly 머신)에서 실행한다. 이미지에는 /app/scripts/backup-data.sh 로 들어 있다.
#
#   사용법: backup-data.sh [출력파일.tar.gz]      (생략하면 /tmp/classroom-backup-<UTC시각>.tar.gz)
#   환경 변수: DATABASE_PATH(기본 /data/classroom.db), DATA_DIR(기본 DB가 있는 폴더)
#
#   내 컴퓨터로 가져오기:
#     fly ssh console -a probable-couscous -C "/app/scripts/backup-data.sh /tmp/backup.tar.gz"
#     fly ssh sftp get /tmp/backup.tar.gz ./backups/backup.tar.gz -a probable-couscous
#     fly ssh console -a probable-couscous -C "rm /tmp/backup.tar.gz"
#   복구: 서버를 멈춘 상태에서 /data 의 DB(-wal, -shm 포함)와 decks/, pdfs/ 를 치우고 tar -xzf 백업 -C /data
#
# 백업 파일에는 학생 개인정보가 들어 있다(C11). 저장소에 커밋하지 말고 안전한 곳에 두며 필요 없으면 지운다.
set -euo pipefail
umask 077 # 나만 읽을 수 있게

die() { echo "$1" >&2; exit 1; }

[ "$#" -le 1 ] || die "사용법: $0 [출력파일.tar.gz]"

DATABASE_PATH="${DATABASE_PATH:-/data/classroom.db}"
DATA_DIR="${DATA_DIR:-$(dirname "$DATABASE_PATH")}"
OUTPUT="${1:-/tmp/classroom-backup-$(date -u +%Y%m%dT%H%M%SZ).tar.gz}"

[ -f "$DATABASE_PATH" ] || die "DB 파일이 없습니다: $DATABASE_PATH (DATABASE_PATH를 확인하세요)"
[ -d "$DATA_DIR" ] || die "자료 폴더가 없습니다: $DATA_DIR (DATA_DIR을 확인하세요)"

# fly ssh는 root로 들어온다. 서버(app)가 못 쓰는 root 소유 -wal/-shm 파일이 생기지 않게 DB 주인으로 바꿔 실행한다
if [ "$(id -u)" = 0 ] && command -v setpriv >/dev/null; then
  owner="$(stat -c '%u:%g' "$DATABASE_PATH")"
  if [ "${owner%:*}" != 0 ]; then
    exec setpriv --reuid="${owner%:*}" --regid="${owner#*:}" --clear-groups --no-new-privs "$0" "$@"
  fi
fi

# 끊어진 심볼릭 링크는 -e가 거짓이라 -L도 본다
[ ! -e "$OUTPUT" ] && [ ! -L "$OUTPUT" ] || die "이미 있는 파일은 덮어쓰지 않습니다: $OUTPUT"
output_dir="$(dirname -- "$OUTPUT")"
mkdir -p -- "$output_dir"

# 출력과 같은 곳에 만들어 마지막에 이름만 바꾼다. 실패하거나 중간에 끊겨도 지운다
work="$(mktemp -d -- "$output_dir/.backup.XXXXXX")"
trap 'rm -rf -- "${work:?}"' EXIT
trap 'exit 1' HUP INT TERM

python3 -I - "$DATABASE_PATH" "$DATA_DIR" "$work" <<'PY'
import sqlite3
import sys
import tarfile
from contextlib import closing
from pathlib import Path

database, data_dir, work = (Path(p).resolve() for p in sys.argv[1:4])
copy = work / database.name

# 1) DB 먼저. 온라인 백업 API는 서버가 쓰는 중에도 한 시점의 사본을 만든다(WAL 내용 포함)
with closing(sqlite3.connect(f"{database.as_uri()}?mode=rw", uri=True, timeout=30)) as source:
    with closing(sqlite3.connect(copy)) as target:
        source.backup(target)
        target.execute("PRAGMA journal_mode = DELETE")  # 사본은 파일 하나로
        if target.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            sys.exit("백업한 DB의 무결성 검사가 실패했습니다.")


# 2) 파일. 올리거나 동기화하는 중인 임시 폴더·파일과 백업 작업 폴더는 뺀다
def temporary(parts: tuple[str, ...]) -> bool:
    return any(
        part in (".incoming", ".uploads") or part.startswith((".sync-", ".backup.")) or part.endswith(".tmp")
        for part in parts
    )


def add(archive: tarfile.TarFile, path: Path, arcname: str) -> None:
    try:
        archive.add(path, arcname, recursive=False)
    except FileNotFoundError:
        print(f"백업 중에 지워진 파일은 건너뜁니다: {arcname}", file=sys.stderr)


with tarfile.open(work / "backup.tar.gz", "w:gz") as archive:
    add(archive, copy, database.name)
    for folder in ("decks", "pdfs"):
        root = data_dir / folder
        if not root.is_dir():
            continue
        add(archive, root, folder)
        for path in sorted(root.rglob("*")):
            relative = path.relative_to(data_dir)
            # 출력 위치가 이 아래여도 작업 폴더(자기 자신)는 담지 않는다
            if not temporary(relative.parts) and not path.is_relative_to(work):
                add(archive, path, relative.as_posix())
PY

# 그 사이에 같은 이름이 생겼으면 덮어쓰지 않고 실패한다
ln -- "$work/backup.tar.gz" "$OUTPUT" || die "백업 파일을 만들지 못했습니다: $OUTPUT"
echo "백업 완료: $OUTPUT"
