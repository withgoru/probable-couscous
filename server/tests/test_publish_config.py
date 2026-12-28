"""006 T004: 공개 기능 설정 키(plan "운영 준비", C17)."""

import dataclasses
import logging
import re
from pathlib import Path

import pytest

from app.config import PUBLISH_NOT_CONFIGURED, ConfigError, Settings, load_settings

REPO_ROOT = Path(__file__).resolve().parents[2]
KEYS = [
    "GITHUB_APP_ID",
    "GITHUB_APP_SLUG",
    "GITHUB_APP_CLIENT_ID",
    "GITHUB_APP_CLIENT_SECRET",
    "GITHUB_APP_PRIVATE_KEY",
    "PDF_MAX_BYTES",
    "PDF_MAX_PAGES",
]
PEM = "-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJB\n-----END RSA PRIVATE KEY-----\n"
FULL = {
    "GITHUB_APP_ID": "123456",
    "GITHUB_APP_SLUG": "lecture-publisher",
    "GITHUB_APP_CLIENT_ID": "Iv1.abc",
    "GITHUB_APP_CLIENT_SECRET": "client-secret-value",
    "GITHUB_APP_PRIVATE_KEY": PEM,
}


def load(env, tmp_path):
    return load_settings(env=env, dotenv_path=tmp_path / "none.env")


def test_every_key_is_a_setting_and_listed_in_env_example():
    names = set(Settings.env_names())
    text = (REPO_ROOT / ".env.example").read_text()
    listed = set(re.findall(r"^([A-Z][A-Z0-9_]*)=", text, flags=re.MULTILINE))
    for key in KEYS:
        assert key in names
        assert key in listed
    assert listed == names


def test_defaults_mean_not_configured_with_a_30mb_pdf_limit(tmp_path):
    s = load({}, tmp_path)
    assert s.github_app_id == "" and s.github_app_slug == ""
    assert (s.pdf_max_bytes, s.pdf_max_pages) == (100 * 1024 * 1024, 500)
    assert s.publish_configured is False
    assert s.publish_setup_problem() == PUBLISH_NOT_CONFIGURED


def test_message_is_the_one_in_the_plan():
    assert PUBLISH_NOT_CONFIGURED == "공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요."


def test_all_five_values_configure_publishing(tmp_path):
    s = load(FULL, tmp_path)
    assert s.publish_configured is True
    assert s.publish_setup_problem() is None
    assert s.github_app_id == "123456"
    assert s.github_app_slug == "lecture-publisher"
    assert s.github_app_client_id == "Iv1.abc"
    assert s.github_app_client_secret == "client-secret-value"
    assert s.github_app_private_key == PEM


@pytest.mark.parametrize("missing", [k for k in FULL])
def test_any_missing_value_means_not_configured(missing, tmp_path):
    env = {k: v for k, v in FULL.items() if k != missing}
    s = load(env, tmp_path)
    assert s.publish_configured is False
    assert s.publish_setup_problem() == PUBLISH_NOT_CONFIGURED


def test_blank_values_count_as_missing(tmp_path):
    s = load({**FULL, "GITHUB_APP_PRIVATE_KEY": "   "}, tmp_path)
    assert s.publish_configured is False


def test_private_key_may_be_written_on_one_line_with_backslash_n(tmp_path):
    one_line = PEM.strip().replace("\n", "\\n")
    s = load({**FULL, "GITHUB_APP_PRIVATE_KEY": one_line}, tmp_path)
    assert s.github_app_private_key == PEM.strip()


def test_private_key_in_dotenv_one_line_form(tmp_path):
    dotenv = tmp_path / ".env"
    dotenv.write_text('GITHUB_APP_PRIVATE_KEY="' + PEM.strip().replace("\n", "\\n") + '"\n')
    s = load_settings(env={}, dotenv_path=dotenv)
    assert s.github_app_private_key.startswith("-----BEGIN RSA PRIVATE KEY-----\n")


def test_pdf_limit_is_a_positive_number(tmp_path):
    assert load({"PDF_MAX_BYTES": "1000"}, tmp_path).pdf_max_bytes == 1000
    for bad in ("abc", "0", "-5"):
        with pytest.raises(ConfigError) as err:
            load({"PDF_MAX_BYTES": bad}, tmp_path)
        assert "PDF_MAX_BYTES" in str(err.value)


def test_app_id_must_be_a_number(tmp_path):
    with pytest.raises(ConfigError) as err:
        load({**FULL, "GITHUB_APP_ID": "my-app"}, tmp_path)
    assert "GITHUB_APP_ID" in str(err.value)
    assert PEM not in str(err.value) and "client-secret-value" not in str(err.value)


@pytest.mark.constitution
def test_secret_values_never_show_in_repr_str_or_logs(tmp_path, caplog):
    s = load(FULL, tmp_path)
    secrets = ["client-secret-value", "MIIBOgIBAAJB", "BEGIN RSA PRIVATE KEY"]
    with caplog.at_level(logging.DEBUG):
        logging.getLogger("app").info("settings: %r / %s / %s", s, s, dataclasses.replace(s))
    shown = repr(s) + str(s) + caplog.text
    for secret in secrets:
        assert secret not in shown
    # 비밀이 아닌 값은 보인다(가리는 대상이 정확한지)
    assert "lecture-publisher" in repr(s)
    for field in dataclasses.fields(Settings):
        if field.name in ("github_app_client_secret", "github_app_private_key"):
            assert field.repr is False


def test_env_example_has_no_values_for_the_new_keys():
    text = (REPO_ROOT / ".env.example").read_text()
    for key in KEYS:
        match = re.search(rf"^{key}=(.*)$", text, flags=re.MULTILINE)
        assert match and match.group(1).strip() == ""


def test_blank_key_after_unescaping_is_not_configured(tmp_path):
    assert load({**FULL, "GITHUB_APP_PRIVATE_KEY": "\\n"}, tmp_path).publish_configured is False


def test_pdf_limit_boundary_and_app_id_whitespace(tmp_path):
    assert load({"PDF_MAX_BYTES": "1"}, tmp_path).pdf_max_bytes == 1
    assert load({**FULL, "GITHUB_APP_ID": " 123 "}, tmp_path).github_app_id == "123"


def test_error_messages_say_how_to_fix(tmp_path):
    with pytest.raises(ConfigError, match="App ID"):
        load({**FULL, "GITHUB_APP_ID": "x"}, tmp_path)
    with pytest.raises(ConfigError, match="0보다 큰"):
        load({"PDF_MAX_BYTES": "0"}, tmp_path)


def test_login_oauth_secret_is_also_hidden_from_repr():
    s = Settings(github_client_secret="login-oauth-secret", server_secret="srv-secret", resend_api_key="re_key")
    shown = repr(s)
    assert "login-oauth-secret" not in shown and "srv-secret" not in shown and "re_key" not in shown


def test_env_example_describes_the_default_pdf_limit():
    text = (Path(__file__).resolve().parents[2] / ".env.example").read_text(encoding="utf-8")
    assert "# 올리는 강좌 PDF의 최대 크기(바이트). 비우면 100MB\nPDF_MAX_BYTES=\n" in text
