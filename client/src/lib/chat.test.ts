import { describe, expect, it } from 'vitest';
import { CHAT_MAX, chatLength, hideMessage, holdMessages, mergeOlder, pendingCount, putInWindow, putMessage, windowed, type ChatMessage, type LiveChat } from './chat';

describe('chatLength: 서버와 같은 규칙(NFC, 앞뒤 공백 뺌, 코드 포인트, AC3)', () => {
	it('한글과 영문은 한 글자씩 센다', () => {
		expect(chatLength('안녕 hi')).toBe(5);
	});

	it('앞뒤 공백과 줄바꿈은 세지 않고 가운데 공백은 센다', () => {
		expect(chatLength('  가 나 \n')).toBe(3);
		expect(chatLength('   ')).toBe(0);
	});

	it('브라우저 trim이 자르는 공백(NBSP, BOM, 전각 공백)도 앞뒤에서 뺀다', () => {
		expect(chatLength('\u00a0\ufeff가\u3000')).toBe(1);
	});

	it('조합형 한글은 NFC로 합친 뒤 센다', () => {
		const decomposed = '\u1100\u1161\u11a8'; // ㄱ ㅏ ㄱ → 각
		expect(decomposed.length).toBe(3);
		expect(chatLength(decomposed)).toBe(1);
	});

	it('이모지 하나(서로게이트 쌍)는 한 글자다', () => {
		expect('😀'.length).toBe(2);
		expect(chatLength('😀')).toBe(1);
	});

	it('최대 글자 수는 200이다', () => {
		expect(CHAT_MAX).toBe(200);
		expect(chatLength('가'.repeat(200))).toBe(200);
	});
});

const student = (id: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
	id,
	author: 'student',
	nickname: `학생${id}`,
	body: `글${id}`,
	at: `2026-03-01T09:00:0${id}+00:00`,
	...extra
});
const professorPost = (id: number): ChatMessage => ({
	id,
	author: 'professor',
	body: '공지',
	at: '2026-03-01T09:00:00+00:00'
});

describe('putMessage: 같은 번호는 한 번만, 번호 순서', () => {
	it('새 글은 번호 순서 자리에 넣는다(늦게 온 공개 알림도 원래 자리)', () => {
		const list = [student(1), student(3)];
		expect(putMessage(list, student(2), 'student').map((m) => m.id)).toEqual([1, 2, 3]);
		expect(putMessage(list, student(4), 'student').map((m) => m.id)).toEqual([1, 3, 4]);
	});

	it('원래 목록은 바꾸지 않는다', () => {
		const list = [student(1)];
		putMessage(list, student(2), 'student');
		expect(list.map((m) => m.id)).toEqual([1]);
	});

	it('이미 있는 번호면 그 자리에서 바꿔 넣는다', () => {
		const list = [student(1), student(2, { body: '옛' }), student(3)];
		const next = putMessage(list, student(2, { body: '새' }), 'projector');
		expect(next.map((m) => m.id)).toEqual([1, 2, 3]);
		expect(next[1].body).toBe('새');
	});

	it('내 대기 글이 공개되면 mine을 지키고 공개 시각을 지운다(AC2 "곧 모두에게 보입니다"가 사라짐)', () => {
		const list = [student(1, { mine: true, pending_until: '2026-03-01T09:00:06+00:00' })];
		const [mine] = putMessage(list, student(1), 'student');
		expect(mine).toEqual(student(1, { mine: true }));
	});

	it('숨긴 내 글이 복원되면 숨김 안내 대신 원래 글이 되고 mine을 지킨다(AC18)', () => {
		const list: ChatMessage[] = [{ id: 1, hidden: true, mine: true }];
		const [mine] = putMessage(list, student(1), 'student');
		expect(mine).toEqual(student(1, { mine: true }));
	});

	it('교수 화면: 공개 알림은 숨김을 풀고 공개 시각을 지킨다(복원 알림, AC18)', () => {
		const list = [student(1, { pending_until: 'p', hidden: true })];
		const [item] = putMessage(list, student(1), 'professor');
		expect(item).toEqual(student(1, { pending_until: 'p', hidden: false }));
	});

	it('교수 화면: 대기 중 복원(chat.created)은 받은 숨김 상태를 그대로 쓴다', () => {
		const list = [student(1, { pending_until: 'p', hidden: true })];
		const [item] = putMessage(list, student(1, { pending_until: 'p', hidden: false }), 'professor');
		expect(item.hidden).toBe(false);
	});

	it('교수 화면: 처음 받는 학생 글은 숨기지 않은 글이다', () => {
		const [item] = putMessage([], student(1), 'professor');
		expect(item.hidden).toBe(false);
	});

	it('교수 글에는 숨김 표시를 붙이지 않는다', () => {
		const [item] = putMessage([], professorPost(1), 'professor');
		expect(item).toEqual(professorPost(1));
	});

	it('학생·프로젝터 화면에서 남의 글에 mine을 붙이지 않는다', () => {
		const [item] = putMessage([student(1)], student(1), 'student');
		expect(item.mine).toBeUndefined();
	});
});

