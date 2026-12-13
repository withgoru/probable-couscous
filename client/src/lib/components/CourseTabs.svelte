<script lang="ts">
	import { goto } from '$app/navigation';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { COURSE_TABS, type CourseTab } from '#lib/routes.js';

	// 009 T008. 현재 주소가 탭을 정한다(탭 누름은 goto, 본문은 라우트가 그린다). 방향키는 기존 ui/tabs가 처리한다.
	// 탭을 바꾸면 기록에 남아서 뒤로 가기·새로고침에 같은 탭이 열린다(AC5).
	let { courseId, current, children }: { courseId: number; current: CourseTab; children: import('svelte').Snippet } = $props();

	function change(value: string) {
		if (value === current) return;
		void goto(`/courses/${courseId}/${value}`);
	}
</script>

<Tabs.Root value={current} onValueChange={change} class="gap-0">
	<!-- 좁은 화면에서는 가로로 밀어 볼 수 있다(AC33) -->
	<div class="overflow-x-auto">
		<Tabs.List class="min-w-max">
			{#each COURSE_TABS as tab (tab.slug)}
				<Tabs.Trigger value={tab.slug} class="min-h-11 data-[state=active]:font-semibold">{tab.label}</Tabs.Trigger>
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
