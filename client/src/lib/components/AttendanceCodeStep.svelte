<script lang="ts" module>
	/** 보낸 결과 중 단계에 남아 보일 것. 성공해 수업 화면으로 가면 null이다. */
	export type StepOutcome = {
		/** 입력 칸 아래 안내(서버가 준 문구 그대로). */
		message: string;
		/** 입력 칸을 비운다(틀린 코드, 막힘). 연결 실패면 숫자를 남겨 다시 누르게 한다. */
		clear?: boolean;
		/** 틀린 코드가 많아 막혔다. 이 초 동안 입력하거나 보낼 수 없다(AC13). */
		lockSeconds?: number;
	};
</script>

<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import Icon from './Icon.svelte';

	// 학생 입장 흐름 끝의 출석코드 단계(003 AC10, AC13, T020·T021). 출석을 받는 동안 아직 결석인 학생에게 수업 화면 대신 보인다.
	// 결과 중 단계에 남는 것(틀림, 막힘, 연결 실패)을 여기서 보이고, 수업 화면으로 가는 것(출석함, 마감)은 화면이 맡는다.
	type Props = {
		/** 강좌 이름(수업 정보 줄). */
		classroom: string;
		/** 회차 제목. */
		session: string;
		/** 6자리를 보낸다. 단계에 남아 보일 결과를, 수업 화면으로 가면 null을 돌려준다. */
		onSubmit: (code: string) => Promise<StepOutcome | null>;
		/** 수기 출석 요청을 연다(T022). 이미 보냈거나 거절됐으면 넘기지 않는다(다시 보낼 수 없다, AC17). */
		onRequest?: (opener: HTMLElement) => void;
		heading?: HTMLElement | null;
	};
	let { classroom, session, onSubmit, onRequest, heading = $bindable(null) }: Props = $props();

	const GUIDE = '교실 화면의 숫자 6자리를 입력하세요. 15초마다 바뀌니 보이는 숫자를 바로 입력하세요.';
	const INCOMPLETE = '숫자 6자리를 모두 입력해 주세요.';
	const LOCKED = (seconds: number) => `잠시 뒤에 다시 입력해 주세요. (${seconds}초)`;

	let code = $state('');
	let error = $state<string | null>(null);
	let busy = $state(false);
	let codeInput = $state<HTMLInputElement | null>(null);
	let submitButton = $state<HTMLButtonElement | null>(null);
	// 막힘(AC13): 풀리는 시각과 남은 초. 남은 초는 알림 자리 밖에 보인다(매초 읽지 않게)
	let lockedUntil = $state<number | null>(null);
	let lockLeft = $state(0);
	let lockStart = $state(0); // 막힐 때의 초(알림 자리에는 이것만 한 번 쓴다)
	let lockTimer: ReturnType<typeof setInterval> | null = null;
	const locked = $derived(lockedUntil !== null);

	function stopLock() {
		if (lockTimer) clearInterval(lockTimer);
		lockTimer = null;
	}
	onDestroy(stopLock);

	function lock(seconds: number) {
		stopLock();
		lockedUntil = Date.now() + seconds * 1000;
		lockLeft = seconds;
		lockStart = seconds;
		lockTimer = setInterval(async () => {
			const left = Math.ceil(((lockedUntil ?? 0) - Date.now()) / 1000);
			if (left > 0) {
				lockLeft = left;
				return;
			}
			stopLock();
			lockedUntil = null;
			error = null;
			await tick();
			codeInput?.focus(); // 풀리면 바로 입력할 수 있게
		}, 1000);
	}

	function onCodeInput(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		// 숫자만 6자리까지(붙여 넣은 공백·글자는 뺀다). 입력 칸의 값도 정리한 값으로 맞춘다
		code = target.value.replace(/\D/g, '').slice(0, 6);
		target.value = code;
		error = null;
	}

	async function submit(event: Event) {
		event.preventDefault();
		if (busy || locked) return;
		if (code.length !== 6) {
			error = INCOMPLETE;
			codeInput?.focus();
			return;
		}
		busy = true;
		error = null;
		try {
			const outcome = await onSubmit(code);
			if (!outcome) return;
			if (outcome.clear) code = '';
			if (outcome.lockSeconds && outcome.lockSeconds > 0) lock(outcome.lockSeconds);
			error = outcome.message;
		} finally {
			busy = false;
		}
		await tick();
		if (!locked) codeInput?.focus();
		// 입력 칸에서 Enter로 보냈다가 막히면 칸이 비활성이 되어 초점이 사라진다. 버튼으로 옮긴다(C14)
		else if (document.activeElement === document.body || document.activeElement === codeInput) submitButton?.focus();
	}
