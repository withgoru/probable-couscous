# 배포 이미지(Fly.io). 클라이언트를 빌드해 같은 서버가 `/`에서 내려준다(같은 출처).
# 빌드 문맥은 저장소 루트다.

FROM node:26.15.1-slim AS client
WORKDIR /src/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
# prebuild가 pdfjs 자산을 static/pdfjs/{버전}/에 복사한 뒤 빌드한다(외부 CDN 없음)
RUN npm run build

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app

# pyproject의 실행 의존성만 constraints.txt 고정 버전으로 설치한다(C17). 개발 의존성은 넣지 않는다.
# 앱 자체는 설치하지 않고 /app에서 바로 가져온다(마이그레이션 SQL이 함께 있어야 한다).
COPY server/pyproject.toml server/constraints.txt /tmp/build/
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('/tmp/build/pyproject.toml','rb'))['project']['dependencies']))" > /tmp/build/requirements.txt \
    && pip install -c /tmp/build/constraints.txt -r /tmp/build/requirements.txt \
    && rm -rf /tmp/build

COPY server/app ./app
COPY --chmod=755 scripts/backup-data.sh ./scripts/backup-data.sh
COPY --from=client /src/client/build ./client_dist
RUN python -m compileall -q app \
    && groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --no-create-home app \
    && mkdir /data && chown app:app /data

ENV DATABASE_PATH=/data/classroom.db \
    DATA_DIR=/data \
    CLIENT_DIST=/app/client_dist
EXPOSE 8000

# Fly Volume은 root 소유로 붙는다. 시작할 때만 root로 /data 소유자를 맞춘 뒤 비루트(app)로 바꿔 서버를 띄운다.
ENTRYPOINT ["/bin/sh", "-c", "find /data -path /data/lost+found -prune -o \\( ! -user app -o ! -group app \\) -exec chown -h app:app {} + && exec setpriv --reuid=app --regid=app --init-groups --no-new-privs \"$@\"", "entrypoint"]
# 앱은 팩토리(create_app)다. 방 상태가 메모리에 있어 worker는 반드시 1개다.
# 종료 때 남은 연결(WebSocket)은 20초 안에 정리한다. fly.toml의 kill_timeout(30s) 안에 DB 연결까지 닫는다.
# 컨테이너에는 Fly 프록시만 닿으므로 전달 헤더를 믿는다.
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--timeout-graceful-shutdown", "20", "--proxy-headers", "--forwarded-allow-ips=*"]
