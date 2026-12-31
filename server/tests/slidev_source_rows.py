"""012 시험 공용: 소스 저장소 표에 행을 직접 넣는 도우미."""

NOW = "2026-03-01T09:00:00+00:00"
TABLES = ("slidev_source_links", "slidev_sync_runs", "slidev_sync_items", "slidev_session_links")


def insert(db, table, values, verb="INSERT") -> int:
    marks = ", ".join("?" * len(values))
    sql = f"{verb} INTO {table}({', '.join(values)}) VALUES ({marks})"
    return db.execute(sql, tuple(values.values())).lastrowid


def add_source_link(db, c, verb="INSERT", **extra) -> int:
    values = {"classroom_id": c, "kind": "connect", "installation_id": 11, "repo_id": 44,
              "repo_name": "withgoru/slides", "created_at": NOW}
    return insert(db, "slidev_source_links", values | extra, verb)


def add_run(db, c, link, verb="INSERT", **extra) -> int:
    values = {"classroom_id": c, "link_id": link, "status": "ok", "created_at": NOW}
    return insert(db, "slidev_sync_runs", values | extra, verb)


def add_item(db, c, run, verb="INSERT", **extra) -> int:
    values = {"classroom_id": c, "run_id": run, "source_key": "01-intro", "action": "added", "created_at": NOW}
    return insert(db, "slidev_sync_items", values | extra, verb)


def map_session(db, c, session, key="01-intro", verb="INSERT") -> int:
    return insert(db, "slidev_session_links", {"classroom_id": c, "source_key": key, "session_id": session}, verb)
