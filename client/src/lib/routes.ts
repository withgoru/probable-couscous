/** 수업 중 화면(교수 수업 화면, 프로젝터 화면). 공통 메뉴바를 그리지 않는다(002 AC12, AC21, screens.md). */
export function isClassScreen(pathname: string): boolean {
	return /^\/courses\/\d+\/(live|projector)\/?$/.test(pathname);
}

/** 앱 틀(공통 메뉴바)을 그리지 않는 독립 뷰어 화면(011 T005). */
export function isViewerScreen(pathname: string): boolean {
	return /^\/viewer\/pdf\/?$/.test(pathname);
}

/** 강좌 화면의 탭(009 AC12). 순서가 곧 화면의 순서다. 주소는 `/courses/{id}/{slug}`. */
export const COURSE_TABS = [
	{ slug: 'sessions', label: '회차' },
	{ slug: 'roster', label: '수강생' },
	{ slug: 'invite', label: '초대 링크' },
	{ slug: 'participation', label: '참여' },
	{ slug: 'publish', label: '수업 후 공개' },
	{ slug: 'settings', label: '설정' }
] as const;
export type CourseTab = (typeof COURSE_TABS)[number]['slug'];

/** 주소가 강좌 탭 화면이면 그 탭을, 아니면 null. 탭 아래 하위 주소(예: 회차 화면 `sessions/12`)도 그 탭이다. */
export function courseTabOf(pathname: string): CourseTab | null {
	const m = /^\/courses\/\d+\/([a-z]+)(?:\/.*)?$/.exec(pathname);
	const slug = m?.[1];
	return COURSE_TABS.find((t) => t.slug === slug)?.slug ?? null;
}