describe('hideMessage: 숨김 알림(AC15~AC17)', () => {
	it('학생 화면: 남의 글은 뺀다', () => {
		expect(hideMessage([student(1), student(2)], 1, 'student')).toEqual([student(2)]);
	});

	it('학생 화면: 내 글은 내용 없는 숨김 항목으로 바꾼다(AC17)', () => {
		const next = hideMessage([student(1, { mine: true }), student(2)], 1, 'student');
		expect(next).toEqual([{ id: 1, hidden: true, mine: true }, student(2)]);
	});

	it('프로젝터: 뺀다(내 글 개념 없음)', () => {
		expect(hideMessage([student(1), student(2)], 2, 'projector')).toEqual([student(1)]);
	});

	it('교수 화면: 숨김 표시로 바꾸고 내용은 둔다(AC15)', () => {
		const next = hideMessage([student(1, { hidden: false })], 1, 'professor');
		expect(next).toEqual([student(1, { hidden: true })]);
	});

	it('프로젝터는 mine이 붙은 글이 와도 뺀다', () => {
		expect(hideMessage([student(1, { mine: true })], 1, 'projector')).toEqual([]);
	});

	it('없는 번호면 그대로 둔다(같은 배열)', () => {
		const list = [student(1)];
		expect(hideMessage(list, 9, 'student')).toBe(list);
		expect(hideMessage(list, 9, 'professor')).toBe(list);
	});
});

