-- 001 강좌 삭제(T041). 교수가 강좌를 삭제하면 6개월 정리와 같은 범위를 바로 지우고(purge.py) 강좌 행은 남긴다.
-- 이벤트(events)가 강좌를 가리키고 이벤트는 지울 수 없어서(C6) 행을 지울 수 없다. 이 열이 채워진 강좌는
-- 목록, 마이페이지, 모든 강좌 경로에서 가려진다(authz.classroom_ref). 값은 삭제한 시각(UTC)이다.
-- 새 상태 값을 만들지 않는다: status의 CHECK를 고치려면 표를 다시 만들어야 해서 열 하나만 더한다.
ALTER TABLE classrooms ADD COLUMN deleted_at TEXT;
