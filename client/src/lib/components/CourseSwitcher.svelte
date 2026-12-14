<script lang="ts">
	import { fetchClassrooms, type Classroom } from '#lib/api.js';
	import { courseCrumbLabel } from '#lib/breadcrumb.js';
	import Icon from '#lib/components/Icon.svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';

	// 009 AC9. 이동 경로의 강좌 칸: 누르면 같은 교수의 진행 중인 강좌 목록이 열리고, 고르면 그 강좌의 회차 탭으로 간다.
	// 목록은 열 때 한 번만 불러온다(레이아웃을 그릴 때는 부르지 않고, 열려 있는 동안 다시 부르지 않는다).
	let { courseId, label, current = false }: { courseId: number; label: string; current?: boolean } = $props();

	let phase = $state<'loading' | 'ready' | 'failed'>('loading');
	let courses = $state<Classroom[]>([]);
	let run = 0;

	async function load() {
		const mine = ++run;
		phase = 'loading';
		try {
			const list = await fetchClassrooms(fetch);
			if (mine !== run) return;
			courses = list.classrooms.filter((c) => c.status === 'active'); // 보관된 강좌는 넣지 않는다
			phase = 'ready';
		} catch {
			if (mine !== run) return;
			phase = 'failed';
		}
	}
</script>

<DropdownMenu.Root onOpenChange={(open) => open && load()}>
	<DropdownMenu.Trigger
		class="inline-flex min-h-11 max-w-[12rem] items-center gap-1 rounded-md py-2.5 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none sm:max-w-[20rem]"
		title={label}
		aria-current={current ? 'page' : undefined}
	>
		<span class="truncate">{label}</span><span class="sr-only">{' · 강좌 바꾸기'}</span>
		<Icon name="nav-arrow-down" class="size-4 shrink-0" />
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="start" class="menu w-72">
		{#if phase === 'loading'}
			<p class="px-3 py-2 text-sm text-muted-foreground">강좌 목록을 불러오는 중입니다.</p>
		{:else if phase === 'failed'}
			<p role="alert" class="px-3 py-2 text-sm text-destructive-strong">
				강좌 목록을 불러오지 못했습니다. 연결을 확인하고 메뉴를 다시 열어 주세요.
			</p>
		{:else}
			{#each courses as c (c.id)}
				<DropdownMenu.Item class="menu-item">
					{#snippet child({ props })}
						<a href="/courses/{c.id}/sessions" aria-current={c.id === courseId ? 'true' : undefined} {...props}>
							<span class="truncate">{courseCrumbLabel(c)}</span>
							{#if c.id === courseId}<Icon name="check" class="ml-auto size-4 shrink-0" />{/if}
						</a>
					{/snippet}
				</DropdownMenu.Item>
			{/each}
		{/if}
		<DropdownMenu.Separator class="menu-separator" />
		<DropdownMenu.Item class="menu-item">
			{#snippet child({ props })}
				<a href="/courses?new=1" {...props}><Icon name="plus" class="size-4" />새 강좌 만들기</a>
			{/snippet}
		</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>