describe('최근 30개 목록 (004 T031, AC34·AC35·AC21)', () => {
	const m = (id: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
		id,
		author: 'student',
		nickname: `학생${id}`,
		body: `글${id}`,
		at: '2026-03-01T09:00:00+00:00',
		...extra
	});
	const chat = (ids: number[], has_more: boolean): LiveChat =>
		windowed({ mode: 'free', on_projector: false, messages: ids.map((id) => m(id)), has_more });
	const ids = (c: LiveChat) => c.messages.map((x) => x.id);

	describe('putInWindow: 알림 넣기', () => {
		it('새 글은 30개를 넘어도 아래에 쌓인다(AC35)', () => {
			let c = chat([11, 12], true);
			for (let id = 13; id <= 50; id += 1) c = putInWindow(c, m(id), 'student');
			expect(c.messages).toHaveLength(40);
			expect(ids(c).at(-1)).toBe(50);
		});

		it('더 오래된 글이 남아 있으면 목록의 가장 작은 번호보다 작은 새 글(복원)은 넣지 않는다', () => {
			const c = chat([11, 12], true);
			expect(putInWindow(c, m(5), 'student')).toBe(c);
			expect(putInWindow(c, m(5), 'projector')).toBe(c);
		});

		it('경계 안의 복원은 번호 자리에 넣는다', () => {
			const c = chat([11, 14], true);
			expect(ids(putInWindow(c, m(12), 'student'))).toEqual([11, 12, 14]);
		});

		it('이미 가진 번호는 경계보다 작아도 그 자리에서 바꿔 넣는다', () => {
			const c = chat([11, 14], true);
			const hidden = { ...c, messages: [{ id: 11, hidden: true, mine: true } as ChatMessage, m(14)] };
			expect(putInWindow(hidden, m(11), 'student').messages[0]).toEqual({ ...m(11), mine: true });
		});

		it('더 오래된 글이 없으면 작은 번호도 자리에 넣는다(교수 화면, 처음부터 다 받은 목록)', () => {
			expect(ids(putInWindow(chat([11, 12], false), m(5), 'student'))).toEqual([5, 11, 12]);
			const professor = { ...chat([11, 12], false), has_more: undefined };
			expect(ids(putInWindow(professor, m(5), 'professor'))).toEqual([5, 11, 12]);
		});

		it('경계는 맨 위 글이 숨김으로 빠지거나 목록이 비어도 그대로다(리뷰)', () => {
			const c = chat([11, 12], true);
			const emptied = { ...c, messages: [] };
			expect(putInWindow(emptied, m(5), 'student')).toBe(emptied); // 경계 밖 복원은 여전히 넣지 않는다
			expect(ids(putInWindow(emptied, m(11), 'student'))).toEqual([11]); // 원래 목록 안의 글 복원은 넣는다
			expect(ids(putInWindow({ ...c, messages: [m(12)] }, m(11), 'student'))).toEqual([11, 12]);
		});

		it('더 오래된 글이 없는 빈 목록에는 그대로 넣는다', () => {
			expect(ids(putInWindow(chat([], false), m(5), 'student'))).toEqual([5]);
		});
	});

	describe('windowed: 통째로 받은 목록의 경계', () => {
		it('더 오래된 글이 남았으면 가장 오래된 받은 글의 번호다', () => {
			expect(chat([41, 42], true).floor).toBe(41);
		});

		it('남은 글이 없으면 경계가 없다(예전 값도 지운다)', () => {
			expect(chat([41, 42], false).floor).toBeUndefined();
			expect(windowed({ ...chat([41], false), floor: 3 }).floor).toBeUndefined();
		});
	});

	describe('mergeOlder: 이전 글 붙이기', () => {
		it('받은 글을 위에 붙이고 남았는지를 바꾼다', () => {
			const merged = mergeOlder(chat([31, 32], true), { messages: [m(1), m(2)], has_more: false });
			expect(ids(merged)).toEqual([1, 2, 31, 32]);
			expect(merged.has_more).toBe(false);
			expect(merged.floor).toBeUndefined();
		});

		it('경계는 받은 쪽의 가장 작은 번호로 내려간다', () => {
			const merged = mergeOlder(chat([31, 32], true), { messages: [m(5), m(9)], has_more: true });
			expect(merged.floor).toBe(5);
			expect(putInWindow(merged, m(4), 'student')).toBe(merged);
			expect(ids(putInWindow(merged, m(6), 'student'))).toEqual([5, 6, 9, 31, 32]);
		});

		it('쪽에 보일 글이 하나도 없으면 경계를 지킨다', () => {
			expect(mergeOlder(chat([31], true), { messages: [], has_more: true }).floor).toBe(31);
		});

		it('이미 있는 번호는 한 번만 남고 지금 목록 쪽을 지킨다(다시 눌러도 두 번 붙지 않음)', () => {
			const base = chat([2, 31], true);
			base.messages[0] = { id: 2, hidden: true, mine: true };
			const merged = mergeOlder(base, { messages: [m(1), m(2)], has_more: true });
			expect(ids(merged)).toEqual([1, 2, 31]);
			expect(merged.messages[1]).toEqual({ id: 2, hidden: true, mine: true });
			expect(merged.has_more).toBe(true);
		});

		it('순서가 섞여 와도 번호 순이다', () => {
			const merged = mergeOlder(chat([31], true), { messages: [m(3), m(1)], has_more: false });
			expect(ids(merged)).toEqual([1, 3, 31]);
		});

		it('모드·프로젝터 표시는 그대로다', () => {
			const base = { ...chat([31], true), mode: 'read_only' as const, on_projector: true, server_now: 'x' };
			const merged = mergeOlder(base, { messages: [m(1)], has_more: false });
			expect([merged.mode, merged.on_projector, merged.server_now]).toEqual(['read_only', true, 'x']);
		});
	});
});

