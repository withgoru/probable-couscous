<script lang="ts">
	import { untrack } from 'svelte';
	import { ApiError, saveChatStartMode } from '#lib/api.js';
	import type { ChatMode } from '#lib/chat.js';
	import Icon from './Icon.svelte';

	// 강좌 설정 탭의 채팅 시작 모드(004 AC11, T023, 007 AC1). 자유·승인제·읽기 전용 중에서 고르면 바로 저장한다. 처음 값은 자유다.
	// 다음에 시작하는 수업부터 쓰인다(진행 중인 수업은 교수 화면의 스위치로 바꾼다). 보관된 강좌도 바꿀 수 있다(새 학기 복제에 쓰인다).
	// 동작은 바로 앞의 출석 받는 시간(AttendanceSettings)과 같다: 저장하지 못하면 원래 값으로 돌아가고 이유를 보인다(C12).
	type Props = {
		classroomId: number;
		/** 지금 저장된 값. 없으면 자유. */
		mode: ChatMode | undefined;
		/** 보관된 강좌: 수업을 시작할 수 없으니 안내를 바꾼다(값은 새 학기 복제에 쓰인다). */
		archived?: boolean;
	};
	let { classroomId, mode, archived = false }: Props = $props();

	const CHOICES: { value: ChatMode; label: string }[] = [
		{ value: 'free', label: '자유' },
		{ value: 'approval', label: '승인제' },
		{ value: 'read_only', label: '읽기 전용' }
	];
	const NETWORK = '저장하지 못했습니다. 네트워크 연결을 확인하고 다시 골라 주세요.';

	// 저장된 값(서버가 확인한 값)과 고른 값. 실패하면 고른 값을 저장된 값으로 되돌린다
	let saved = $state(untrack(() => mode ?? 'free'));
	let chosen = $state(untrack(() => mode ?? 'free'));
	let busy = $state(false);
	let notice = $state<{ ok: boolean; text: string } | null>(null);

	// 강좌 정보가 다시 오면(다른 탭에서 바꿈 등) 그 값을 따른다. 강좌 정보의 값이 실제로 바뀌었고 저장 중이 아닐 때만이다.
	// 설정 탭은 명단·회차가 바뀔 때도 강좌를 다시 받으므로, 같은 값이 다시 오거나 낡은 값이 방금 저장한 값을 덮지 않게 한다
	let lastProp = untrack(() => mode ?? 'free');
	$effect(() => {
		const value = mode ?? 'free';
		untrack(() => {
			if (value === lastProp || busy) return;
			lastProp = value;
			saved = value;
			chosen = value;
		});
	});

	async function choose(value: ChatMode) {
		if (busy || value === saved) return;
		chosen = value;
		busy = true;
		notice = null;
		try {
			saved = await saveChatStartMode(classroomId, value);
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

<section class="card gap-3 py-5" aria-labelledby="chat-start-mode-title">
	<div class="card-header">
		<h2 id="chat-start-mode-title" class="card-title">채팅 시작 모드</h2>
		<p class="text-sm text-muted-foreground">
			{archived
				? '보관된 강좌라 수업을 시작할 수 없습니다. 새 학기로 복제하면 이 값을 가져갑니다.'
				: '승인제로 시작하면 교수·조교가 승인한 글만 다른 학생에게 보입니다. 읽기 전용으로 시작하면 학생은 글을 읽기만 합니다. 다음에 시작하는 수업부터 쓰입니다.'}
		</p>
	</div>
	<div class="card-content flex flex-col gap-3">
		<div
			role="radiogroup"
			aria-labelledby="chat-start-mode-title"
			aria-busy={busy}
			class="flex flex-wrap gap-x-6 gap-y-2"
		>
			{#each CHOICES as { value, label } (label)}
				<!-- 출석 받는 시간과 같다: 초점 링은 라디오 자체에, 누르는 범위는 label 44px(C14) -->
				<label class="flex min-h-11 cursor-pointer items-center gap-2 font-medium has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
					<input
						type="radio"
						name="chat-start-mode-{classroomId}"
						class="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
						value={value}
						checked={chosen === value}
						disabled={busy && chosen !== value}
						onchange={() => choose(value)}
					/>
					{label}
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
