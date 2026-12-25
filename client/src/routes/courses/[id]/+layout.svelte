<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { courseCrumbLabel } from '#lib/breadcrumb.js';
	import Breadcrumb from '#lib/components/Breadcrumb.svelte';
	import { SESSIONS_LOAD_FAILED } from '#lib/courseNotice.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import ArchivedBanner from '#lib/components/ArchivedBanner.svelte';
	import CourseSwitcher from '#lib/components/CourseSwitcher.svelte';
	import CourseTabs from '#lib/components/CourseTabs.svelte';
	import { startCourseWaiting } from '#lib/courseWaiting.js';
	import { courseTabOf, isClassScreen } from '#lib/routes.js';
	import type { CourseLayoutData } from './+layout.js';

	// 009 T007. 강좌 화면의 틀: 이동 경로, (T008) 탭 줄, 본문. 강좌와 회차 목록은 +layout.ts가 불러온다.
	let { data, children }: { data: CourseLayoutData; children: import('svelte').Snippet } = $props();

	const classScreen = $derived(isClassScreen(page.url.pathname)); // 수업 중 화면에는 이동 경로를 덧씌우지 않는다
	const tab = $derived(courseTabOf(page.url.pathname)); // 탭 주소가 아니면(옛 관리 페이지 등) 탭 줄을 덧씌우지 않는다
	// 회차 화면(009 T012): 이동 경로가 한 칸 늘어 마지막 칸이 회차 이름이다. 없는 회차면 '회차'
	const sessionKey = $derived(/^\/courses\/\d+\/sessions\/([^/]+)\/?$/.exec(page.url.pathname)?.[1] ?? null);
	const sessionName = $derived(
		sessionKey !== null && /^\d+$/.test(sessionKey)
			? (data.sessions?.find((s) => s.id === Number(sessionKey))?.title ?? '회차')
			: '회차'
	);
	const steps = $derived(
		data.classroom
			? sessionKey !== null
				? [
						{ label: '내 강좌', href: '/courses' },
						{ label: courseCrumbLabel(data.classroom), href: `/courses/${data.classroom.id}/sessions`, switcher: true },
						{ label: sessionName }
					]
				: [{ label: '내 강좌', href: '/courses' }, { label: courseCrumbLabel(data.classroom), switcher: true }]
			: [{ label: '내 강좌', href: '/courses' }, { label: '강좌' }]
	);
	// 009 T009. 수강생 탭의 대기 건수: 탭 줄이 보이는 동안 이 강좌의 실시간 연결을 레이아웃이 맡는다(탭을 옮겨도 이어진다)
	const tabCourseId = $derived(tab && data.classroom ? data.classroom.id : null);
	let waiting = $state(0);
	let assistantCodes = $state(0); // 설정 탭 옆: 조교가 '교수님께 알리기'를 누른 코드(007 AC21)
	$effect(() => {
		const id = tabCourseId;
		if (id === null) return;
		waiting = 0;
		assistantCodes = 0;
		return startCourseWaiting(id, (n, codes) => {
			waiting = n;
			assistantCodes = codes;
		});
	});
	let retrying = $state(false);
	async function retry() {
		retrying = true;
		try {
			await invalidate('app:sessions');
		} finally {
			retrying = false;
		}
	}
</script>

{#if classScreen}
	{@render children()}
{:else}
	<!-- 탭 화면에서는 스크롤해도 이동 경로와 탭 줄이 위에 남는다(AC23). 높이는 CourseTabs의 sticky top-15와 같은 3.75rem(pt-4 + 링크 44px)이다 -->
	<div class={tab ? 'sticky top-0 z-30 h-15 bg-background' : ''}>
		<div class="mx-auto flex max-w-5xl flex-col gap-4 px-6 pt-4 sm:px-8">
			<Breadcrumb {steps}>
				{#snippet switcher(step)}
					{#if data.classroom}<CourseSwitcher courseId={data.classroom.id} label={step.label} current={!step.href} />{/if}
				{/snippet}
			</Breadcrumb>
		</div>
	</div>
	{#if data.notice}
		<main class="mx-auto flex max-w-5xl flex-col gap-4 px-6 py-8 sm:px-8">
			<ErrorNotice title={data.notice.message} />
			<div class="flex flex-wrap gap-2 self-start">
				{#if data.notice.status !== 404}
					<button type="button" class="btn btn-outline" disabled={retrying} onclick={retry}>다시 시도</button>
				{/if}
				<a href="/courses" class="btn btn-outline">내 강좌로 돌아가기</a>
			</div>
		</main>
	{:else}
		<!-- 보관 배너와 다시 열기(009 T017). 보관 여부는 각 탭이 data.classroom.status로 읽는다 -->
		{#if data.classroom}<ArchivedBanner classroom={data.classroom} />{/if}
		{#if data.sessionsFailed}
			<div class="mx-auto flex max-w-5xl flex-col items-start gap-3 px-6 pt-4 sm:px-8">
				<ErrorNotice title={SESSIONS_LOAD_FAILED} />
				<button type="button" class="btn btn-outline" disabled={retrying} onclick={retry}>다시 시도</button>
			</div>
		{/if}
		{#if tab && data.classroom}
			<div class="mx-auto max-w-5xl px-6 pb-8 sm:px-8">
				<CourseTabs courseId={data.classroom.id} current={tab} {waiting} {assistantCodes}>
					{@render children()}
				</CourseTabs>
			</div>
		{:else}
			{@render children()}
		{/if}
	{/if}
{/if}
