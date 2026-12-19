<script lang="ts">
	import { untrack } from 'svelte';
	import { checkCancelStart } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';

	// 교수 수업 화면의 더보기 메뉴(002 AC55, AC57). 항목은 '수업 시작 취소' 하나다.
	// 확인 창과 취소 요청은 부른 쪽이 맡는다. 이 메뉴는 '취소를 골랐다'만 알린다(회차가 '수업 전'이 되면 이 메뉴는 사라진다)
	let {
		classroomId,
		sessionId,
		onChoose,
		triggerRef = $bindable(null)
	}: { classroomId: number; sessionId: number; onChoose: () => void; triggerRef?: HTMLButtonElement | null } = $props();

	type Check = { kind: 'checking' } | { kind: 'ok' } | { kind: 'no'; reason: string } | { kind: 'failed' };
	const FAILED = '취소할 수 있는지 확인하지 못했습니다. 네트워크 연결을 확인하고 메뉴를 다시 열어 주세요.';
	const NO_REASON = '지금은 수업 시작을 취소할 수 없습니다.';

	let check = $state<Check>({ kind: 'checking' });
	// 열 때마다, 닫을 때, 회차가 바뀔 때, 사라질 때 올린다. 늦게 온 응답은 번호가 다르면 버린다
	let round = 0;
	let chosen = false;

	async function ask() {
		const mine = ++round;
		const [c, s] = [classroomId, sessionId];
		check = { kind: 'checking' };
		try {
			const r = await checkCancelStart(c, s);
			if (mine !== round) return;
			check = r.cancellable ? { kind: 'ok' } : { kind: 'no', reason: r.reason || NO_REASON };
		} catch {
			if (mine === round) check = { kind: 'failed' };
		}
	}

	function onOpenChange(open: boolean) {
		if (open) {
			chosen = false;
			ask();
		} else round++;
	}

	$effect(() => {
		sessionId;
		untrack(() => round++);
		return () => {
			round++;
		};
	});

	const available = $derived(check.kind === 'ok');
	const reason = $derived(
		check.kind === 'checking' ? '확인하는 중…' : check.kind === 'no' ? check.reason : check.kind === 'failed' ? FAILED : null
	);

	function onSelect(event: Event) {
		// 쓸 수 없는 동안에는 고르기가 아무 일도 하지 않고 메뉴도 닫지 않는다
		if (!available) return event.preventDefault();
		chosen = true;
		onChoose();
	}
</script>

<DropdownMenu.Root {onOpenChange}>
	<DropdownMenu.Trigger bind:ref={triggerRef} class="btn btn-outline" data-more-menu-trigger>
		더보기<Icon name="nav-arrow-down" class="size-4" />
	</DropdownMenu.Trigger>
	<DropdownMenu.Content
		align="end"
		class="menu w-72"
		onCloseAutoFocus={(e) => {
			// 항목을 골라 확인 창이 열렸으면 초점은 창에 둔다(창을 닫을 때 부른 쪽이 이 버튼으로 돌려준다)
			if (chosen) e.preventDefault();
		}}
	>
		<!-- bits-ui의 disabled는 키보드 초점을 건너뛴다. 사유 글이 읽히도록 aria-disabled로 쓸 수 없음만 알린다 -->
		<DropdownMenu.Item class="menu-item" {onSelect}>
			{#snippet child({ props })}
				<!-- bits-ui가 aria-disabled를 제 값으로 덮으므로 props를 펼친 뒤에 다시 쓴다 -->
				<div {...props} aria-disabled={!available} aria-describedby={reason ? 'cancel-start-reason' : undefined}>
					<span class={available ? '' : 'opacity-60'}>수업 시작 취소</span>
				</div>
			{/snippet}
		</DropdownMenu.Item>
		<!-- 사유는 항목 밖의 글이다. 항목 안에 두면 보이는 글이 이름에 다 들지 않는다 -->
		{#if reason}<p id="cancel-start-reason" class="px-2 pb-2 text-xs text-foreground">{reason}</p>{/if}
	</DropdownMenu.Content>
</DropdownMenu.Root>
