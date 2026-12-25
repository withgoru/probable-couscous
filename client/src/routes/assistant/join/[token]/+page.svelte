<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import {
		ApiError,
		notifyProfessorOfAssistant,
		resendAssistantCode,
		submitAssistantEmail,
		verifyAssistantCode,
		type CodeAnswer
	} from '#lib/api.js';
	import { rememberAssistantLink } from '#lib/assistantReentry.js';
	import CodeStep from '#lib/components/CodeStep.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	// 조교 입장(007 AC20, AC21, AC23, T025): 이메일 → 6자리 코드(CodeStep을 API 함수 주입으로 재사용) → 조교 화면.
	// 학생 입장(/join/{토큰})과 따로다: 이 화면은 학생 계정·닉네임·출석을 만들지 않고, 조교 쿠키는 이 강좌의 것만 심긴다.
	// 등록되지 않았거나 해제된 이메일은 서버 문구를 그대로 보인다(코드는 보내지 않는다).
	let { data }: PageProps = $props();

	type Step = 'email' | 'code';
	// 같은 규칙을 서버도 검사한다. 여기서는 서버에 묻기 전에 바로 알려 주려고 쓴다
	const EMAIL = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/;

	let step = $state<Step>('email');
	let closedLater = $state<string | null>(null); // 화면을 연 뒤에 링크가 폐기됐거나 강좌가 보관됐다
	let email = $state('');
	let sentTo = $state('');
	let maskedEmail = $state<string | undefined>(undefined);
	let waitSeconds = $state(60);
	let codeKey = $state(0);
	let emailError = $state<string | null>(null);
	let formError = $state<string | null>(null);
	let sending = $state(false);
	let emailInput = $state<HTMLInputElement | null>(null);
	let enteredId = 0; // 코드가 맞았을 때 서버가 알려 준 강좌 번호

	const closedMessage = $derived(closedLater ?? (data.invite.open ? null : data.invite.message));
	const classroomName = $derived(data.invite.open ? data.invite.name : null);

	async function go(next: Step, focus: 'heading' | 'email' = 'heading') {
		step = next;
		await tick();
		// 화면이 바뀐 것을 읽어 주는 도구에도 알리려고 새 제목으로 포커스를 옮긴다. 이메일로 돌아오면 바로 고칠 수 있게 칸으로
		(focus === 'email' ? emailInput : document.querySelector<HTMLElement>('main h1'))?.focus();
	}

	function onEmailInput() {
		emailError = null;
		formError = null;
	}

	async function submitEmail(event: SubmitEvent) {
		event.preventDefault();
		if (sending) return;
		const value = email.trim();
		formError = null;
		emailError = !value ? '이메일을 입력해 주세요.' : EMAIL.test(value) ? null : '이메일 형식을 확인해 주세요.';
		if (emailError) {
			emailInput?.focus();
			return;
		}
		sending = true;
		try {
			const res = await submitAssistantEmail(data.token, value);
			sentTo = value;
			waitSeconds = res.wait_seconds;
			maskedEmail = res.maskedEmail;
			codeKey += 1;
			await go('code');
		} catch (e) {
			if (e instanceof ApiError && (e.status === 404 || e.status === 403)) {
				closedLater = e.message;
			} else if (e instanceof ApiError && e.status === 429 && typeof e.data?.wait_seconds === 'number') {
				// 방금 코드를 보냈다. 막지 않고 그 코드를 입력하게 한다(다시 받기는 남은 시간 뒤에)
				sentTo = value;
				waitSeconds = e.data.wait_seconds;
				maskedEmail = typeof e.data.maskedEmail === 'string' ? e.data.maskedEmail : undefined;
				codeKey += 1;
				await go('code');
			} else if (e instanceof ApiError && e.field === 'email') {
				emailError = e.message; // 등록되지 않았거나 해제된 이메일(AC20)
				emailInput?.focus();
			} else {
				formError = e instanceof ApiError ? e.message : '인증 코드를 요청하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.';
			}
		} finally {
			sending = false;
		}
	}

	// CodeStep에 넣는 서버 호출. 코드가 맞으면 조교 화면으로 간다(학생 닉네임 같은 것은 없다)
	const actions = {
		verify: async (token: string, input: { email: string; code: string; keep_login: boolean }): Promise<CodeAnswer> => {
			const res = await verifyAssistantCode(token, input);
			enteredId = res.classroom_id;
			return { next: 'notice', nickname: '' };
		},
		resend: resendAssistantCode,
		notify: notifyProfessorOfAssistant
	};

	async function onVerified() {
		rememberAssistantLink(enteredId, data.token); // 로그인이 끊기면 조교 화면이 이 링크로 다시 입장하게 한다(T026)
		await goto(`/assistant/${enteredId}`);
	}

	function backToEmail() {
		go('email', 'email');
	}
