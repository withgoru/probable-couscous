"""GitHub 앱 JWT(006 plan "GitHub 연동"). 앱 비밀키(RS256)로 짧은 토큰을 만들어 설치 토큰을 받는 데 쓴다.

- 시각은 호출한 쪽이 건넨다(C15, 시계 주입). 발급 시각은 서버 시계 오차를 감안해 1분 전, 만료는 9분 뒤다
  (GitHub는 10분을 넘는 토큰을 거절한다).
- 키가 잘못됐을 때의 오류에 키 내용을 싣지 않는다(C17).
"""

import jwt


class AppKeyError(ValueError):
    """앱 ID나 비밀키가 없거나 잘못됐다. 메시지에 비밀 값을 넣지 않는다."""


def app_jwt(app_id: str, private_key_pem: str, now: int) -> str:
    if not app_id or not app_id.strip():
        raise AppKeyError("GITHUB_APP_ID가 비어 있습니다.")
    if not private_key_pem or not private_key_pem.strip():
        raise AppKeyError("GITHUB_APP_PRIVATE_KEY가 비어 있습니다.")
    claims = {"iss": app_id, "iat": now - 60, "exp": now + 540}
    try:
        return jwt.encode(claims, private_key_pem, algorithm="RS256")
    except Exception:  # noqa: BLE001 (예외 문구에 키 조각이 들어갈 수 있어 원인을 잇지 않는다)
        raise AppKeyError("GITHUB_APP_PRIVATE_KEY를 읽을 수 없습니다. PEM 형식인지 확인해 주세요.") from None
