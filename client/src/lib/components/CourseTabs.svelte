<script lang="ts" module>
	// 탭을 방향키·누름으로 옮겼으면 이동이 끝난 뒤 새로 열린 탭에 초점을 돌려준다. 이동하면서 화면이 다시 그려져도(요소가 새로 만들어져도) 이어서 방향키를 쓸 수 있게 모듈에 둔다.
	let refocus = false;
</script>

<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { COURSE_TABS, type CourseTab } from '#lib/routes.js';

	// 009 T008. 현재 주소가 탭을 정한다(탭 누름은 goto, 본문은 라우트가 그린다). 방향키는 기존 ui/tabs가 처리한다.
	// 탭을 바꾸면 기록에 남아서 뒤로 가기·새로고침에 같은 탭이 열린다(AC5).
	// waiting: 수강생 탭에서 처리할 요청(입장 요청 + 대기 중인 인증) 건수. 0이면 숫자를 보이지 않는다(T009, AC12)
	// assistantCodes: 설정 탭에서 확인할 조교 인증 코드 건수(조교가 '교수님께 알리기'를 누른 것, 007 AC21). 같은 방식이다
	let {
		courseId,
		current,
		waiting = 0,
		assistantCodes = 0,
		children
	}: { courseId: number; current: CourseTab; waiting?: number; assistantCodes?: number; children: import('svelte').Snippet } = $props();
	const countOf = (slug: string) => (slug === 'roster' ? waiting : slug === 'settings' ? assistantCodes : 0);
	const hintOf = (slug: string, count: number) => (slug === 'settings' ? `확인할 조교 인증 코드 ${count}건` : `처리할 요청 ${count}건`);

	let root = $state<HTMLElement | null>(null);
	async function restoreFocus() {
		if (!refocus) return;
		await tick();
		const active = root?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
		if (!active) return;
		refocus = false;
		active.focus();
	}
	onMount(restoreFocus);
	afterNavigate(restoreFocus);

	function change(value: string) {
		if (value === current) return;
		refocus = true;
		// 초점은 이동이 끝난 뒤 restoreFocus가 새 탭으로 돌려준다
		void goto(`/courses/${courseId}/${value}`);
	}
</script>

<Tabs.Root bind:ref={root} value={current} onValueChange={change} class="gap-0">
	<!-- 좁은 화면에서는 가로로 밀어 볼 수 있다(AC33) -->
	<!-- 스크롤해도 이동 경로 바로 아래에 남는다(009 AC23, 이동 경로 높이 3.75rem은 +layout.svelte) -->
	<div class="sticky top-15 z-20 overflow-x-auto bg-background">
		<Tabs.List class="min-w-max">
			{#each COURSE_TABS as tab (tab.slug)}
				{@const count = countOf(tab.slug)}
				<Tabs.Trigger
					value={tab.slug}
					aria-label={count > 0 ? `${tab.label} ${count}, ${hintOf(tab.slug, count)}` : undefined}
					class="min-h-11 data-[state=active]:font-semibold"
				>
					{tab.label}
					{#if count > 0}
						<span class="ml-2 inline-flex min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-sm font-semibold text-secondary">{count}</span>
					{/if}
				</Tabs.Trigger>
			{/each}
		</Tabs.List>
	</div>
	{#each COURSE_TABS as tab (tab.slug)}
		<Tabs.Content value={tab.slug} class="pt-4">
			{#if tab.slug === current}
				{@render children()}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>
