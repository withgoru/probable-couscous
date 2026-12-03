import { describe, expect, it } from 'vitest';
import { CHAT_MAX, chatLength, hideMessage, putMessage, type ChatMessage } from './chat';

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
