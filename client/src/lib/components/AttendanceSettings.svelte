<script lang="ts">
	import { untrack } from 'svelte';
	import { ApiError, saveAttendanceMinutes } from '#lib/api.js';
	import Icon from './Icon.svelte';

	// 관리 페이지의 출석 받는 시간(003 AC1, T023). 5·10·15분 중에서 고르면 바로 저장한다. 처음 값은 10분이다.
	// 다음에 시작하는 수업부터 쓰인다(진행 중인 창은 그대로). 저장하지 못하면 원래 값으로 돌아가고 이유를 보인다.
	type Props = {
		classroomId: number;
		/** 지금 저장된 분. 없으면 10분. */
		minutes: number | undefined;
		/** 보관된 강좌: 수업을 시작할 수 없으니 안내를 바꾼다(값은 새 학기 복제에 쓰인다). */
		archived?: boolean;
	};
	let { classroomId, minutes, archived = false }: Props = $props();

	const CHOICES = [5, 10, 15] as const;
	const NETWORK = '저장하지 못했습니다. 네트워크 연결을 확인하고 다시 골라 주세요.';

	// 저장된 값(서버가 확인한 값)과 고른 값. 실패하면 고른 값을 저장된 값으로 되돌린다
	let saved = $state(untrack(() => minutes ?? 10));
	let chosen = $state(untrack(() => minutes ?? 10));
	let busy = $state(false);
	let notice = $state<{ ok: boolean; text: string } | null>(null);

	// 강좌 정보가 다시 오면(다른 탭에서 바꿈 등) 그 값을 따른다. 단, 강좌 정보의 값이 실제로 바뀌었고 저장 중이 아닐 때만이다.
	// lastProp은 강좌 정보에서 온 값만 따라간다(저장한 값으로 바꾸면 남아 있던 예전 값이 바뀐 것으로 보인다).
	// 관리 페이지는 명단·회차가 바뀔 때도 강좌를 다시 받으므로, 같은 값이 다시 오거나 저장 직후의 낡은 값이
	// 방금 저장한 값을 덮지 않게 한다(리뷰)
	let lastProp = untrack(() => minutes ?? 10);
	$effect(() => {
		const value = minutes ?? 10;
		untrack(() => {
			if (value === lastProp || busy) return;
			lastProp = value;
			saved = value;
			chosen = value;
		});
	});

	async function choose(value: number) {
		if (busy) return;
		if (value === saved) return;
		chosen = value;
		busy = true;
		notice = null;
		try {
			saved = await saveAttendanceMinutes(classroomId, value);
			chosen = saved;
			notice = { ok: true, text: '저장했습니다.' };
		} catch (e) {
			chosen = saved;
			notice = { ok: false, text: e instanceof ApiError ? e.message : NETWORK };
		} finally {
			busy = false;
		}
	}
</script>

<section class="card gap-3 py-5" aria-labelledby="attendance-minutes-title">
	<div class="card-header">
		<h2 id="attendance-minutes-title" class="card-title">출석 받는 시간</h2>
		<p class="text-sm text-muted-foreground">
			{archived
				? '보관된 강좌라 수업을 시작할 수 없습니다. 새 학기로 복제하면 이 값을 가져갑니다.'
				: '수업을 시작하면 이 시간 동안 출석코드를 받습니다. 다음에 시작하는 수업부터 쓰입니다.'}
		</p>
	</div>
	<div class="card-content flex flex-col gap-3">
		<div
			role="radiogroup"
			aria-labelledby="attendance-minutes-title"
			aria-busy={busy}
			class="flex flex-wrap gap-x-6 gap-y-2"
		>
			{#each CHOICES as value (value)}
				<!-- 라디오는 보이는 그대로 둔다: 초점 링(2px 실선)이 라디오 자체에 그려진다(C14). 누르는 범위는 label 44px -->
				<label class="flex min-h-11 cursor-pointer items-center gap-2 font-medium has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
					<input
						type="radio"
						name="attendance-minutes-{classroomId}"
						class="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
						{value}
						checked={chosen === value}
						disabled={busy && chosen !== value}
						onchange={() => choose(value)}
					/>
					{value}분
				</label>
			{/each}
		</div>
		<!-- 자리는 늘 두고 글만 넣는다 -->
		<div role="status" class="text-sm">
			{#if busy}
				<p class="text-muted-foreground">저장하는 중…</p>
			{:else if notice}
				<p class="flex items-center gap-1 {notice.ok ? 'text-success-text' : 'text-destructive-strong'}">
					<Icon name={notice.ok ? 'check' : 'warning-circle'} class="size-4" />{notice.text}
				</p>
			{/if}
		</div>
	</div>
</section>
