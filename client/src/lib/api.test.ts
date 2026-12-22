import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, archiveClassroom, deleteClassroom, changeAttendance, downloadAttendanceCsv, fetchAttendanceTable, checkInAttendance, saveAttendanceMinutes, requestAttendance, controlAttendance, decideAttendanceRequest, fetchAttendanceRequests, createSession, deleteSession, endSession, fetchClassLive, fetchDeckNotes, retractItem, sendItem, removeDeck, setDeckVisibility, resumeSession, startSession, uploadDeck, fetchSessions, renameSession, cloneClassroom, createClassroom, fetchClassroom, fetchClassrooms, fetchMe, fetchMySummary, fetchRoster, addStudent, importRoster, fetchInvite, regenerateInvite, logout, openInvite, submitJoinEmail, requestAccess, verifyCode, resendCode, notifyProfessor, fetchJoinState, enterClassroom, removeStudent, revokeStudentLogin , postChat, hideChat, restoreChat, approveChat, saveChatSettings, saveChatStartMode, fetchChatReplay, fetchOlderChat, fetchSessionChat, lookupAuthor, fetchLookups, LOOKUP_REASONS, RequestTimeoutError, REQUEST_TIMEOUT_MS, uploadPdf, fetchPublishCard, startPublish, startUnpublish, fetchPdfInfo } from './api';

const json = (status: number, body: unknown) =>
	Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

