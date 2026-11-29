<script lang="ts">
	import { SLOT_MS } from '#lib/attendanceCode.js';
	import { trackAttendanceCode } from '#lib/attendanceCodeState.svelte.js';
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

	const OFFLINE = '연결이 끊겼습니다. 다시 연결하는 중…';

	// 창이 열려 있는 동안 이 회차의 코드를 받고, 연장·다시 받기에 다시 받는다(공통, attendanceCodeState)
	const code = trackAttendanceCode(() => ({ classroomId, sessionId, attendanceWindow, onClosed }));
	const snap = $derived(code.snap);
	const serverNow = $derived(code.serverNow);
	const active = $derived(code.active);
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