</script>

<svelte:head>
	<title>{classroomName ? `${classroomName} 조교 입장` : '입장할 수 없습니다'} · 강의 상호작용 도구</title>
</svelte:head>

<!-- 휴대폰 한 손 사용을 기준으로 한 열. 390px 폭에서 가로 스크롤이 없어야 한다(AC31) -->
<main class="mx-auto flex min-h-dvh w-full max-w-md min-w-0 flex-col gap-6 px-6 pt-10 pb-8">
	{#if closedMessage}
		<h1 tabindex="-1" class="text-2xl leading-tight font-bold outline-none">입장할 수 없습니다</h1>
		<div class="alert alert-destructive">
			<Icon name="warning-circle" />
			<div class="alert-title leading-6 font-medium">{closedMessage}</div>
		</div>
	{:else if step === 'email'}
		<div class="flex flex-col gap-2">
			<span class="flex items-center gap-1.5 text-sm text-muted-foreground">
				<Icon name="shield-check" class="size-4" />조교 입장 링크로 들어왔습니다
			</span>
			<h1 tabindex="-1" class="text-2xl leading-tight font-bold break-words outline-none">
				{classroomName}<br />조교로 입장
			</h1>
			<p class="text-sm text-muted-foreground">교수님이 등록한 이메일로 입장합니다. 가입은 필요 없습니다.</p>
		</div>
		<!-- novalidate: 브라우저 기본 말풍선 대신 칸 옆에 한국어 안내를 보인다 -->
		<form class="flex flex-col gap-6" onsubmit={submitEmail} novalidate>
			<div class="flex flex-col gap-2">
				<label for="assistant-email" class="label">이메일</label>
				<input
					id="assistant-email"
					type="email"
					inputmode="email"
					autocomplete="email"
					class="input input-lg w-full min-w-0"
					placeholder="이메일 주소를 입력하세요"
					bind:this={emailInput}
					bind:value={email}
					oninput={onEmailInput}
					aria-invalid={emailError ? 'true' : undefined}
					aria-describedby={emailError ? 'assistant-email-error' : undefined}
				/>
				{#if emailError}
					<p id="assistant-email-error" class="flex items-start gap-1.5 text-sm font-medium text-destructive-strong">
						<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{emailError}
					</p>
				{/if}
			</div>
			{#if formError}
				<p role="alert" class="flex items-start gap-2 text-sm font-medium text-destructive-strong">
					<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{formError}
				</p>
			{/if}
			<button type="submit" class="btn btn-default btn-lg w-full" disabled={sending}>
				{#if !sending}<Icon name="mail" />{/if}{sending ? '보내는 중…' : '인증 코드 받기'}
			</button>
		</form>
	{:else}
		{#key codeKey}
			<CodeStep
				token={data.token}
				email={sentTo}
				{maskedEmail}
				{waitSeconds}
				{actions}
				{onVerified}
				onBack={backToEmail}
				onClosed={(message) => (closedLater = message)}
				onNotOnRoster={(message) => {
					emailError = message;
					go('email', 'email');
				}}
			/>
		{/key}
	{/if}
</main>
