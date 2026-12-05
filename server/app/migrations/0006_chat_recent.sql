-- 004 최근 글 30개(plan "데이터 모델 변경", T029).
--
-- 학생·프로젝터의 `live`는 회차의 보이는 글을 번호 역순으로 읽다가 31개에서 멈춘다.
-- 0005의 색인 (session_id, visible_at, id)로는 번호 순서를 색인으로 얻지 못해 회차 글을 모두 정렬하므로,
-- 번호 순 색인을 더한다. 표와 열은 바꾸지 않는다.
CREATE INDEX chat_messages_session_order ON chat_messages(session_id, id);