describe('seq 순서 병합·경계 (007 T005)', () => {
	const ms = (id: number, seq: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
		id,
		seq,
		author: 'student',
		nickname: `학생${id}`,
		body: `글${id}`,
		at: '2026-03-01T09:00:00+00:00',
		...extra
	});

	it('승인된 글이 더 큰 seq로 오면 기존 자리를 빼고 맨 아래로 옮긴다', () => {
		const list = [ms(1, 1), ms(2, 2, { mine: true }), ms(3, 3)];
		const next = putMessage(list, ms(2, 10), 'student');
		expect(next.map((x) => [x.id, x.seq])).toEqual([
			[1, 1],
			[3, 3],
			[2, 10]
		]);
		expect(next[2].mine).toBe(true);
	});

	it('hideMessage는 학생 숨김 항목에서도 seq를 유지한다', () => {
		const list = [ms(1, 10, { mine: true }), ms(2, 20)];
		const next = hideMessage(list, 1, 'student');
		expect(next[0]).toEqual({ id: 1, seq: 10, hidden: true, mine: true });
	});

	it('windowed와 putInWindow는 id가 아니라 seq로 경계를 정한다', () => {
		const c = windowed({
			mode: 'free',
			on_projector: false,
			messages: [ms(10, 41), ms(2, 50)], // id는 2가 작지만 seq는 41이 경계다
			has_more: true
		});
		expect(c.floor).toBe(41);
		expect(putInWindow(c, ms(99, 40), 'student')).toBe(c); // seq < 41 무시
		const moved = putInWindow(c, ms(2, 60), 'student'); // 이미 가진 글이 더 큰 seq로 승인
		expect(moved.messages.map((x) => [x.id, x.seq])).toEqual([
			[10, 41],
			[2, 60]
		]);
	});

	it('mergeOlder는 이전 쪽에 옛 seq가 와도 이미 승인된 새 seq 글을 아래에 유지한다', () => {
		const base = windowed({
			mode: 'free',
			on_projector: false,
			messages: [ms(3, 30), ms(2, 50)], // id=2는 seq=50으로 승인돼 맨 아래에 있음
			has_more: true
		});
		const merged = mergeOlder(base, { messages: [ms(1, 10), ms(2, 20)], has_more: false });
		expect(merged.messages.map((x) => [x.id, x.seq])).toEqual([
			[1, 10],
			[3, 30],
			[2, 50]
		]);
		expect(merged.has_more).toBe(false);
	});
});

