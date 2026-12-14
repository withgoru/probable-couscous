<script lang="ts">
	import { untrack } from 'svelte';
	import { SLOT_MS } from '#lib/attendanceCode.js';
	import { trackAttendanceCode } from '#lib/attendanceCodeState.svelte.js';
	import type { AttendanceWindow } from '#lib/classLive.js';
	import Icon from './Icon.svelte';

	// 프로젝터 화면의 출석코드 배너(010 AC2~AC5). 출석을 받는 동안만 슬라이드 상자의 오른쪽 위에 얹힌다
	// (슬라이드 크기를 줄이지 않는다). 위치 기준(`relative`와 컨테이너 크기)은 이 배너를 놓는 화면이 정한다(T003).
	// - 어두운 불투명 바탕에 밝은 글자다(비침 없음). 왼쪽 위에는 얹지 않는다(002 AC21).
	// - 숫자는 한 줄이고 상자 폭에 맞춘 가장 큰 크기다. 크기는 자릿수에서 계산한다(4자리든 6자리든 넘치지 않는다).
	// - 코드는 모듈이 HTTP로 서버 시각에 맞춰 바꾼다. 끊겨도 프로젝터는 따로 계속 바꾼다(C12).
	// - 끊기면 코드를 흐리게 하고 안내를 배너 안에 보인다(AC5). 학생 모두가 보는 화면이라 낭독기 알림 자리가 아니다.
	type Props = {
		classroomId: number;
		sessionId: number;
		/** `live`의 출석 창 요약. 열려 있을 때만 배너가 있다. */
		attendanceWindow: AttendanceWindow | null;
		/** 수업 연결(WebSocket)이 끊겼다. */
		offline: boolean;
		/** 마감 시각이 되어 닫혔다. 수업 상태를 다시 받는다. */
		onClosed: () => void;
	};
	let { classroomId, sessionId, attendanceWindow, offline, onClosed }: Props = $props();

	const RING = 2 * Math.PI * 15; // 원 둘레(r=15)
	// 굵은 고정폭 숫자 한 자리의 폭은 글자 크기의 약 0.57배다. 상자 폭 ÷ (자릿수 × 0.57)로 시작하고,
	// 글꼴이 더 넓어 넘치면(기기마다 글꼴이 다르다) 실제 폭을 재서 그만큼 줄인다
	const DIGIT_WIDTH = 0.57;

	// 창이 열려 있는 동안 이 회차의 코드를 받고, 연장·다시 받기에 다시 받는다(공통, attendanceCodeState)
	const code = trackAttendanceCode(() => ({ classroomId, sessionId, attendanceWindow, onClosed }));
	const snap = $derived(code.snap);
	const serverNow = $derived(code.serverNow);
	const active = $derived(code.active);
	let digitsBox = $state<HTMLElement | null>(null);
	let digitsText = $state<HTMLElement | null>(null);
	let fit = $state(1); // 넘칠 때 줄이는 비율(1이면 그대로)

	const denied = $derived(snap?.status === 'denied');
	const blurred = $derived(!denied && (offline || !!snap?.stale));
	// 받기 전의 빈 상자는 그리지 않는다. 코드가 있거나 알릴 것(끊김, 볼 수 없음)이 있을 때만 보인다
	const visible = $derived(
		active && !!snap && snap.status !== 'closed' && (!!snap.code || blurred || denied)
	);
	const remaining = $derived(
		snap?.slotEndsAt == null ? 0 : Math.min(1, Math.max(0, (snap.slotEndsAt - serverNow) / SLOT_MS))
	);
	const digits = $derived(Math.max(1, snap?.code?.length ?? 6));

	// 숫자가 상자 폭을 넘치면 줄인다. 코드가 바뀔 때마다(글자마다 폭이 조금 다를 수 있다) 다시 잰다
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
</script>

{#if visible}
	<section
		aria-label="출석코드"
		data-projector-code-banner
		class="absolute top-[2cqh] right-[2cqw] z-10 flex w-[24cqw] flex-col items-center gap-[1cqh] overflow-hidden rounded-2xl bg-foreground p-[1.5cqw] text-background"
	>
		{#if snap?.code}
			<svg viewBox="0 0 36 36" class="size-[4cqw] flex-none" aria-hidden="true">
				<circle cx="18" cy="18" r="15" fill="none" stroke="var(--background)" stroke-opacity="0.35" stroke-width="4" />
				<circle
					data-ring
					data-remaining={remaining.toFixed(3)}
					cx="18"
					cy="18"
					r="15"
					fill="none"
					stroke="var(--background)"
					stroke-width="4"
					stroke-linecap="round"
					stroke-dasharray={RING}
					stroke-dashoffset={RING * (1 - remaining)}
					transform="rotate(-90 18 18)"
				/>
			</svg>
		{/if}
		<div class="w-full text-center [container-type:inline-size]" bind:this={digitsBox}>
			{#if snap?.code}
				<span
					bind:this={digitsText}
					data-testid="projector-code"
					data-stale={blurred ? 'true' : 'false'}
					class="inline-block leading-none font-bold whitespace-nowrap tabular-nums {blurred
						? 'opacity-40'
						: ''}"
					style="font-size: calc(100cqw / ({digits} * {DIGIT_WIDTH}) * {fit})"
				>
					{snap.code}
				</span>
			{:else if denied}
				<p class="text-center text-[1.6cqw]">{snap?.message}</p>
			{/if}
		</div>
		{#if blurred}
			<p data-notice class="flex items-center justify-center gap-[0.6cqw] text-center text-[1.4cqw] leading-tight">
				<Icon name="warning-circle" class="size-[1.8cqw] flex-none" />연결이 끊겼습니다. 다시 연결하는 중…
			</p>
		{/if}
	</section>
{/if}