describe('fetchMe', () => {
	it('로그인되어 있으면 내 정보를 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, { github_id: 101, login: 'kim' }));
		expect(await fetchMe(fetch)).toEqual({ github_id: 101, login: 'kim' });
		expect(fetch).toHaveBeenCalledWith('/api/me', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('401이면 로그인하지 않은 것이라 null이다', async () => {
		expect(await fetchMe(() => json(401, { detail: '로그인이 필요합니다.' }))).toBeNull();
	});

	it('서버 오류(500)는 로그인하지 않은 것으로 보지 않고 오류로 올린다', async () => {
		await expect(fetchMe(() => json(500, {}))).rejects.toThrow();
	});

	it('연결이 안 되면 오류로 올린다', async () => {
		await expect(fetchMe(() => Promise.reject(new TypeError('network')))).rejects.toThrow();
	});
});

describe('logout', () => {
	it('POST /api/auth/logout을 보낸다', async () => {
		const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		await logout(fetch);
		expect(fetch).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST' }));
	});

	it('실패하면 오류로 올린다', async () => {
		await expect(logout(() => json(403, {}))).rejects.toThrow();
		await expect(logout(() => Promise.reject(new TypeError('network')))).rejects.toThrow();
	});
});

const ITEM = { id: 7, name: '알고리즘', section_name: '월수반', status: 'active', student_count: 0, session_count: 0, created_at: 'x' };

describe('fetchClassrooms', () => {
	it('목록과 개수를 돌려준다', async () => {
		const body = { classrooms: [ITEM], counts: { active: 1, archived: 0 } };
		const fetch = vi.fn(() => json(200, body));
		expect(await fetchClassrooms(fetch)).toEqual(body);
		expect(fetch).toHaveBeenCalledWith('/api/classrooms', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('실패하면 서버가 준 한국어 안내를 담은 ApiError를 올린다', async () => {
		const err = await fetchClassrooms(() => json(401, { detail: '로그인이 필요합니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(401);
		expect(err.message).toBe('로그인이 필요합니다.');
	});

	it('안내가 없는 오류도 상태 번호가 있는 ApiError다', async () => {
		const err = await fetchClassrooms(() => Promise.resolve(new Response('oops', { status: 502 }))).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(502);
		expect(err.message).toContain('502');
	});
});

describe('createClassroom', () => {
	it('이름과 분반을 JSON으로 보내고 만든 강좌를 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, ITEM));
		expect(await createClassroom({ name: '알고리즘', section_name: '월수반' }, fetch)).toEqual(ITEM);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ name: '알고리즘', section_name: '월수반' });
		expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
	});

	it('422이면 서버의 한국어 문장이 그대로 메시지가 된다', async () => {
		const err = await createClassroom({ name: ' ' }, () => json(422, { detail: '강좌 이름을 입력해 주세요.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(422);
		expect(err.message).toBe('강좌 이름을 입력해 주세요.');
	});

	it('연결 실패는 ApiError가 아닌 오류로 올라간다', async () => {
		const err = await createClassroom({ name: 'x' }, () => Promise.reject(new TypeError('network'))).catch((e) => e);
		expect(err).not.toBeInstanceOf(ApiError);
	});
});

describe('fetchClassroom', () => {
	it('한 강좌를 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, ITEM));
		expect(await fetchClassroom(7, fetch)).toEqual(ITEM);
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7', expect.anything());
	});

	it('권한이 없으면 403과 안내를 담은 ApiError다 (AC8)', async () => {
		const err = await fetchClassroom(7, () => json(403, { detail: '이 강좌를 볼 권한이 없습니다.' })).catch((e) => e);
		expect(err.status).toBe(403);
		expect(err.message).toBe('이 강좌를 볼 권한이 없습니다.');
	});
});

describe('cloneClassroom', () => {
	it('원본 번호의 복제 경로로 이름과 분반을 보내고 만든 강좌를 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, { ...ITEM, id: 8 }));
		expect(await cloneClassroom(7, { name: '알고리즘', section_name: null }, fetch)).toEqual({ ...ITEM, id: 8 });
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/clone');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ name: '알고리즘', section_name: null });
	});

	it('권한이 없으면 서버의 한국어 안내를 담은 ApiError다', async () => {
		const err = await cloneClassroom(7, { name: 'x' }, () => json(403, { detail: '이 강좌를 볼 권한이 없습니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(403);
		expect(err.message).toBe('이 강좌를 볼 권한이 없습니다.');
	});
});

describe('archiveClassroom', () => {
	it('수업 중이라 거절되면 안내와 진행 중인 회차 번호를 담은 ApiError다 (002 AC46)', async () => {
		const detail = '1회차 수업이 진행 중입니다. 수업을 끝낸 뒤 보관해 주세요.';
		const err = await archiveClassroom(7, () => json(409, { detail, live_session_id: 12 })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(409);
		expect(err.message).toBe(detail);
		expect(err.data).toEqual({ live_session_id: 12 });
	});

	it('이미 보관된 강좌면 덧붙은 값 없이 안내만 담는다', async () => {
		const err = await archiveClassroom(7, () => json(409, { detail: '이미 보관된 강좌입니다.' })).catch((e) => e);
		expect(err.message).toBe('이미 보관된 강좌입니다.');
		expect(err.data).toBeUndefined();
	});
});

describe('fetchMySummary', () => {
	const BODY = {
		github_id: 101, login: 'kim', counts: { active: 1, archived: 0 }, active_students: 0, active_classrooms: [ITEM]
	};

	it('마이페이지 요약을 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, BODY));
		expect(await fetchMySummary(fetch)).toEqual(BODY);
		expect(fetch).toHaveBeenCalledWith('/api/me/summary', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('실패하면 ApiError를 올린다', async () => {
		const err = await fetchMySummary(() => json(401, { detail: '로그인이 필요합니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(401);
	});
});

describe('명단 API', () => {
	const ROSTER = { entries: [{ id: 1, student_no: '1', name: '김', email: 'a@x.kr', entered: false }], count: 1, limit: 200 };

	it('fetchRoster는 명단을 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, ROSTER));
		expect(await fetchRoster(7, fetch)).toEqual(ROSTER);
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/roster', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('addStudent는 JSON으로 보내고 추가된 학생을 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, { id: 5, student_no: '1', name: '김', email: 'a@x.kr' }));
		const input = { student_no: '1', name: '김', email: 'a@x.kr' };
		expect((await addStudent(7, input, fetch)).id).toBe(5);
		expect(fetch).toHaveBeenCalledWith(
			'/api/classrooms/7/roster',
			expect.objectContaining({ method: 'POST', body: JSON.stringify(input) })
		);
	});

	it('칸에 대한 오류는 field와 안내를 담은 ApiError다', async () => {
		const err = await addStudent(7, { student_no: '1', name: '김', email: 'x' }, () =>
			json(422, { detail: { field: 'email', message: '이메일 형식을 확인해 주세요.' } })
		).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.field).toBe('email');
		expect(err.message).toBe('이메일 형식을 확인해 주세요.');
	});

	it('칸이 없는 오류(200명 초과)는 field가 null이다', async () => {
		const err = await importRoster(7, new File(['x'], 'a.csv'), () =>
			json(422, { detail: { field: null, message: '명단은 200명까지 등록할 수 있습니다. 3명을 줄여 다시 올려 주세요.' } })
		).catch((e) => e);
		expect(err.field).toBeNull();
		expect(err.message).toContain('200명까지');
	});

	it('문자열 detail은 field가 없다', async () => {
		const err = await fetchRoster(7, () => json(403, { detail: '이 강좌를 볼 권한이 없습니다.' })).catch((e) => e);
		expect(err.field).toBeUndefined();
		expect(err.message).toBe('이 강좌를 볼 권한이 없습니다.');
	});

	it('importRoster는 파일을 그대로 text/csv 본문으로 보낸다', async () => {
		const result = { added: 2, skipped: 1, skipped_lines: [{ line: 3, reason: '빈 칸' }] };
		const fetch = vi.fn(() => json(200, result));
		const file = new File(['학번,이름,이메일\n'], 'a.csv', { type: 'text/csv' });
		expect(await importRoster(7, file, fetch)).toEqual(result);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/roster/import');
		expect(init.method).toBe('POST');
		expect(init.body).toBe(file);
		expect((init.headers as Record<string, string>)['Content-Type']).toBe('text/csv');
	});

	it('칸 정보가 없는 객체 detail은 field가 null이다', async () => {
		const err = await fetchRoster(7, () => json(422, { detail: { message: '안내' } })).catch((e) => e);
		expect(err.field).toBeNull();
	});
});

describe('초대 링크 API', () => {
	const INVITE = { token: 'abc', url: 'http://localhost:8000/join/abc' };

	it('fetchInvite는 링크를 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, INVITE));
		expect(await fetchInvite(7, fetch)).toEqual(INVITE);
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/invite', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('regenerateInvite는 POST로 새 링크를 받는다', async () => {
		const fetch = vi.fn(() => json(200, { token: 'new', url: 'http://localhost:8000/join/new' }));
		expect((await regenerateInvite(7, fetch)).token).toBe('new');
		expect(fetch).toHaveBeenCalledWith(
			'/api/classrooms/7/invite/regenerate',
			expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
		);
	});

	it('실패하면 서버의 안내를 담은 ApiError를 올린다', async () => {
		const err = await regenerateInvite(7, () => json(403, { detail: '이 강좌를 볼 권한이 없습니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe('이 강좌를 볼 권한이 없습니다.');
	});
});

describe('학생 입장 API', () => {
	it('openInvite는 강좌 이름을 받아 온다(기기 쿠키를 받으려고 같은 출처 쿠키를 쓴다)', async () => {
		const fetch = vi.fn(() => json(200, { name: '웹', section_name: null }));
		expect(await openInvite('tok', fetch)).toEqual({ name: '웹', section_name: null });
		expect(fetch).toHaveBeenCalledWith('/api/join/tok', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('토큰은 주소에 안전하게 넣는다', async () => {
		const fetch = vi.fn(() => json(200, { name: '웹', section_name: null }));
		await openInvite('a/b?c', fetch);
		expect(fetch).toHaveBeenCalledWith('/api/join/a%2Fb%3Fc', expect.anything());
	});

	it('폐기된 링크와 보관된 강좌는 서버의 안내를 담은 ApiError다', async () => {
		const revoked = await openInvite('t', () => json(404, { detail: '이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요.' })).catch((e) => e);
		expect(revoked).toBeInstanceOf(ApiError);
		expect([revoked.status, revoked.message]).toEqual([404, '이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요.']);
		const archived = await openInvite('t', () => json(403, { detail: '이 강좌는 보관되었습니다. 교수님께 문의해 주세요.' })).catch((e) => e);
		expect([archived.status, archived.message]).toEqual([403, '이 강좌는 보관되었습니다. 교수님께 문의해 주세요.']);
	});

	it('submitJoinEmail은 이메일을 보내고 다음 단계를 돌려준다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { next: 'code', wait_seconds: 60 }));
		expect(await submitJoinEmail('tok', 'kim@x.kr', fetch)).toEqual({ next: 'code', wait_seconds: 60 });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/join/tok/email');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ email: 'kim@x.kr' });
	});

	it('submitJoinEmail의 칸 오류는 어느 칸인지와 함께 올린다', async () => {
		const err = await submitJoinEmail('t', 'x', () => json(422, { detail: { field: 'email', message: '이메일 형식을 확인해 주세요.' } })).catch((e) => e);
		expect([err.status, err.field, err.message]).toEqual([422, 'email', '이메일 형식을 확인해 주세요.']);
	});

	it('requestAccess는 이메일, 이름, 학번을 보내고 결과를 돌려준다(새 요청 201, 그 밖 200)', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(201, { next: 'requested', message: '요청을 보냈습니다.' }));
		const answer = await requestAccess('tok', { email: 'a@x.kr', name: '박민수', student_no: '2024' }, fetch);
		expect(answer).toEqual({ next: 'requested', message: '요청을 보냈습니다.' });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/join/tok/request-access');
		expect(JSON.parse(init.body as string)).toEqual({ email: 'a@x.kr', name: '박민수', student_no: '2024' });
		expect(await requestAccess('t', { email: 'a', name: 'b', student_no: 'c' }, () => json(200, { next: 'rejected', message: 'm' }))).toEqual({ next: 'rejected', message: 'm' });
	});
});

describe('코드 단계 API', () => {
	it('verifyCode는 이메일, 코드, 로그인 유지 선택을 보내고 닉네임을 돌려준다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { next: 'notice', nickname: '느긋한 고래' }));
		expect(await verifyCode('tok', { email: 'kim@x.kr', code: '123456', keep_login: true }, fetch)).toEqual({ next: 'notice', nickname: '느긋한 고래' });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/join/tok/code');
		expect(init.credentials).toBe('same-origin'); // 기기 쿠키를 보내고 로그인 쿠키를 받는다
		expect(JSON.parse(init.body as string)).toEqual({ email: 'kim@x.kr', code: '123456', keep_login: true });
	});

	it('틀린 코드는 남은 횟수와 결과 종류를 ApiError.data에 담는다', async () => {
		const detail = { field: 'code', message: '코드가 맞지 않습니다. 4번 더 입력할 수 있습니다.', outcome: 'wrong', remaining: 4 };
		const err = await verifyCode('t', { email: 'a', code: '1', keep_login: true }, () => json(422, { detail })).catch((e) => e);
		expect([err.status, err.field, err.message]).toEqual([422, 'code', detail.message]);
		expect(err.data).toEqual({ outcome: 'wrong', remaining: 4 });
	});

	it('resendCode는 다시 받기를 보내고, 너무 빠르면 남은 초를 data에 담는다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { next: 'code', wait_seconds: 60 }));
		expect(await resendCode('tok', 'kim@x.kr', fetch)).toEqual({ next: 'code', wait_seconds: 60 });
		expect(fetch.mock.calls[0][0]).toBe('/api/join/tok/resend');
		const err = await resendCode('t', 'a', () => json(429, { detail: { field: null, message: '코드는 7초 뒤에 다시 받을 수 있습니다.', wait_seconds: 7 } })).catch((e) => e);
		expect([err.status, err.message, err.data]).toEqual([429, '코드는 7초 뒤에 다시 받을 수 있습니다.', { wait_seconds: 7 }]);
	});

	it('notifyProfessor는 교수님께 알리고 안내 문구를 돌려준다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { next: 'notified', message: '교수님께 알렸습니다.' }));
		expect(await notifyProfessor('tok', 'kim@x.kr', fetch)).toEqual({ next: 'notified', message: '교수님께 알렸습니다.' });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/join/tok/notify-professor');
		expect(JSON.parse(init.body as string)).toEqual({ email: 'kim@x.kr' });
	});
});

describe('입장 상태와 입장 확정 API', () => {
	it('fetchJoinState는 이 기기의 이 강좌 상태를 받아 온다', async () => {
		const fetch = vi.fn(() => json(200, { state: 'entered', nickname: 'n', classroom: '웹' }));
		expect(await fetchJoinState('tok', fetch)).toEqual({ state: 'entered', nickname: 'n', classroom: '웹' });
		expect(fetch).toHaveBeenCalledWith('/api/join/tok/me', expect.objectContaining({ credentials: 'same-origin' }));
	});

	it('enterClassroom은 확인하고 입장을 보내고 강좌 이름과 닉네임을 돌려준다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { next: 'entered', nickname: 'n', classroom: '웹' }));
		expect(await enterClassroom('tok', fetch)).toEqual({ next: 'entered', nickname: 'n', classroom: '웹' });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect([url, init.method, init.credentials]).toEqual(['/api/join/tok/enter', 'POST', 'same-origin']);
	});

	it('입장 확정이 거부되면 서버의 안내를 담은 ApiError다', async () => {
		const err = await enterClassroom('t', () => json(401, { detail: '입장 인증이 끝나지 않았습니다. 이메일과 코드로 먼저 인증해 주세요.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([401, '입장 인증이 끝나지 않았습니다. 이메일과 코드로 먼저 인증해 주세요.']);
	});
});

describe('빼기와 로그인 끊기 API', () => {
	it('removeStudent는 그 학생의 명단 항목을 DELETE로 뺀다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { id: 3, removed: true }));
		expect(await removeStudent(7, 3, fetch)).toEqual({ id: 3, removed: true });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect([url, init.method, init.credentials]).toEqual(['/api/classrooms/7/roster/3', 'DELETE', 'same-origin']);
	});

	it('revokeStudentLogin은 로그인 끊기를 POST로 보낸다', async () => {
		const fetch = vi.fn((..._a: unknown[]) => json(200, { id: 3, revoked: true }));
		expect(await revokeStudentLogin(7, 3, fetch)).toEqual({ id: 3, revoked: true });
		const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect([url, init.method]).toEqual(['/api/classrooms/7/roster/3/revoke-login', 'POST']);
	});

	it('거부되면 서버의 안내를 담은 ApiError다', async () => {
		const err = await removeStudent(7, 3, () => json(404, { detail: { field: null, message: '명단에서 찾을 수 없는 학생입니다.' } })).catch((e) => e);
		expect([err.status, err.message]).toEqual([404, '명단에서 찾을 수 없는 학생입니다.']);
	});
});

describe('회차 API (002 AC1~AC4)', () => {
	const SESSION = { id: 3, title: '1회차', status: 'scheduled', sort_order: 1, created_at: 'x', can_delete: true, deck: null };

	it('회차 목록을 받는다', async () => {
		const fetch = vi.fn(() => json(200, { items: [SESSION] }));
		expect(await fetchSessions(7, fetch)).toEqual([SESSION]);
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/classrooms/7/sessions');
	});

	it('만들기는 이름을 보내고 만든 회차를 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, SESSION));
		expect(await createSession(7, '1회차', fetch)).toEqual(SESSION);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ title: '1회차' });
	});

	it('이름 바꾸기는 PATCH로 보낸다', async () => {
		const fetch = vi.fn(() => json(200, { ...SESSION, title: '새 이름' }));
		expect((await renameSession(7, 3, '새 이름', fetch)).title).toBe('새 이름');
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3');
		expect(init.method).toBe('PATCH');
		expect(JSON.parse(init.body as string)).toEqual({ title: '새 이름' });
	});

	it('삭제는 DELETE로 보내고 거절되면 서버 안내를 담는다', async () => {
		const ok = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		await deleteSession(7, 3, ok);
		const [url, init] = ok.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3');
		expect(init.method).toBe('DELETE');
		const err = await deleteSession(7, 3, () => json(409, { detail: '한 번이라도 시작한 회차는 삭제할 수 없습니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe('한 번이라도 시작한 회차는 삭제할 수 없습니다.');
	});
});

describe('슬라이드 묶음과 수업 시작 API (002 AC5~AC10, AC40)', () => {
	const DECK = { id: 9, original_name: '3주차.zip', slide_count: 12, size_bytes: 100, uploaded_at: 'x', available: true, public: false };

	it('묶음은 zip 본문 그대로 PUT하고 파일 이름은 주소에 붙인다', async () => {
		const fetch = vi.fn(() => json(200, { deck: DECK }));
		const file = new File(['zip'], '3주차 슬라이드.zip', { type: 'application/zip' });
		expect(await uploadDeck(7, 3, file, fetch)).toEqual(DECK);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/deck?filename=3%EC%A3%BC%EC%B0%A8%20%EC%8A%AC%EB%9D%BC%EC%9D%B4%EB%93%9C.zip');
		expect(init.method).toBe('PUT');
		expect(init.body).toBe(file);
		expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/zip');
	});

	it('거절되면 서버 안내를 담은 ApiError다 (AC6)', async () => {
		const file = new File(['x'], 'a.zip');
		const bad = await uploadDeck(7, 3, file, () => json(422, { detail: '슬라이드 묶음을 읽을 수 없습니다.' })).catch((e) => e);
		expect(bad).toBeInstanceOf(ApiError);
		expect(bad.message).toBe('슬라이드 묶음을 읽을 수 없습니다.');
		const big = await uploadDeck(7, 3, file, () => json(413, { detail: '파일이 너무 큽니다. 100MB 이하로 올려 주세요.' })).catch((e) => e);
		expect(big.status).toBe(413);
	});

	it('지우기는 DELETE다', async () => {
		const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		await removeDeck(7, 3, fetch);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/deck');
		expect(init.method).toBe('DELETE');
	});

	it('수업 시작과 이어서 하기는 POST이고, 다른 회차가 진행 중이면 그 회차 번호를 담는다 (AC10)', async () => {
		const fetch = vi.fn(() => json(200, { id: 3, status: 'live', version: 1 }));
		expect((await startSession(7, 3, fetch)).status).toBe('live');
		expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[0]).toBe('/api/classrooms/7/sessions/3/start');
		await resumeSession(7, 3, fetch);
		expect((fetch.mock.calls[1] as unknown as [string, RequestInit])[0]).toBe('/api/classrooms/7/sessions/3/resume');
		expect((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].method).toBe('POST');
		const busy = await startSession(7, 3, () => json(409, { detail: '1회차 수업이 진행 중입니다. 먼저 끝내 주세요.', live_session_id: 2 })).catch((e) => e);
		expect(busy.message).toBe('1회차 수업이 진행 중입니다. 먼저 끝내 주세요.');
		expect(busy.data).toEqual({ live_session_id: 2 });
	});
});

describe('발표자 노트 API (002 AC13, AC30)', () => {
	it('교수 전용 노트 주소에서 받는다', async () => {
		const NOTES = { deck_id: 9, slide_count: 2, slides: [{ no: 1, title: '인사', note: '노트 1' }, { no: 2, title: '', note: '' }] };
		const fetch = vi.fn(() => json(200, NOTES));
		expect(await fetchDeckNotes(7, 3, fetch)).toEqual(NOTES);
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/classrooms/7/sessions/3/deck/notes');
	});
});

describe('보내기·거두기 API (002 AC31, AC35)', () => {
	const ITEM_SENT = { id: 4, body: '과제', url: null, created_at: 'x', retracted_at: null };

	it('보내기는 글·링크·client_key를 보내고 저장된 항목을 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, { item: ITEM_SENT, version: 5 }));
		expect(await sendItem(7, 3, { body: '과제', url: null, client_key: 'k1' }, fetch)).toEqual(ITEM_SENT);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/items');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ body: '과제', url: null, client_key: 'k1' });
	});

	it('칸 오류는 그 칸 이름과 안내를 담는다', async () => {
		const err = await sendItem(7, 3, { body: null, url: 'x', client_key: 'k' }, () =>
			json(422, { detail: { field: 'url', message: '링크는 http:// 또는 https://로 시작해야 합니다.' } })
		).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.field).toBe('url');
		expect(err.message).toBe('링크는 http:// 또는 https://로 시작해야 합니다.');
	});

	it('거두기는 그 항목 주소로 POST한다', async () => {
		const fetch = vi.fn(() => json(200, { item: { ...ITEM_SENT, retracted_at: 'y' }, version: 6 }));
		expect((await retractItem(7, 3, 4, fetch)).retracted_at).toBe('y');
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/items/4/retract');
		expect(init.method).toBe('POST');
	});
});

describe('수업 종료 API (002 AC37)', () => {
	it('종료 주소로 POST하고 끝난 회차를 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, { id: 3, status: 'ended', version: 7 }));
		expect((await endSession(7, 3, fetch)).status).toBe('ended');
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/end');
		expect(init.method).toBe('POST');
	});
});

describe('회차 상태 API (002 AC39)', () => {
	it('그 회차의 상태를 받는다', async () => {
		const fetch = vi.fn(() => json(200, { session: { id: 4 } }));
		expect((await fetchClassLive(7, 4, fetch)).session.id).toBe(4);
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/class/7/sessions/4/live');
	});
});

describe('묶음 공개·비공개 API (002 AC47)', () => {
	it('참·거짓을 보내고 바뀐 묶음을 돌려준다', async () => {
		const deck = { id: 9, original_name: 'a.zip', slide_count: 4, size_bytes: 1, uploaded_at: 'x', available: true, public: true };
		const fetch = vi.fn(() => json(200, { deck }));
		expect(await setDeckVisibility(7, 3, true, fetch)).toEqual(deck);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/deck/visibility');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(init.body as string)).toEqual({ public: true });
	});

	it('거절하면 서버 안내로 실패한다', async () => {
		const fetch = vi.fn(() => json(404, { detail: '이 회차에 올린 슬라이드가 없습니다.' }));
		await expect(setDeckVisibility(7, 3, true, fetch)).rejects.toThrow('이 회차에 올린 슬라이드가 없습니다.');
	});
});

describe('출석 조작 API (003 AC4, AC5)', () => {
	it.each(['extend', 'close', 'reopen'] as const)('%s 주소로 POST하고 창 요약을 돌려준다', async (what) => {
		const window = { open: true, opened_at: 'a', closes_at: 'b', closed_at: null };
		const fetch = vi.fn(() => json(200, { window, version: 8, server_now: 'c' }));
		expect((await controlAttendance(7, 3, what, fetch)).window).toEqual(window);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`/api/classrooms/7/sessions/3/attendance/${what}`);
		expect(init.method).toBe('POST');
	});

	it('거절하면 서버의 안내로 ApiError를 낸다', async () => {
		const fetch = vi.fn(() => json(409, { detail: '이미 출석을 받고 있습니다. 마감한 뒤 다시 받아 주세요.' }));
		await expect(controlAttendance(7, 3, 'reopen', fetch)).rejects.toMatchObject({
			status: 409,
			message: '이미 출석을 받고 있습니다. 마감한 뒤 다시 받아 주세요.'
		});
	});

	it('extend에 expectedClosesAt를 주면 JSON 본문으로 보낸다', async () => {
		const window = { open: true, opened_at: 'a', closes_at: '2026-03-04T05:15:00+00:00', closed_at: null };
		const fetch = vi.fn(() => json(200, { window, version: 9, server_now: 'c' }));
		await controlAttendance(7, 3, 'extend', fetch, '2026-03-04T05:10:00+00:00');
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/3/attendance/extend');
		expect(init.method).toBe('POST');
		expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', Accept: 'application/json' });
		expect(JSON.parse(String(init.body))).toEqual({ expected_closes_at: '2026-03-04T05:10:00+00:00' });
	});
});

describe('수기 출석 요청 API (003 AC18, AC19)', () => {
	const REQ = { id: 3, roster_entry_id: 8, student_no: '20240001', name: '김철수', reason: '배터리', created_at: '2026-03-04T05:03:00+00:00' };

	it('회차의 출석 현황에서 대기 요청 목록을 받는다', async () => {
		const fetch = vi.fn(() => json(200, { started: true, present: 1, roster: 2, pending: 1, students: [], requests: [REQ] }));
		expect(await fetchAttendanceRequests(7, 5, fetch)).toEqual([REQ]);
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/classrooms/7/sessions/5/attendance');
	});

	it('시작하지 않은 회차면 빈 목록이다', async () => {
		const fetch = vi.fn(() => json(200, { started: false }));
		expect(await fetchAttendanceRequests(7, 5, fetch)).toEqual([]);
	});

	it.each(['approve', 'reject'] as const)('%s 주소로 POST한다', async (what) => {
		const fetch = vi.fn(() => json(200, { id: 3, decision: what === 'approve' ? 'approved' : 'rejected', status: 'manual' }));
		await decideAttendanceRequest(7, 3, what, fetch);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`/api/classrooms/7/attendance-requests/3/${what}`);
		expect(init.method).toBe('POST');
	});

	it('이미 처리했으면 서버의 안내로 ApiError를 낸다', async () => {
		const fetch = vi.fn(() => json(409, { detail: '이미 처리한 요청입니다.' }));
		await expect(decideAttendanceRequest(7, 3, 'approve', fetch)).rejects.toMatchObject({ status: 409, message: '이미 처리한 요청입니다.' });
	});
});

describe('학생 출석코드 API (003 AC12, T020)', () => {
	it('코드와 누름 열쇠를 JSON으로 POST한다', async () => {
		const fetch = vi.fn(() => json(200, { status: 'present', already: false }));
		expect(await checkInAttendance(7, 5, '482913', 'key-1', fetch)).toEqual({ status: 'present', already: false });
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/class/7/sessions/5/attendance');
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toEqual({ code: '482913', client_key: 'key-1' });
	});

	it('틀리거나 잠기거나 마감이면 서버의 안내로 ApiError를 낸다(잠금은 남은 초를 함께)', async () => {
		const fetch = vi.fn(() => json(429, { detail: '잠시 뒤에 다시 입력해 주세요. (42초)', retry_after: 42 }));
		await expect(checkInAttendance(7, 5, '000000', 'k', fetch)).rejects.toMatchObject({
			status: 429,
			message: '잠시 뒤에 다시 입력해 주세요. (42초)',
			data: { retry_after: 42 }
		});
	});
});

describe('학생 수기 출석 요청 API (003 AC17, T022)', () => {
	it('사유를 JSON으로 POST한다', async () => {
		const fetch = vi.fn(() => json(201, { id: 3, request: 'pending' }));
		expect(await requestAttendance(7, 5, '휴대폰 배터리가 없었습니다', fetch)).toEqual({ id: 3, request: 'pending' });
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/class/7/sessions/5/attendance-requests');
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toEqual({ reason: '휴대폰 배터리가 없었습니다' });
	});

	it('거절하면 서버의 안내로 ApiError를 낸다', async () => {
		const fetch = vi.fn(() => json(409, { detail: '이미 요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.' }));
		await expect(requestAttendance(7, 5, '사유', fetch)).rejects.toMatchObject({ status: 409 });
	});
});

describe('출석 받는 시간 API (003 AC1, T023)', () => {
	it('분을 JSON으로 PUT하고 저장된 분을 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, { attendance_minutes: 10 }));
		expect(await saveAttendanceMinutes(7, 15, fetch)).toBe(10); // 서버가 저장한 값을 돌려준다
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/attendance-settings');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(String(init.body))).toEqual({ minutes: 15 });
	});

	it('거절하면 서버의 안내로 ApiError를 낸다', async () => {
		const fetch = vi.fn(() => json(422, { detail: '출석 받는 시간은 5분, 10분, 15분 중에서 골라 주세요.' }));
		await expect(saveAttendanceMinutes(7, 7, fetch)).rejects.toMatchObject({ status: 422 });
	});
});

describe('출석 현황 API (003 AC21, AC22, T024)', () => {
	const TABLE = {
		started: true,
		present: 1,
		roster: 2,
		pending: 0,
		students: [{ roster_entry_id: 8, student_no: '1', name: '김철수', status: 'present', at: 'x', source: 'code' }],
		requests: []
	};

	it('회차의 출석 현황을 받는다', async () => {
		const fetch = vi.fn(() => json(200, TABLE));
		expect(await fetchAttendanceTable(7, 5, fetch)).toEqual(TABLE);
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/classrooms/7/sessions/5/attendance');
	});

	it('시작하지 않은 회차면 started: false다', async () => {
		const fetch = vi.fn(() => json(200, { started: false }));
		expect(await fetchAttendanceTable(7, 5, fetch)).toEqual({ started: false });
	});

	it('상태를 직접 바꾼다(PUT)', async () => {
		const fetch = vi.fn(() => json(200, { roster_entry_id: 8, status: 'absent', at: null, source: 'manual' }));
		expect((await changeAttendance(7, 5, 8, 'absent', fetch)).status).toBe('absent');
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/sessions/5/attendance/8');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(String(init.body))).toEqual({ status: 'absent' });
		expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json'); // 서버가 JSON으로 읽는다
	});

	it('출석 현황을 받지 못하면 서버의 안내로 ApiError를 낸다(수기 요청 목록도 같다)', async () => {
		const fetch = vi.fn(() => json(404, { detail: '찾을 수 없는 회차입니다.' }));
		await expect(fetchAttendanceTable(7, 5, fetch)).rejects.toMatchObject({ status: 404 });
		await expect(fetchAttendanceRequests(7, 5, fetch)).rejects.toMatchObject({ status: 404 });
	});

	it('거절하면 서버의 안내로 ApiError를 낸다', async () => {
		const fetch = vi.fn(() => json(404, { detail: '명단에 없는 학생입니다. 명단을 새로 고친 뒤 다시 시도해 주세요.' }));
		await expect(changeAttendance(7, 5, 8, 'present', fetch)).rejects.toMatchObject({ status: 404 });
	});
});

describe('출석부 내려받기 API (003 AC24, T025)', () => {
	const csv = (headers: Record<string, string>) =>
		vi.fn(() => Promise.resolve(new Response('\ufeff학번,이름,출석 횟수\r\n', { status: 200, headers })));

	it('강좌의 출석부 CSV를 받고 서버가 준 파일 이름(한글)을 쓴다', async () => {
		const fetch = csv({
			'Content-Type': 'text/csv; charset=utf-8',
			'Content-Disposition': `attachment; filename="attendance.csv"; filename*=UTF-8''${encodeURIComponent('알고리즘 A반 출석부.csv')}`
		});
		const file = await downloadAttendanceCsv(7, fetch);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/attendance.csv');
		expect(init).toMatchObject({ credentials: 'same-origin', headers: { Accept: 'text/csv' } });
		expect(file.fileName).toBe('알고리즘 A반 출석부.csv');
		expect(file.blob.size).toBeGreaterThan(0);
	});

	it('파일 이름이 없거나 읽을 수 없으면 attendance.csv다', async () => {
		expect((await downloadAttendanceCsv(7, csv({}))).fileName).toBe('attendance.csv');
		expect((await downloadAttendanceCsv(7, csv({ 'Content-Disposition': "attachment; filename*=UTF-8''%E0%A4%A" }))).fileName).toBe('attendance.csv');
		const both = 'attachment; filename="book.csv"; filename*=UTF-8\'\'%E0%A4%A'; // 한글 이름을 읽을 수 없으면 기본 이름 칸
		expect((await downloadAttendanceCsv(7, csv({ 'Content-Disposition': both }))).fileName).toBe('book.csv');
		expect((await downloadAttendanceCsv(7, csv({ 'Content-Disposition': 'attachment; filename="book.csv"' }))).fileName).toBe('book.csv');
	});

	it('거절하면 서버의 안내로 ApiError를 낸다', async () => {
		const fetch = vi.fn(() => json(403, { detail: '이 강좌에 대한 권한이 없습니다.' }));
		await expect(downloadAttendanceCsv(7, fetch)).rejects.toMatchObject({ status: 403, message: '이 강좌에 대한 권한이 없습니다.' });
	});
});

describe('채팅 (004 T014)', () => {
	const MSG = { id: 3, author: 'student', nickname: '푸른 고래', body: '질문', at: 't', mine: true, pending_until: 'p' };
	const call = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls[0] as unknown as [string, RequestInit];

	it('postChat: 학생·교수 보내기. 본문과 누름 번호를 보내고 글을 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, { message: MSG }));
		expect(await postChat(7, 5, { body: '질문', client_key: 'k1' }, fetch)).toEqual(MSG);
		const [url, init] = call(fetch);
		expect(url).toBe('/api/class/7/sessions/5/chat');
		expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
		expect(JSON.parse(String(init.body))).toEqual({ body: '질문', client_key: 'k1' });
		expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
	});

	it('postChat: 429면 남은 초를 data.retry_after로 준다(AC4)', async () => {
		const err = await postChat(7, 5, { body: 'a', client_key: 'k' }, () =>
			json(429, { detail: '잠시 뒤에 보내 주세요.', retry_after: 2 })
		).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect([err.status, err.message, err.data]).toEqual([429, '잠시 뒤에 보내 주세요.', { retry_after: 2 }]);
	});

	it('postChat: 읽기 전용(409)·길이(422)는 서버 안내를 그대로 올린다', async () => {
		for (const [status, detail] of [
			[409, '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.'],
			[422, '글은 1~200자로 써 주세요.']
		] as const) {
			const err = await postChat(7, 5, { body: 'a', client_key: 'k' }, () => json(status, { detail })).catch((e) => e);
			expect([err.status, err.message]).toEqual([status, detail]);
		}
	});

	it('hideChat·restoreChat: 교수 경로로 보내고 바뀐 글을 돌려준다', async () => {
		const shaped = { ...MSG, hidden: true };
		const fetch = vi.fn(() => json(200, { message: shaped }));
		expect(await hideChat(7, 5, 3, fetch)).toEqual(shaped);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/5/chat/3/hide');
		expect(call(fetch)[1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
		const fetch2 = vi.fn(() => json(200, { message: MSG }));
		await restoreChat(7, 5, 3, fetch2);
		expect(call(fetch2)[0]).toBe('/api/classrooms/7/sessions/5/chat/3/restore');
	});

	it('approveChat: 승인 경로로 보내고 바뀐 글을 돌려준다(007 AC4)', async () => {
		const shaped = { ...MSG, review: 'approved' };
		const fetch = vi.fn(() => json(200, { message: shaped }));
		expect(await approveChat(7, 5, 3, fetch)).toEqual(shaped);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/5/chat/3/approve');
		expect(call(fetch)[1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
	});

	it('approveChat: 끝난 수업이면 409 안내를 올린다(AC12)', async () => {
		const err = await approveChat(7, 5, 3, () => json(409, { detail: '진행 중인 수업에서만 승인할 수 있습니다.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([409, '진행 중인 수업에서만 승인할 수 있습니다.']);
	});

	it('hideChat: 없는 글이면 404 안내를 올린다', async () => {
		const err = await hideChat(7, 5, 3, () => json(404, { detail: '찾을 수 없는 글입니다.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([404, '찾을 수 없는 글입니다.']);
	});

	it('saveChatSettings: 바꿀 값만 보내고 회차의 설정과 version을 돌려준다', async () => {
		const result = { mode: 'read_only', on_projector: false, version: 9 };
		const fetch = vi.fn(() => json(200, result));
		expect(await saveChatSettings(7, 5, { mode: 'read_only' }, fetch)).toEqual(result);
		const [url, init] = call(fetch);
		expect(url).toBe('/api/classrooms/7/sessions/5/chat-settings');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(String(init.body))).toEqual({ mode: 'read_only' });
	});

	it('saveChatSettings: 진행 중이 아니면 409 안내를 올린다', async () => {
		const detail = '진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.';
		const err = await saveChatSettings(7, 5, { on_projector: true }, () => json(409, { detail })).catch((e) => e);
		expect([err.status, err.message]).toEqual([409, detail]);
	});

	it('saveChatStartMode: 강좌의 시작 모드를 보내고 저장된 값을 돌려준다(AC11)', async () => {
		const fetch = vi.fn(() => json(200, { chat_start_mode: 'read_only' }));
		expect(await saveChatStartMode(7, 'read_only', fetch)).toBe('read_only');
		const [url, init] = call(fetch);
		expect(url).toBe('/api/classrooms/7/chat-start-mode');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(String(init.body))).toEqual({ mode: 'read_only' });
	});

	it('saveChatStartMode: 보낸 값이 아니라 서버가 저장한 값을 돌려준다', async () => {
		expect(await saveChatStartMode(7, 'free', () => json(200, { chat_start_mode: 'approval' }))).toBe('approval');
	});

	it('fetchChatReplay: 끝난 회차 다시 보기 목록(AC8)', async () => {
		const fetch = vi.fn(() => json(200, { messages: [MSG] }));
		expect(await fetchChatReplay(7, 5, fetch)).toEqual([MSG]);
		expect(call(fetch)[0]).toBe('/api/class/7/sessions/5/chat');
	});

	it('fetchOlderChat: 경계 번호보다 오래된 글과 남았는지(AC34)', async () => {
		const fetch = vi.fn(() => json(200, { messages: [MSG], has_more: true }));
		expect(await fetchOlderChat(7, 5, 41, fetch)).toEqual({ messages: [MSG], has_more: true });
		expect(call(fetch)[0]).toBe('/api/class/7/sessions/5/chat/older?before=41');
	});

	it('fetchOlderChat: 실패하면 서버 안내를 담은 ApiError', async () => {
		const fetch = vi.fn(() => json(409, { detail: '진행 중인 수업에서만 이전 글을 불러올 수 있습니다.' }));
		const err = await fetchOlderChat(7, 5, 41, fetch).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect([err.status, err.message]).toEqual([409, '진행 중인 수업에서만 이전 글을 불러올 수 있습니다.']);
	});

	it('fetchSessionChat: 관리 페이지의 회차 글 목록(AC24)', async () => {
		const row = { id: 3, nickname: '푸른 고래', at: 't', body: '질문', hidden: false };
		const fetch = vi.fn(() => json(200, { messages: [row] }));
		expect(await fetchSessionChat(7, 5, fetch)).toEqual([row]);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/5/chat/messages');
	});

	it('lookupAuthor: 글과 사유를 보내고 학번·이름·명단 제외 여부를 돌려준다(AC25, AC26)', async () => {
		const who = { student_no: '20261234', name: '홍길동', removed: false };
		const fetch = vi.fn(() => json(201, who));
		expect(await lookupAuthor(7, { message_id: 3, reason: 'threat' }, fetch)).toEqual(who);
		const [url, init] = call(fetch);
		expect(url).toBe('/api/classrooms/7/identity-lookups');
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toEqual({ message_id: 3, reason: 'threat' });
	});

	it('lookupAuthor: 사유가 없으면 422 안내, 남의 글이면 404 안내를 올린다', async () => {
		for (const [status, detail] of [
			[422, '사유를 목록에서 골라 주세요.'],
			[404, '찾을 수 없는 글입니다.']
		] as const) {
			const err = await lookupAuthor(7, { message_id: 3, reason: 'threat' }, () => json(status, { detail })).catch(
				(e) => e
			);
			expect([err.status, err.message]).toEqual([status, detail]);
		}
	});

	it('fetchLookups: 조회 기록(최근 것부터, AC28)', async () => {
		const entry = {
			id: 1,
			at: 't',
			reason: 'threat',
			session_id: 5,
			session_title: '1회차',
			message_id: 3,
			nickname: '푸른 고래',
			excerpt: '질문',
			viewer: 'kim'
		};
		const fetch = vi.fn(() => json(200, { lookups: [entry] }));
		expect(await fetchLookups(7, fetch)).toEqual([entry]);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/identity-lookups');
	});

	it('LOOKUP_REASONS는 서버의 사유 목록과 같은 순서이고 스펙 문구를 쓴다(AC25)', () => {
		expect(LOOKUP_REASONS).toEqual([
			{ value: 'threat', label: '협박·위해 예고' },
			{ value: 'harassment', label: '심한 괴롭힘·혐오 표현' },
			{ value: 'self_harm', label: '자해·위기 신호' },
			{ value: 'illegal', label: '불법 정보' },
			{ value: 'cheating', label: '부정행위' }
		]);
	});
});

describe('deleteClassroom (001 T044)', () => {
	it('POST /api/classrooms/{id}/delete에 이름을 JSON으로 보낸다', async () => {
		const fetchFn = vi.fn(async () => new Response(null, { status: 204 }));
		await deleteClassroom(7, '자료구조', fetchFn as never);
		const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/classrooms/7/delete');
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toEqual({ name: '자료구조' });
	});

	it('서버 거절 문구를 ApiError로 그대로 던진다', async () => {
		const err = await deleteClassroom(7, 'x', () => json(409, { detail: '공개가 끝난 뒤 삭제해 주세요.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect([err.status, err.message]).toEqual([409, '공개가 끝난 뒤 삭제해 주세요.']);
	});
});

describe('요청 시간 제한', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	/** 답하지 않는 서버. 실제 fetch처럼 signal이 끊기면 거절한다. */
	const hang = () =>
		vi.fn((_url: string, init?: RequestInit) =>
			new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
		);
	const file = new File(['x'], 'a.zip');

	it.each([
		['sendItem', (f: typeof fetch) => sendItem(7, 3, { body: 'a', url: null, client_key: 'k' }, f)],
		['retractItem', (f: typeof fetch) => retractItem(7, 3, 1, f)],
		['postChat', (f: typeof fetch) => postChat(7, 3, { body: 'a', client_key: 'k' }, f)],
		['fetchClassrooms', (f: typeof fetch) => fetchClassrooms(f)]
	])('%s: 15초 안에 답이 없으면 RequestTimeoutError', async (_name, call) => {
		const fetchFn = hang();
		const settled = vi.fn();
		const done = call(fetchFn as unknown as typeof fetch);
		done.then(settled, settled);
		await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
		expect(settled).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await expect(done).rejects.toBeInstanceOf(RequestTimeoutError);
		await expect(done).rejects.toThrow('서버 응답이 늦습니다. 연결을 확인하고 다시 시도해 주세요.');
		expect(REQUEST_TIMEOUT_MS).toBe(15_000);
	});

	it('머리말만 오고 본문이 멈춰도 시간 초과다', async () => {
		const fetchFn = vi.fn((_url: string, init?: RequestInit) => {
			const body = new ReadableStream({
				start: (c) => init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')))
			});
			return Promise.resolve(new Response(body, { status: 200 }));
		});
		const failed = expect(fetchClassrooms(fetchFn as unknown as typeof fetch)).rejects.toBeInstanceOf(RequestTimeoutError);
		await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
		await failed;
	});

	it('답이 오면 타이머를 남기지 않고, 연결 실패는 그대로 올린다', async () => {
		await fetchClassrooms(() => json(200, { classrooms: [], counts: { active: 0, archived: 0 } }));
		await logout(() => Promise.resolve(new Response(null, { status: 204 })));
		await expect(logout(() => Promise.reject(new TypeError('network')))).rejects.toBeInstanceOf(TypeError);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		['uploadDeck', (f: typeof fetch) => uploadDeck(7, 3, file, f)],
		['uploadPdf', (f: typeof fetch) => uploadPdf(7, 3, file, f)],
		['importRoster', (f: typeof fetch) => importRoster(7, file, f)],
		['downloadAttendanceCsv', (f: typeof fetch) => downloadAttendanceCsv(7, f)],
		['cloneClassroom', (f: typeof fetch) => cloneClassroom(7, { name: 'a', section_name: null }, f)],
		['deleteClassroom', (f: typeof fetch) => deleteClassroom(7, 'a', f)],
		['controlAttendance', (f: typeof fetch) => controlAttendance(7, 3, 'extend', f)],
		['lookupAuthor', (f: typeof fetch) => lookupAuthor(7, { message_id: 1, reason: 'x' } as never, f)],
		['fetchPublishCard', (f: typeof fetch) => fetchPublishCard(7, f)],
		['startPublish', (f: typeof fetch) => startPublish(7, 3, {} as never, f)],
		['startUnpublish', (f: typeof fetch) => startUnpublish(7, 3, f)]
	])('%s: 오래 걸리거나 다시 누르면 안 되는 요청은 시간 제한이 없다', async (_name, call) => {
		const fetchFn = hang();
		void call(fetchFn as unknown as typeof fetch);
		await vi.advanceTimersByTimeAsync(600_000);
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(fetchFn.mock.calls[0][1]?.signal).toBeUndefined();
	});
});

describe('PDF 정보의 시간 제한', () => {
	it('본문(PDF 전체)은 받지 않고 머리말만 보고 끊는다', async () => {
		const cancel = vi.fn();
		const body = new ReadableStream({ cancel }); // 끝나지 않는 본문
		const info = await fetchPdfInfo(7, 3, () =>
			Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Length': '12' } }))
		);
		expect(info).toEqual({ original_name: 'slides.pdf', size_bytes: 12 });
		expect(cancel).toHaveBeenCalled();
	}, 1000);
});

describe('본문 없는 응답(204)', () => {
	it('브라우저가 빈 본문 흐름을 주어도 성공으로 본다(Chrome의 DELETE·204)', async () => {
		const res = new Response(null, { status: 204 });
		Object.defineProperty(res, 'body', { value: new ReadableStream() });
		await expect(logout(() => Promise.resolve(res))).resolves.toBeUndefined();
	});
});
