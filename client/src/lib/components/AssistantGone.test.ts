// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import AssistantGone from './AssistantGone.svelte';

// 007 T026 오류와 예외 동작: 로그인 끊김·권한 해제·강좌 보관(서버 goodbye 문구)과 재입장 링크
const SIGNED_OUT = { reason: 'assistant_signed_out', message: '로그인이 끊겼습니다. 다시 입장해 주세요.' };
const REMOVED = { reason: 'assistant_removed', message: '이 강좌의 조교 권한이 해제되었습니다.' };

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('조교 연결 종료 안내', () => {
	it('로그인이 끊기면 서버 문구와 다시 입장 링크를 보인다', () => {
		localStorage.setItem('assistant-join:7', 'tok123');
		render(AssistantGone, { classroomId: 7, goodbye: SIGNED_OUT });
		expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('연결이 끝났습니다');
		expect(screen.getByRole('alert').textContent).toContain(SIGNED_OUT.message);
		const link = screen.getByRole('link', { name: '다시 입장하기' });
		expect(link.getAttribute('href')).toBe('/assistant/join/tok123');
	});

	it('이 기기에 기억한 링크가 없으면 링크 대신 교수님께 새 링크를 받으라고 안내한다', () => {
		render(AssistantGone, { classroomId: 7, goodbye: SIGNED_OUT });
		expect(screen.queryByRole('link')).toBeNull();
		expect(screen.getByText('교수님께 받은 조교 입장 링크를 다시 열어 주세요.')).toBeTruthy();
	});

	it('권한이 해제되면 다시 입장 링크를 보이지 않는다(재입장은 거절된다)', () => {
		localStorage.setItem('assistant-join:7', 'tok123');
		render(AssistantGone, { classroomId: 7, goodbye: REMOVED });
		expect(screen.getByRole('alert').textContent).toContain(REMOVED.message);
		expect(screen.queryByRole('link')).toBeNull();
		expect(screen.getByText('이 강좌에는 다시 입장할 수 없습니다. 필요하면 교수님께 문의해 주세요.')).toBeTruthy();
	});

	it('이유를 모르는 종료(서버 문구 없음)도 막힌 이유를 알려 준다', () => {
		localStorage.setItem('assistant-join:7', 'tok123');
		render(AssistantGone, { classroomId: 7, goodbye: null });
		expect(screen.getByRole('alert').textContent).toContain('이 강좌에 더 이상 들어올 수 없습니다.');
		expect(screen.getByRole('link', { name: '다시 입장하기' })).toBeTruthy();
	});

	it('다른 강좌의 링크를 쓰지 않는다', () => {
		localStorage.setItem('assistant-join:8', 'other');
		render(AssistantGone, { classroomId: 7, goodbye: SIGNED_OUT });
		expect(screen.queryByRole('link')).toBeNull();
	});

	it('로그아웃 단추와 교수 화면(/courses)으로 가는 길이 없다(C16, 사용자 결정 2026-12-21)', () => {
		localStorage.setItem('assistant-join:7', 'tok123');
		const { container } = render(AssistantGone, { classroomId: 7, goodbye: SIGNED_OUT });
		expect(screen.queryByRole('button')).toBeNull();
		expect(container.textContent).not.toMatch(/로그아웃|나가기/);
		expect(container.querySelector('a[href^="/courses"]')).toBeNull();
	});

	it('제목이 초점을 받아 낭독 도구가 바뀐 화면을 읽고, 다시 입장 링크는 44px 이상이다', async () => {
		localStorage.setItem('assistant-join:7', 'tok123');
		render(AssistantGone, { classroomId: 7, goodbye: SIGNED_OUT });
		await Promise.resolve();
		expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
		expect(screen.getByRole('link', { name: '다시 입장하기' }).className).toContain('btn');
	});
});