describe('승인제 (007 T010)', () => {
	const NOW = Date.parse('2026-03-01T09:00:10+00:00');
	const soon = '2026-03-01T09:00:13+00:00';
	const past = '2026-03-01T09:00:05+00:00';

	it('putMessage: 승인 대기·승인됨으로 오는 글에는 이전 공개 시각을 되살리지 않는다(교수)', () => {
		const before = [student(1, { hidden: false, pending_until: soon })];
		const held = putMessage(before, student(1, { review: 'pending' }), 'professor');
		expect(held[0]).toMatchObject({ id: 1, review: 'pending', hidden: false });
		expect(held[0]).not.toHaveProperty('pending_until');
		const approved = putMessage(held, student(1, { seq: 9, review: 'approved' }), 'professor');
		expect(approved[0]).toMatchObject({ review: 'approved', seq: 9 });
		expect(approved[0]).not.toHaveProperty('pending_until');
	});

	it('putMessage: 공개 알림(review 없음)에는 이전 공개 시각을 지킨다(기존 동작)', () => {
		const before = [student(1, { hidden: false, pending_until: soon })];
		expect(putMessage(before, student(1), 'professor')[0].pending_until).toBe(soon);
	});

	it('putMessage: 내 글이 승인돼 공개 알림이 오면 mine은 남고 review는 사라진다', () => {
		const before = [student(1, { mine: true, review: 'pending' })];
		const next = putMessage(before, student(1, { seq: 8 }), 'student');
		expect(next[0]).toMatchObject({ mine: true, seq: 8 });
		expect(next[0]).not.toHaveProperty('review');
	});

	it('holdMessages(교수): 목록에 있는 번호를 승인 대기로 바꾸고 공개 시각을 지운다. 모르는 번호가 있으면 null', () => {
		const list = [student(1, { hidden: false, pending_until: soon }), student(2, { hidden: true, pending_until: soon })];
		const held = holdMessages(list, [1, 2], 'professor')!;
		expect(held.map((m) => [m.id, m.review, m.hidden, 'pending_until' in m])).toEqual([
			[1, 'pending', false, false],
			[2, 'pending', true, false]
		]);
		expect(list[0].review).toBeUndefined(); // 원래 목록은 바꾸지 않는다
		expect(holdMessages(list, [1, 3], 'professor')).toBeNull();
	});

	it('holdMessages(학생): 내 글만 바꾸고 남의 글·모르는 번호는 무시한다. 바뀐 것이 없으면 같은 배열', () => {
		const list = [student(1), student(2, { mine: true, pending_until: soon })];
		const held = holdMessages(list, [1, 2, 9], 'student')!;
		expect(held[0]).toBe(list[0]);
		expect(held[1]).toMatchObject({ id: 2, mine: true, review: 'pending' });
		expect(held[1]).not.toHaveProperty('pending_until');
		expect(holdMessages(list, [1, 9], 'student')).toBe(list);
	});

	it('holdMessages(프로젝터): 아무것도 바꾸지 않는다', () => {
		const list = [student(1)];
		expect(holdMessages(list, [1], 'projector')).toBe(list);
	});

	it('windowed: window_seq가 있으면 경계로 쓰고 필드는 떼어 낸다. 없으면 가장 작은 seq', () => {
		const messages = [student(1, { seq: 5, mine: true }), student(2, { seq: 100 }), student(3, { seq: 101 })];
		const withSeq = windowed({ mode: 'approval', on_projector: false, messages, has_more: true, window_seq: 100 });
		expect(withSeq.floor).toBe(100);
		expect(withSeq).not.toHaveProperty('window_seq');
		expect(windowed({ mode: 'free', on_projector: false, messages, has_more: true }).floor).toBe(5);
		expect(windowed({ mode: 'free', on_projector: false, messages, has_more: false, window_seq: 100 })).not.toHaveProperty('floor');
	});

	it('putInWindow: 경계(window_seq) 아래의 모르는 글은 넣지 않는다', () => {
		const chat = windowed({
			mode: 'approval',
			on_projector: false,
			messages: [student(1, { seq: 5, mine: true }), student(2, { seq: 100 })],
			has_more: true,
			window_seq: 100
		});
		expect(putInWindow(chat, student(7, { seq: 50 }), 'student')).toBe(chat);
		expect(putInWindow(chat, student(8, { seq: 120 }), 'student').messages.map((m) => m.id)).toEqual([1, 2, 8]);
	});

	describe('pendingCount: 교수 채팅 탭 옆 대기 N(AC11)', () => {
		const list = (extra: ChatMessage[]) => extra;
		it('승인 대기와 공개 전 자유 글을 센다. 숨긴 글·공개된 글·교수 글·승인된 글은 세지 않는다', () => {
			const messages = list([
				student(1, { review: 'pending', hidden: false }),
				student(2, { hidden: false, pending_until: soon }),
				student(3, { hidden: false, pending_until: past }),
				student(4, { hidden: true, review: 'pending' }),
				student(5, { hidden: true, pending_until: soon }),
				student(6, { hidden: false, review: 'approved' }),
				professorPost(7)
			]);
			expect(pendingCount(messages, NOW)).toBe(2);
		});

		it('공개 시각이 지나면 줄어든다(정각은 공개)', () => {
			const messages = [student(1, { hidden: false, pending_until: soon })];
			expect(pendingCount(messages, NOW)).toBe(1);
			expect(pendingCount(messages, Date.parse(soon))).toBe(0);
			expect(pendingCount([], NOW)).toBe(0);
		});
	});
});
