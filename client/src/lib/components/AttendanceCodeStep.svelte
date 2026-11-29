<script lang="ts">
	import Icon from './Icon.svelte';

	// 학생 입장 흐름 끝의 출석코드 단계(003 AC10, T020). 출석을 받는 동안 아직 결석인 학생에게 수업 화면 대신 보인다.
	// 코드는 교실 화면(프로젝터)의 숫자다. 결과에 따른 안내(틀림·잠김·출석 완료)의 자세한 동작은 T021, 수기 출석 요청
	// 대화상자는 T022에서 더한다. 여기서는 서버가 준 안내를 그대로 보인다.
	type Props = {
		/** 강좌 이름(수업 정보 줄). */
		classroom: string;
		/** 회차 제목. */
		session: string;
		/** 6자리를 보낸다. 거절되면 보일 안내를, 성공하면 null을 돌려준다. */
		onSubmit: (code: string) => Promise<string | null>;
		heading?: HTMLElement | null;
	};
	let { classroom, session, onSubmit, heading = $bindable(null) }: Props = $props();

	const GUIDE = '교실 화면의 숫자 6자리를 입력하세요. 15초마다 바뀌니 보이는 숫자를 바로 입력하세요.';
	const INCOMPLETE = '숫자 6자리를 모두 입력해 주세요.';

	let code = $state('');
	let error = $state<string | null>(null);
	let busy = $state(false);
	let codeInput = $state<HTMLInputElement | null>(null);

	function onCodeInput(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		// 숫자만 6자리까지(붙여 넣은 공백·글자는 뺀다). 입력 칸의 값도 정리한 값으로 맞춘다
		code = target.value.replace(/\D/g, '').slice(0, 6);
		target.value = code;
		error = null;
	}

	async function submit(event: Event) {
		event.preventDefault();
		if (busy) return;
		if (code.length !== 6) {
			error = INCOMPLETE;
			codeInput?.focus();
			return;
		}
		busy = true;
		error = null;
		try {
			error = await onSubmit(code);
			if (error) codeInput?.focus();
		} finally {
			busy = false;
		}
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
			class="input h-[72px] text-center font-mono text-4xl font-semibold tracking-[0.3em]"
			bind:this={codeInput}
			value={code}
			oninput={onCodeInput}
			aria-invalid={error ? 'true' : undefined}
			aria-describedby={error ? 'attendance-code-error' : undefined}
		/>
		<div role="alert">
			{#if error}
				<p id="attendance-code-error" class="flex items-start gap-1.5 text-sm font-medium text-destructive-strong">
					<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{error}
				</p>
			{/if}
		</div>
	</div>
	<button type="submit" class="btn btn-default btn-lg w-full" aria-disabled={busy}>
		{busy ? '확인하는 중…' : '출석하기'}
	</button>
</form>

<section class="card gap-3 py-4" aria-labelledby="attendance-help-title">
	<div class="card-content flex flex-col gap-1">
		<h2 id="attendance-help-title" class="font-semibold">코드를 넣을 수 없나요?</h2>
		<p class="text-sm text-muted-foreground">
			교실 화면이 보이지 않거나 시간 안에 넣지 못했다면 교수님께 수기 출석을 요청할 수 있습니다.
		</p>
	</div>
</section>
