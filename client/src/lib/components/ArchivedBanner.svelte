<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { ApiError, unarchiveClassroom, type Classroom } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { tick } from 'svelte';

	// 보관된 강좌 화면 위의 배너(009 AC17). 보관된 강좌는 기록만 볼 수 있고, 보관 후 6개월 안이면 다시 열 수 있다(001 AC52, AC53).
	// 다시 열면 강좌 정보를 다시 받아(app:sessions) 배너와 꺼진 쓰기 버튼이 함께 사라진다.
	let { classroom }: { classroom: Classroom } = $props();

	const CONFIRM = '다시 열면 학생이 같은 초대 링크로 다시 입장할 수 있습니다. 로그인 유지는 되살아나지 않아 학생은 이메일 인증부터 다시 합니다.';
	const EXPIRED = '보관 후 6개월이 지나 다시 열 수 없습니다.';
	const NETWORK = { title: '강좌를 다시 열지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };

	let asking = $state(false);
	let opener = $state<HTMLButtonElement | null>(null);

	async function reopen() {
		try {
			await unarchiveClassroom(classroom.id);
			return null;
		} catch (err) {
			if (err instanceof ApiError) return { title: err.message, hint: '다시 열 수 없으면 새 학기로 복제해 쓸 수 있습니다.' };
			return NETWORK;
		}
	}
	async function done() {
		asking = false;
		await invalidate('app:sessions');
	}
	async function cancel() {
		asking = false;
		await tick();
		opener?.focus();
	}
</script>

{#if classroom.status === 'archived'}
	<div class="mx-auto max-w-5xl px-6 pt-4 sm:px-8">
		<div role="status" class="alert alert-info">
			<Icon name="lock" />
			<div class="flex flex-wrap items-center justify-between gap-3">
				<div class="flex flex-col gap-0.5">
					<div class="alert-title">보관된 강좌입니다. 기록만 볼 수 있습니다.</div>
					{#if classroom.can_unarchive === false}<div class="text-sm">{EXPIRED}</div>{/if}
				</div>
				{#if classroom.can_unarchive === true}
					<button bind:this={opener} type="button" class="btn btn-outline" aria-haspopup="dialog" onclick={() => (asking = true)}>다시 열기</button>
				{/if}
			</div>
		</div>
	</div>
	{#if asking}
		<ConfirmDialog
			title="강좌를 다시 열까요?"
			description={CONFIRM}
			confirmLabel="다시 열기"
			busyLabel="다시 여는 중…"
			tone="default"
			onConfirm={reopen}
			onDone={done}
			onCancel={cancel}
		/>
	{/if}
{/if}
