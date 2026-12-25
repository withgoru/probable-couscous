<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, controlAttendance, type AttendanceAction } from '#lib/api.js';
	import type { LiveAttendance } from '#lib/classLive.js';
	import AttendanceCodeBox from './AttendanceCodeBox.svelte';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import Icon from './Icon.svelte';

	// 교수 수업 화면 위쪽 줄의 출석 자리(003 AC2, AC4~AC7, T017).
	// - 받는 동안: 출석코드 상자(T016), "출석 N / M", 5분 연장, 출석 마감(확인을 거친다).
	// - 마감한 뒤(창이 없거나 닫힘): "출석 마감 · 출석 N / M"과 출석 다시 받기. 이어서 하기로 연 회차도 이렇게 시작한다(AC7).
	// 서버가 진실이다(C13): 조작이 성공하거나 거절되면 수업 상태를 다시 받게 한다. 보통은 `attendance.updated`가
	// 먼저 와서 바뀌지만, 수업 연결이 끊긴 동안에도 화면이 낡은 버튼을 보이지 않게 한다.
	type Props = {
		classroomId: number;
		sessionId: number;
		/** `live.attendance`. 아직 받지 못했으면 아무것도 보이지 않는다. */
		attendance: LiveAttendance | undefined;
		offline: boolean;
		/** 출석 상태가 바뀌었거나 낡았을 수 있다(조작 뒤, 마감 시각). 수업 상태를 다시 받는다. */
		onStale: () => void;
		/** 확인 창이 열리고 닫힐 때. 열린 동안 화면은 슬라이드 넘기기 키를 받지 않는다. */
		onDialogChange?: (open: boolean) => void;
		/**
		 * 조교 화면(007 AC25, AC28). 출석코드 상자는 없다(코드는 교수만 받는다, `attendance/code`는 조교에게 403).
		 * 상자가 마감 시각에 알리던 일은 아래 타이머가 서버 시각으로 한다.
		 */
		assistant?: boolean;
		/** 서버 시각(ms). 조교 모드의 마감 타이머가 쓴다. 기본은 이 기기의 시계. */
		serverNow?: () => number;
	};
	let { classroomId, sessionId, attendance, offline, onStale, onDialogChange, assistant = false, serverNow = Date.now }: Props = $props();

	const FAILED: Record<AttendanceAction, string> = {
		extend: '연장하지 못했습니다.',
		close: '마감하지 못했습니다.',
		reopen: '출석을 다시 받지 못했습니다.'
	};
	const BUSY: Record<AttendanceAction, string> = {
		extend: '연장하는 중…',
		close: '마감하는 중…',
		reopen: '다시 여는 중…'
	};
	const MAX_TIMER_MS = 2 ** 31 - 1; // setTimeout이 받는 가장 긴 시간
	const NETWORK_HINT = '네트워크 연결을 확인하고 다시 눌러 주세요.';

	let busy = $state<AttendanceAction | null>(null);
	let problem = $state<{ title: string; hint?: string } | null>(null);
	let confirming = $state(false);
	let closeButton = $state<HTMLButtonElement | null>(null);
	let reopenButton = $state<HTMLButtonElement | null>(null);
	// 코드 상자가 마감 시각에 닫혔다(이 창). 수업 상태를 다시 받기 전에도 연장·마감 대신 다시 받기를 보인다
	let expiredWindow = $state<string | null>(null);

	const windowKey = $derived(
		attendance?.window ? `${attendance.window.opened_at}|${attendance.window.closes_at}` : null
	);
	const open = $derived(attendance?.window?.open === true && expiredWindow !== windowKey);
	const counted = $derived(typeof attendance?.present === 'number' && typeof attendance?.roster === 'number');
	const count = $derived(counted ? `출석 ${attendance!.present} / ${attendance!.roster}` : null);

	function describe(error: unknown, action: AttendanceAction) {
		return error instanceof ApiError ? { title: error.message } : { title: FAILED[action], hint: NETWORK_HINT };
	}

	/** 보내고, 성공하거나 서버가 거절하면(상태가 달랐다) 수업 상태를 다시 받는다. 연결 실패면 그대로 둔다. */
	async function send(action: AttendanceAction): Promise<{ title: string; hint?: string } | null> {
		try {
			if (action === 'extend' && attendance?.window?.closes_at) {
				await controlAttendance(classroomId, sessionId, action, fetch, attendance.window.closes_at);
			} else {
				await controlAttendance(classroomId, sessionId, action);
			}
			onStale();
			return null;
		} catch (e) {
			if (e instanceof ApiError) onStale();
			return describe(e, action);
		}
	}

	async function run(action: AttendanceAction) {
		if (busy || offline) return;
		busy = action;
		problem = null;
		try {
			problem = await send(action);
		} finally {
			busy = null;
		}
	}

	function openConfirm() {
		if (busy || offline) return;
		problem = null;
		confirming = true;
		onDialogChange?.(true);
	}

	function closeConfirm() {
		if (!confirming) return;
		confirming = false;
		onDialogChange?.(false);
	}

	async function confirmClose() {
		if (offline) return { title: FAILED.close, hint: NETWORK_HINT };
		busy = 'close';
		try {
			return await send('close');
		} finally {
			busy = null;
		}
	}

	async function afterClosed() {
		closeConfirm();
		// 마감되면 '출석 마감' 버튼이 사라진다. 초점을 '출석 다시 받기'로 옮긴다(C14: 초점을 잃지 않게)
		await tick();
		(reopenButton ?? closeButton)?.focus();
	}

	async function cancelConfirm() {
		closeConfirm();
		await tick();
		closeButton?.focus(); // 확인 창을 연 버튼으로 초점을 돌려준다
	}

	function onCodeClosed() {
		expiredWindow = windowKey;
		onStale();
	}

	// 조교 모드: 마감 시각이 되면 코드 상자 대신 이 타이머가 상태를 다시 받는다. 연장으로 마감 시각이 바뀌면 다시 잰다.
	// 시각은 서버 시각 차이로 잰다(기기 시계가 틀려도 마감 때 맞춰 바뀐다). 이 화면은 1초마다 갱신하지 않는다(AC31)
	$effect(() => {
		if (!assistant || !open || !attendance?.window) return;
		const closesAt = Date.parse(attendance.window.closes_at);
		if (!Number.isFinite(closesAt)) return;
		const key = windowKey;
		const wait = Math.max(0, closesAt - serverNow()) + 50;
		if (wait > MAX_TIMER_MS) return; // 시각이 어긋난 값. 타이머가 한도를 넘으면 곧바로 터지므로 걸지 않는다
		const timer = setTimeout(() => {
			expiredWindow = key;
			onStale();
		}, wait);
		return () => clearTimeout(timer);
	});
	// 다른 화면에서 마감했거나 시간이 지나 닫혔으면, 열린 채 남은 확인 창을 닫는다(누르면 거절된다)
	$effect(() => {
		if (!open && confirming) closeConfirm();
	});
	// 확인 창이 열린 채 이 자리가 사라지면(수업이 끝남, 회차가 바뀜) 화면의 키 막음을 풀어 준다
	$effect(() => () => {
		if (confirming) onDialogChange?.(false);
	});
