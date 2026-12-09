"""006 T004: GitHub 앱 JWT(RS256). 가짜 GitHub 서버가 서명을 검증한다."""

import jwt
import pytest
from fake_github import FakeGitHub, call, make_rsa_key

from app.publish_jwt import AppKeyError, app_jwt

NOW = 1_800_000_000


@pytest.fixture(scope="module")
def key():
    return make_rsa_key()


def test_claims_are_issuer_issued_a_minute_back_and_expire_within_ten_minutes(key):
    token = app_jwt("123456", key.private_pem, NOW)
    claims = jwt.decode(token, key.public_pem, algorithms=["RS256"], options={"verify_exp": False, "verify_iat": False})
    assert claims == {"iss": "123456", "iat": NOW - 60, "exp": NOW + 540}
    assert jwt.get_unverified_header(token)["alg"] == "RS256"
    assert (claims["exp"] - claims["iat"]) <= 600  # GitHub는 10분을 넘는 토큰을 거절한다


def test_fake_server_accepts_a_correctly_signed_token(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW) as gh:
        status, body, _ = call("POST", gh.url + "/app/installations/777/access_tokens", app_jwt("123456", key.private_pem, NOW))
    assert status == 201 and body["token"]


def test_fake_server_rejects_wrong_key_expired_wrong_issuer_and_none(key):
    other = make_rsa_key()
    with FakeGitHub(app_id="123456", key=key, now=NOW) as gh:
        url = gh.url + "/app/installations/777/access_tokens"
        assert call("POST", url, app_jwt("123456", other.private_pem, NOW))[0] == 401
        assert call("POST", url, app_jwt("123456", key.private_pem, NOW - 3600))[0] == 401
        assert call("POST", url, app_jwt("999", key.private_pem, NOW))[0] == 401
        assert call("POST", url, None)[0] == 401
        assert call("POST", url, "garbage")[0] == 401


def test_bad_key_gives_an_error_that_does_not_echo_the_key():
    with pytest.raises(AppKeyError) as err:
        app_jwt("1", "-----BEGIN RSA PRIVATE KEY-----\nSECRETPART\n-----END RSA PRIVATE KEY-----", NOW)
    assert "SECRETPART" not in str(err.value)
    with pytest.raises(AppKeyError):
        app_jwt("1", "", NOW)


def test_app_id_must_be_present(key):
    for blank in ("", "  "):
        with pytest.raises(AppKeyError, match="GITHUB_APP_ID"):
            app_jwt(blank, key.private_pem, NOW)


def test_blank_key_says_it_is_empty(key):
    for blank in ("", "  \n"):
        with pytest.raises(AppKeyError, match="비어 있습니다"):
            app_jwt("1", blank, NOW)


def test_bad_key_error_says_how_to_fix_and_hides_the_cause():
    with pytest.raises(AppKeyError, match="PEM") as err:
        app_jwt("1", "not a pem", NOW)
    assert err.value.__cause__ is None and err.value.__suppress_context__ is True


def test_fake_server_checks_issue_time_expiry_and_ten_minute_limit(key):
    def token(iat, exp):
        return jwt.encode({"iss": "123456", "iat": iat, "exp": exp}, key.private_pem, algorithm="RS256")

    with FakeGitHub(app_id="123456", key=key, now=NOW) as gh:
        url = gh.url + "/app/installations/777/access_tokens"
        assert call("POST", url, token(NOW + 1, NOW + 100))[0] == 401  # 미래에 발급
        assert call("POST", url, token(NOW, NOW + 100))[0] == 201  # 발급 시각과 같은 순간은 통과
        assert call("POST", url, token(NOW - 100, NOW))[0] == 401  # 만료 순간은 거절
        assert call("POST", url, token(NOW - 100, NOW + 1))[0] == 201
        assert call("POST", url, token(NOW - 60, NOW + 540))[0] == 201
        assert call("POST", url, token(NOW - 1, NOW + 599))[0] == 201  # 정확히 600초
        assert call("POST", url, token(NOW - 1, NOW + 600))[0] == 401  # 601초
        assert call("POST", gh.url + "/app/installations/999/access_tokens", token(NOW - 60, NOW + 540))[0] == 404
