<script lang="ts">
	import { untrack } from 'svelte';
	import {
		connectAttendanceCode,
		SLOT_MS,
		type AttendanceCode,
		type AttendanceCodeSnapshot
	} from '#lib/attendanceCode.js';
	import type { AttendanceWindow } from '#lib/classLive.js';
	import Icon from './Icon.svelte';

	// 프로젝터 화면의 출석코드 카드(003 AC8, AC9, T019). 출석을 받는 동안만 오른쪽 사이드바(400px)에 있다.
	// - 숫자 6자리는 한 줄이고, 카드 폭에 맞춘 가장 큰 크기다(T014·plan: 1080p에서 높이 약 64px). 카드 밖으로 넘치지 않는다.
	// - 원형 표시는 다음 코드까지 남은 시간(서버 시각)이다. "15초마다 바뀝니다".
	// - 코드는 T015 모듈이 HTTP로 서버 시각에 맞춰 바꾼다. 교수 연결이 끊겨도 프로젝터는 따로 계속 바꾼다(C12).
	// - 학생 모두가 보는 화면이라 화면 낭독기 알림 자리를 두지 않는다(누르는 것도 없다).
	type Props = {
		classroomId: number;
		sessionId: number;
		/** `live`의 출석 창 요약. 열려 있을 때만 카드가 있다. */
		attendanceWindow: AttendanceWindow | null;
		/** 수업 연결(WebSocket)이 끊겼다. */
		offline: boolean;
		/** 마감 시각이 되어 닫혔다. 수업 상태를 다시 받는다. */
		onClosed: () => void;
		/** 카드가 보이고 사라질 때. 화면은 이것으로 사이드바 자리를 만들고 치운다(AC9: 슬라이드가 화면 가득으로 돌아간다). */
		onVisibleChange: (visible: boolean) => void;
	};
	let { classroomId, sessionId, attendanceWindow, offline, onClosed, onVisibleChange }: Props = $props();

	const TICK_MS = 250;
	const RING = 2 * Math.PI * 15; // 원 둘레(r=15)
	// 숫자 6자리 한 줄의 폭은 글자 크기의 약 3.3배다(T014, 굵은 고정폭 숫자). 카드 폭 ÷ 3.4로 시작하고,
	// 글꼴이 더 넓어 넘치면(기기마다 글꼴이 다르다) 실제 폭을 재서 그만큼 줄인다
	const DIGITS_RATIO = 3.4;

	let snap = $state<AttendanceCodeSnapshot | null>(null);
	let serverNow = $state(0);
	let connection: AttendanceCode | null = null;
	let digitsBox = $state<HTMLElement | null>(null);
	let digitsText = $state<HTMLElement | null>(null);
	let fit = $state(1); // 넘칠 때 줄이는 비율(1이면 그대로)

	const active = $derived(attendanceWindow?.open === true);
	const denied = $derived(snap?.status === 'denied');
	const blurred = $derived(!denied && (offline || !!snap?.stale));
	// 받기 전의 빈 카드로 슬라이드를 줄이지 않는다. 코드가 있거나 알릴 것(끊김, 볼 수 없음)이 있을 때만 보인다
	const visible = $derived(
		active && !!snap && snap.status !== 'closed' && (!!snap.code || blurred || denied)
	);
	const remaining = $derived(
		snap?.slotEndsAt == null ? 0 : Math.min(1, Math.max(0, (snap.slotEndsAt - serverNow) / SLOT_MS))
	);

	$effect(() => {
		onVisibleChange(visible);
	});
	// 카드가 사라지면(수업이 끝나 화면이 이 카드를 치움) 사이드바 자리도 치우게 알린다
	$effect(() => () => onVisibleChange(false));

	// 숫자가 카드 폭을 넘치면 줄인다. 코드가 바뀔 때마다(글자마다 폭이 조금 다를 수 있다) 다시 잰다
	$effect(() => {
		void snap?.code;
		const box = digitsBox;
		const text = digitsText;
		if (!box || !text) return;
		const available = box.clientWidth;
		const used = text.scrollWidth / untrack(() => fit); // 줄이기 전의 폭(지금 비율로 되돌려 잰다)
		if (!available || !used) return; // 그려지기 전(또는 jsdom)
		fit = Math.min(1, available / used);
	});

	// 연결은 (강좌, 회차, 열림)이 바뀔 때만 다시 만든다. 연장·다시 받기로 창 요약만 바뀌면 아래에서 다시 받기만 한다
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

	// 받는 중인 동안 창 요약이 바뀌면(연장, 다시 받기) 다시 받는다. 처음 연 때와 닫혔다 열린 때는 새로 연결하며 받는다
	let lastWindow = '';
	$effect(() => {
		const w = attendanceWindow;
		const key = w ? `${w.opened_at}|${w.closes_at}|${w.closed_at}` : '';
		if (connection && lastWindow && key !== lastWindow) connection.refresh();
		lastWindow = connection ? key : '';
	});
</script>

{#if visible}
	<section
		aria-label="출석코드"
		class="flex w-full flex-col items-center gap-4 overflow-hidden rounded-2xl bg-background p-6 text-foreground"
	>
		<div class="flex w-full items-center justify-between">
			{#if snap?.code}
				<svg viewBox="0 0 36 36" class="size-16" aria-hidden="true">
					<circle cx="18" cy="18" r="15" fill="none" stroke="var(--border)" stroke-width="4" />
					<circle
						data-ring
						data-remaining={remaining.toFixed(3)}
						cx="18"
						cy="18"
						r="15"
						fill="none"
						stroke="var(--info)"
						stroke-width="4"
						stroke-linecap="round"
						stroke-dasharray={RING}
						stroke-dashoffset={RING * (1 - remaining)}
						transform="rotate(-90 18 18)"
					/>
				</svg>
			{:else}
				<span></span>
			{/if}
			{#if blurred}
				<span class="flex items-center gap-1 text-base text-warning-text">
					<Icon name="warning-circle" class="size-5" />연결 끊김
				</span>
			{/if}
		</div>
		<div class="w-full text-center [container-type:inline-size]" bind:this={digitsBox}>
			{#if snap?.code}
				<span
					bind:this={digitsText}
					data-testid="projector-code"
					data-stale={blurred ? 'true' : 'false'}
					class="inline-block leading-none font-bold whitespace-nowrap tabular-nums {blurred
						? 'text-muted-foreground'
						: ''}"
					style="font-size: calc(100cqw / {DIGITS_RATIO} * {fit})"
				>
					{snap.code}
				</span>
			{:else if denied}
				<p class="text-center text-lg text-destructive-strong">{snap?.message}</p>
			{/if}
		</div>
		{#if snap?.code}<p class="text-xl text-muted-foreground">15초마다 바뀝니다</p>{/if}
	</section>
{/if}
