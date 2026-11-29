<script lang="ts">
	import {
		connectAttendanceCode,
		SLOT_MS,
		type AttendanceCode,
		type AttendanceCodeSnapshot
	} from '#lib/attendanceCode.js';
	import { untrack } from 'svelte';
	import type { AttendanceWindow } from '#lib/classLive.js';
	import Icon from './Icon.svelte';

	// 교수 수업 화면 위쪽의 출석코드 상자(003 AC2, AC3, T016). 창이 열려 있는 동안만 있다.
	// 코드는 T015 모듈이 서버 시각으로 바꾼다. 코드와 남은 시간은 aria-live 밖에 둔다(15초마다 읽으면 수업을 방해한다).
	// 끊김 안내만 알림 자리에 넣는다(오류 표 "교수 연결이 끊김": 안내와 흐린 코드, 낡은 코드는 띄우지 않는다)
	type Props = {
		classroomId: number;
		sessionId: number;
		/** `live`의 출석 창 요약. 열려 있을 때만 상자가 있다. */
		attendanceWindow: AttendanceWindow | null;
		/** 수업 연결(WebSocket)이 끊겼다. */
		offline: boolean;
		/** 마감 시각이 되어 닫혔다(또는 서버가 창이 없다고 했다). 수업 상태를 다시 받는다. */
		onClosed: () => void;
	};
	let { classroomId, sessionId, attendanceWindow, offline, onClosed }: Props = $props();

	const TICK_MS = 250;
	const OFFLINE = '연결이 끊겼습니다. 다시 연결하는 중…';

	let snap = $state<AttendanceCodeSnapshot | null>(null);
	let serverNow = $state(0);
	let connection: AttendanceCode | null = null;

	const active = $derived(attendanceWindow?.open === true);
	const visible = $derived(active && snap?.status !== 'closed');
	const denied = $derived(snap?.status === 'denied');
	const blurred = $derived(!denied && (offline || !!snap?.stale));
	// 수업 연결이 끊긴 것은 화면 위쪽 알림 자리가 이미 읽는다. 여기 알림 자리는 코드 받기만 끊겼을 때 읽는다(두 번 읽지 않게)
	const announce = $derived(!denied && !offline && !!snap?.stale);
	const secondsLeft = $derived(
		snap?.slotEndsAt == null ? null : Math.max(0, Math.ceil((snap.slotEndsAt - serverNow) / 1000))
	);
	const closesIn = $derived.by(() => {
		if (snap?.closesAt == null) return null;
		const total = Math.max(0, Math.ceil((snap.closesAt - serverNow) / 1000));
		return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
	});
	const barPercent = $derived(
		snap?.slotEndsAt == null ? 0 : Math.min(100, Math.max(0, ((snap.slotEndsAt - serverNow) / SLOT_MS) * 100))
	);

	// 창이 열려 있는 동안 이 회차의 코드를 받는다. 회차가 바뀌거나 창이 닫히거나 화면을 떠나면 멈춘다.
	// 연결은 (강좌, 회차, 열림)이 바뀔 때만 다시 만든다. 연장으로 창 요약만 바뀌면 아래에서 다시 받기만 한다
	const target = $derived(active ? `${classroomId}:${sessionId}` : null);
	$effect(() => {
		if (target === null) return;
		return untrack(() => start(classroomId, sessionId));
	});

	function start(classroomId: number, sessionId: number) {
		const live = connectAttendanceCode(classroomId, sessionId, { onClosed: () => onClosed() });
		connection = live;
		const unsubscribe = live.subscribe((s) => {
			snap = s;
			serverNow = live.serverNow();
		});
		const timer = setInterval(() => (serverNow = live.serverNow()), TICK_MS);
		return () => {
			clearInterval(timer);
			unsubscribe();
			live.stop();
			connection = null;
			snap = null;
		};
	}

	// 연장·다시 받기로 창 요약이 바뀌면(attendance.updated) 새 마감 시각을 받는다. 받는 중인 동안의 변화만 본다:
	// 처음 연 때와 닫혔다 다시 열린 때는 새로 연결하며 이미 받는다(두 번 받지 않게)
	let lastWindow = '';
	$effect(() => {
		const w = attendanceWindow;
		const key = w ? `${w.opened_at}|${w.closes_at}|${w.closed_at}` : '';
		if (connection && lastWindow && key !== lastWindow) connection.refresh();
		lastWindow = connection ? key : '';
	});
</script>

{#if visible}
	<section aria-label="출석코드" class="flex flex-wrap items-center gap-3 rounded-md border border-border px-3 py-2">
		{#if snap?.code}
			<span
				data-testid="attendance-code"
				data-stale={blurred ? 'true' : 'false'}
				class="font-mono text-3xl font-bold tracking-[0.15em] tabular-nums {blurred ? 'text-muted-foreground' : ''}"
			>
				{snap.code}
			</span>
		{/if}
		<div class="flex min-w-[10rem] flex-1 flex-col gap-1">
			{#if snap?.code && secondsLeft !== null}
				<div
					class="progress"
					role="progressbar"
					aria-label="다음 코드까지 남은 시간"
					aria-valuemin="0"
					aria-valuemax={SLOT_MS / 1000}
					aria-valuenow={secondsLeft}
					aria-valuetext="{secondsLeft}초"
				>
					<div class="progress-bar motion-reduce:transition-none" style="width: {barPercent}%"></div>
				</div>
				<p class="text-xs text-muted-foreground">{secondsLeft}초 후 바뀜 · 출석 마감 {closesIn}</p>
			{:else if !blurred && !denied}
				<p class="text-sm text-muted-foreground">출석코드를 받는 중…</p>
			{/if}
			<!-- 자리는 늘 두고 글만 넣는다. 처음부터 있는 알림 자리여야 화면 낭독기가 바뀐 글을 읽는다 -->
			<div role="status" class="text-sm">
				{#if denied}
					<p class="flex items-center gap-1 text-destructive-strong"><Icon name="warning-circle" class="size-4" />{snap?.message}</p>
				{:else if announce}
					<p class="flex items-center gap-1 text-warning-text"><Icon name="warning-circle" class="size-4" />{OFFLINE}</p>
				{/if}
			</div>
			{#if blurred && !announce}
				<!-- 수업 연결이 끊겼다. 같은 안내를 화면 위쪽 알림 자리가 이미 읽으므로 보이기만 한다 -->
				<p class="flex items-center gap-1 text-sm text-warning-text" aria-hidden="true">
					<Icon name="warning-circle" class="size-4" />{OFFLINE}
				</p>
			{/if}
		</div>
	</section>
{/if}