</script>

{#if attendance}
	<div class="flex flex-col gap-1">
		<div class="flex flex-wrap items-center gap-2">
			{#if open}
				{#if !assistant}
					<AttendanceCodeBox
						{classroomId}
						{sessionId}
						attendanceWindow={attendance.window}
						{offline}
						onClosed={onCodeClosed}
					/>
				{/if}
				{#if count}<span class="font-semibold">{count}</span>{/if}
				<button
					type="button"
					class="btn btn-outline aria-disabled:opacity-50"
					disabled={offline}
					aria-disabled={busy !== null}
					onclick={() => run('extend')}
				>
					<Icon name="clock" />{busy === 'extend' ? BUSY.extend : '5분 연장'}
				</button>
				<button
					type="button"
					class="btn btn-outline text-destructive-strong aria-disabled:opacity-50"
					disabled={offline}
					aria-disabled={busy !== null}
					bind:this={closeButton}
					onclick={openConfirm}
				>
					출석 마감
				</button>
			{:else}
				<span class="font-semibold">{count ? `출석 마감 · ${count}` : '출석 마감'}</span>
				<button
					type="button"
					class="btn btn-outline aria-disabled:opacity-50"
					disabled={offline}
					aria-disabled={busy !== null}
					bind:this={reopenButton}
					onclick={() => run('reopen')}
				>
					<Icon name="refresh" />{busy === 'reopen' ? BUSY.reopen : '출석 다시 받기'}
				</button>
			{/if}
		</div>
		<!-- 자리는 늘 두고 글만 넣는다. 처음부터 있는 알림 자리여야 화면 낭독기가 바뀐 글을 읽는다 -->
		<div role="status" class="text-sm">
			{#if problem}
				<p class="flex flex-wrap items-center gap-1">
					<Icon name="warning-circle" class="size-4 text-destructive-strong" />
					<span class="text-destructive-strong">{problem.title}</span>
					{#if problem.hint}<span class="text-muted-foreground">{problem.hint}</span>{/if}
				</p>
			{/if}
		</div>
	</div>
{/if}

{#if confirming}
	<ConfirmDialog
		title="출석을 마감할까요?"
		description="이후에는 수기 보정으로만 출석할 수 있습니다."
		confirmLabel="출석 마감"
		busyLabel={BUSY.close}
		onConfirm={confirmClose}
		onDone={afterClosed}
		onCancel={cancelConfirm}
	/>
{/if}