</script>

<div class="flex flex-col gap-1">
	<span class="text-sm text-muted-foreground">{classroom} · {session}</span>
	<h1 bind:this={heading} tabindex="-1" class="text-2xl leading-tight font-bold outline-none">출석코드</h1>
</div>

<p>{GUIDE}</p>

<!-- maxlength는 두지 않는다: 브라우저가 공백까지 세어 붙여 넣은 마지막 숫자를 막는다. 6자리 제한은 onCodeInput이 한다 -->
<form class="flex flex-col gap-5" onsubmit={submit} novalidate>
	<div class="flex flex-col gap-2">
		<label for="attendance-code" class="label">출석코드 6자리</label>
		<input
			id="attendance-code"
			type="text"
			inputmode="numeric"
			autocomplete="off"
			placeholder="000000"
			class="input h-[72px] text-center font-mono text-4xl font-semibold tracking-[0.3em] placeholder:text-muted-foreground/40"
			bind:this={codeInput}
			value={code}
			disabled={locked}
			oninput={onCodeInput}
			aria-invalid={error ? 'true' : undefined}
			aria-describedby={error ? 'attendance-code-error' : undefined}
		/>
		<!-- 알림 자리는 늘 있다. 막힌 동안에는 처음 한 번만 읽고(막힐 때의 초), 매초 세는 숫자는 알림 밖에 보인다 -->
		<div role="alert">
			{#if locked}
				<span class="sr-only">잠시 뒤에 다시 입력해 주세요. {lockStart}초 뒤에 입력할 수 있습니다.</span>
			{:else if error}
				<p id="attendance-code-error" class="flex items-start gap-1.5 text-sm font-medium text-destructive-strong">
					<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{error}
				</p>
			{/if}
		</div>
		{#if locked}
			<p id="attendance-code-error" class="flex items-start gap-1.5 text-sm font-medium text-destructive-strong">
				<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{LOCKED(lockLeft)}
			</p>
		{/if}
	</div>
	<button
		type="submit"
		class="btn btn-default btn-lg w-full aria-disabled:opacity-50"
		aria-disabled={busy || locked}
		bind:this={submitButton}
	>
		{busy ? '확인하는 중…' : '출석하기'}
	</button>
</form>

<!-- 수기 출석 요청 안내(AC10, AC17): 아직 요청하지 않았을 때만. 보냈거나 거절됐으면 다시 보낼 수 없다 -->
{#if onRequest}
	<section class="card gap-3 py-4" aria-labelledby="attendance-help-title">
		<div class="card-content flex flex-col gap-1">
			<h2 id="attendance-help-title" class="font-semibold">코드를 넣을 수 없나요?</h2>
			<p class="text-sm text-muted-foreground">
				교실 화면이 보이지 않거나 시간 안에 넣지 못했다면 교수님께 수기 출석을 요청할 수 있습니다.
			</p>
			<button
				type="button"
				class="btn btn-outline mt-2 self-start"
				onclick={(e) => onRequest?.(e.currentTarget as HTMLElement)}
			>
				수기 출석 요청 보내기
			</button>
		</div>
	</section>
{/if}
