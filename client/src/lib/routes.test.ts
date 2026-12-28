import { describe, expect, it } from 'vitest';
import { COURSE_TABS, courseTabOf, isClassScreen, isViewerScreen } from './routes';

describe('수업 중 화면(메뉴바 없음, 002 AC12, AC21)', () => {
	it('교수 수업 화면과 프로젝터 화면이다', () => {
		expect(isClassScreen('/courses/7/live')).toBe(true);
		expect(isClassScreen('/courses/7/live/')).toBe(true);
		expect(isClassScreen('/courses/12/projector')).toBe(true);
	});

	it('그 밖의 화면은 아니다', () => {
		for (const path of ['/courses', '/courses/7/admin', '/courses/live', '/courses/7/live/x', '/mypage', '/join/abc']) {
			expect(isClassScreen(path)).toBe(false);
		}
	});
});

describe('강좌 탭 주소 (009 T008, 008 T025)', () => {
	it('탭은 회차 / 수강생 / 초대 링크 / 참여 / 수업 후 공개 / 설정 순서다', () => {
		expect(COURSE_TABS.map((t) => t.label)).toEqual(['회차', '수강생', '초대 링크', '참여', '수업 후 공개', '설정']);
		expect(COURSE_TABS.map((t) => t.slug)).toEqual(['sessions', 'roster', 'invite', 'participation', 'publish', 'settings']);
	});

	it('탭 주소에서 현재 탭을 돌려준다(하위 주소 포함)', () => {
		expect(courseTabOf('/courses/7/sessions')).toBe('sessions');
		expect(courseTabOf('/courses/7/sessions/')).toBe('sessions');
		expect(courseTabOf('/courses/7/sessions/12')).toBe('sessions');
		expect(courseTabOf('/courses/7/participation')).toBe('participation');
		expect(courseTabOf('/courses/7/publish')).toBe('publish');
		expect(courseTabOf('/courses/7/settings')).toBe('settings');
	});

	it('탭이 아닌 주소는 null이다', () => {
		for (const p of ['/courses/7', '/courses/7/admin', '/courses/7/live', '/courses/x/sessions', '/courses/7/sessionsx', '/courses', '/mypage']) {
			expect(courseTabOf(p)).toBeNull();
		}
	});
});

describe('독립 뷰어 화면 (011 T005)', () => {
	it('/viewer/pdf만 참이다', () => {
		expect(isViewerScreen('/viewer/pdf')).toBe(true);
		expect(isViewerScreen('/viewer/pdf/')).toBe(true);
		expect(isViewerScreen('/viewer/other')).toBe(false);
		expect(isViewerScreen('/viewer/pdf/extra')).toBe(false);
		expect(isViewerScreen('/courses/7/live')).toBe(false);
	});
});
