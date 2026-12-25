<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { connectAdmin, type AdminEvent } from '#lib/adminLive.js';
	import {
		ApiError,
		addAssistant,
		fetchAssistantInvite,
		fetchAssistantPendingCodes,
		fetchAssistants,
		regenerateAssistantInvite,
		removeAssistant,
		signOutAssistant,
		type Assistant,
		type AssistantInvite,
		type PendingAssistantCode
	} from '#lib/api.js';
	import { copyText, selectText } from '#lib/copyText.js';
	import { clockTime } from '#lib/time.js';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import Icon from './Icon.svelte';

	// 강좌 설정 탭의 조교 관리(007 AC18, AC19, AC21, AC22, T024). 교수 전용.
	// - 이름(1~50자)과 이메일로 등록한다. 활성 조교는 강좌당 5명까지이고, 중복·5명 초과·형식 오류는 서버 문구를 그대로 보인다.
	// - 목록에는 로그인 중 여부가 보이고, 로그인 끊기(바로)와 해제(확인 창)를 할 수 있다.
	// - 조교 입장 링크는 학생 초대 링크와 따로다. 다시 만들면 이전 링크는 쓸 수 없다.
	// - 조교가 '교수님께 알리기'를 누르면 대기 중인 인증 코드가 보인다. 코드 목록을 부를 때마다 서버가 열람을 기록하므로(C12)
	//   처음과 알림(/ws/admin의 assistant_pending.*)이 왔을 때만 부르고, 만료는 시계로만 바꾼다.
	// - 보관된 강좌는 목록과 코드만 읽는다(서버도 쓰기를 409로 거절한다).
	let { classroomId, archived = false }: { classroomId: number; archived?: boolean } = $props();
	const uid = $props.id();

	const MAX = 5;
	const NAME_MAX = 50;
	const EMAIL = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/;
	const LOAD_FAILED = '조교 목록을 불러오지 못했습니다. 네트워크 연결을 확인하고 다시 불러와 주세요.';
	const ADD_FAILED = '등록하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	const OFFLINE = '처리하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	const CODES_FAILED = '대기 중인 인증 코드를 불러오지 못했습니다.';

	let assistants = $state<Assistant[] | null>(null);
	let loadError = $state(false);
	let name = $state('');
	let email = $state('');
	let nameError = $state('');
	let emailError = $state('');
	let formError = $state('');
	let notice = $state('');
	let busy = $state(false);
	let nameInput = $state<HTMLInputElement | null>(null);
	let emailInput = $state<HTMLInputElement | null>(null);

	let invite = $state<AssistantInvite | null>(null);
	let inviteError = $state('');
	let linkInput = $state<HTMLInputElement | null>(null);

	let codes = $state<PendingAssistantCode[] | null>(null);
	let codesError = $state('');
	let now = $state(new Date());

	let removing = $state<Assistant | null>(null);
	let removeButtons = new Map<number, HTMLButtonElement>();

	const failure = (e: unknown, fallback: string) => (e instanceof ApiError && e.status < 500 ? e.message : fallback);
	// 같은 안내가 다시 나도 알림 자리가 바뀌어야 다시 읽힌다. 한 번 비우고 채운다
	async function say(message: string) {
		notice = '';
		formError = '';
		await tick();
		notice = message;
	}

	async function load() {
		loadError = false;
		try {
			assistants = await fetchAssistants(classroomId);
		} catch {
			loadError = true;
		}
	}
	async function loadInvite() {
		try {
			invite = await fetchAssistantInvite(classroomId);
		} catch {
			inviteError = '입장 링크를 불러오지 못했습니다.';
		}
	}
	async function loadCodes() {
		try {
			codes = await fetchAssistantPendingCodes(classroomId);
			codesError = '';
		} catch {
			codesError = CODES_FAILED;
		}
	}

	onMount(() => {
		void load();
		if (!archived) void loadInvite();
		const clock = setInterval(() => (now = new Date()), 15_000);
		// 연결이 붙을 때마다(처음·다시 연결) 코드를 새로 받는다. 놓친 알림이 없도록 ready 뒤에 받는다
		const stop = connectAdmin(classroomId, {
			onReady: () => void loadCodes(),
			onEvent: (event: AdminEvent) => {
				if (event.type.startsWith('assistant_pending.')) void loadCodes();
			},
			// 실시간 연결이 안 돼도(WebSocket이 막힘) 코드는 한 번 보여 준다. 메일이 안 올 때의 대체 경로라 비워 둘 수 없다(C12)
			onStatus: (status) => {
				if (status === 'never-connected') void loadCodes();
			}
		});
		return () => {
			clearInterval(clock);
			stop();
		};
	});

	function onInput() {
		nameError = emailError = formError = '';
		notice = '';
	}

	async function add(event: SubmitEvent) {
		event.preventDefault();
		if (busy || archived) return;
		nameError = emailError = formError = '';
		const trimmedName = name.trim();
		const trimmedEmail = email.trim();
		if (!trimmedName) nameError = '조교 이름을 입력해 주세요.';
		else if ([...trimmedName].length > NAME_MAX) nameError = `조교 이름은 ${NAME_MAX}자 이하로 입력해 주세요.`;
		if (!trimmedEmail) emailError = '이메일을 입력해 주세요.';
		else if (!EMAIL.test(trimmedEmail)) emailError = '이메일 형식을 확인해 주세요.';
		if (nameError || emailError) {
			(nameError ? nameInput : emailInput)?.focus();
			return;
		}
		busy = true;
		try {
			const added = await addAssistant(classroomId, { name: trimmedName, email: trimmedEmail });
			assistants = [...(assistants ?? []), added];
			name = email = '';
			await say(`조교를 등록했습니다: ${added.name}`);
			nameInput?.focus();
		} catch (e) {
			// 입력은 그대로 둔다(C12). 칸에 대한 오류는 그 칸 옆에, 5명 초과 같은 전체 오류는 폼 아래에 보인다
			if (e instanceof ApiError && e.field === 'name') nameError = e.message;
			else if (e instanceof ApiError && e.field === 'email') emailError = e.message;
			else formError = failure(e, ADD_FAILED);
			await tick();
			(nameError ? nameInput : emailInput)?.focus();
		} finally {
			busy = false;
		}
	}

	async function signOut(a: Assistant) {
		if (busy || archived) return;
		busy = true;
		try {
			await signOutAssistant(classroomId, a.id);
			assistants = (assistants ?? []).map((x) => (x.id === a.id ? { ...x, signed_in: false } : x));
			await say(`${a.name} 조교의 로그인을 끊었습니다. 다시 입장하려면 이메일 인증이 필요합니다.`);
		} catch (e) {
			if (e instanceof ApiError && e.status === 409) {
				assistants = (assistants ?? []).map((x) => (x.id === a.id ? { ...x, signed_in: false } : x)); // 이미 로그아웃 상태였다
				await say(e.message);
			} else {
				await say('');
				formError = failure(e, OFFLINE);
			}
		} finally {
			busy = false;
		}
	}

	// 해제 확인 창: 실패는 창 안에 보이고 창은 그대로 둔다. 이미 해제됐으면(404) 목록에서 지우고 닫는다
	async function confirmRemove() {
		const target = removing;
		if (!target) return null;
		try {
			await removeAssistant(classroomId, target.id);
			assistants = (assistants ?? []).filter((x) => x.id !== target.id);
			await loadCodes(); // 그 조교의 대기 코드는 사라진다
			await say(`조교를 해제했습니다: ${target.name}`);
			return null;
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) {
				assistants = (assistants ?? []).filter((x) => x.id !== target.id);
				return null;
			}
			return { title: failure(e, '해제하지 못했습니다.'), hint: e instanceof ApiError ? undefined : '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
	}
	async function closeRemove() {
		const target = removing;
		removing = null;
		await tick();
		(target && removeButtons.get(target.id) ? removeButtons.get(target.id) : nameInput)?.focus();
	}
	function track(node: HTMLButtonElement, id: number) {
		removeButtons.set(id, node);
		return { destroy: () => removeButtons.delete(id) };
	}

	async function copyLink() {
		if (!invite?.url) return;
		inviteError = '';
		if (await copyText(invite.url)) await say('조교 입장 링크를 복사했습니다.');
		else {
			selectText(linkInput);
			inviteError = '복사하지 못했습니다. 링크를 선택해 직접 복사해 주세요.';
		}
	}
	async function makeLink() {
		if (busy || archived) return;
		busy = true;
		inviteError = '';
		try {
			invite = await regenerateAssistantInvite(classroomId);
			await say('새 조교 입장 링크를 만들었습니다. 이전 링크는 더 이상 사용할 수 없습니다.');
		} catch (e) {
			inviteError = failure(e, '링크를 만들지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.');
		} finally {
			busy = false;
		}
	}

	const expired = (c: PendingAssistantCode) => c.status === 'expired' || (c.status === 'waiting' && now >= new Date(c.expires_at));
	const full = $derived((assistants?.length ?? 0) >= MAX);
</script>

<section class="card min-w-0 gap-3 py-5 lg:col-span-2" aria-labelledby="{uid}-title">
	<div class="card-header">
		<h2 id="{uid}-title" class="card-title">조교</h2>
		<p class="text-sm text-muted-foreground">
			조교는 GitHub 계정 없이 이메일 인증 코드로 입장해 수업 중 채팅·출석·자료·퀴즈 운영을 돕습니다. 작성자 확인, 강좌 관리, 슬라이드는 조교에게 보이지 않습니다.
		</p>
	</div>
	<div class="card-content flex min-w-0 flex-col gap-4">
		{#if archived}
			<p class="flex items-center gap-1.5 text-sm text-muted-foreground"><Icon name="lock" class="size-4 shrink-0" />보관된 강좌라 목록만 볼 수 있습니다. 조교 로그인은 보관할 때 모두 끝났습니다.</p>
		{:else}
			<form onsubmit={add} class="flex min-w-0 flex-col gap-3" novalidate aria-label="조교 등록">
				<div class="grid min-w-0 gap-3 sm:grid-cols-2">
					<div class="flex min-w-0 flex-col gap-1.5">
						<label for="{uid}-name" class="label">조교 이름</label>
						<input
							id="{uid}-name"
							type="text"
							bind:this={nameInput}
							bind:value={name}
							oninput={onInput}
							autocomplete="off"
							placeholder="예: 김조교"
							aria-invalid={nameError ? 'true' : undefined}
							aria-describedby={nameError ? `${uid}-name-error` : undefined}
							class="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive-strong"
						/>
						{#if nameError}<p id="{uid}-name-error" class="flex items-start gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{nameError}</p>{/if}
					</div>
					<div class="flex min-w-0 flex-col gap-1.5">
						<label for="{uid}-email" class="label">이메일</label>
						<input
							id="{uid}-email"
							type="email"
							inputmode="email"
							bind:this={emailInput}
							bind:value={email}
							oninput={onInput}
							autocomplete="off"
							placeholder="인증 코드를 받을 이메일"
							aria-invalid={emailError ? 'true' : undefined}
							aria-describedby={emailError ? `${uid}-email-error` : undefined}
							class="h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive-strong"
						/>
						{#if emailError}<p id="{uid}-email-error" class="flex items-start gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{emailError}</p>{/if}
					</div>
				</div>
				{#if formError}
					<p role="alert" class="flex items-start gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{formError}</p>
				{/if}
				<div class="flex min-w-0 flex-wrap items-center gap-3">
					<button type="submit" class="btn btn-default aria-disabled:cursor-not-allowed aria-disabled:opacity-60" aria-disabled={busy || undefined}>
						<Icon name="plus" />조교 등록
					</button>
					<p class="text-sm text-muted-foreground">이름은 50자까지, 이메일은 앞뒤 공백을 빼고 소문자로 저장합니다. 최대 {MAX}명입니다.</p>
				</div>
			</form>
		{/if}
		<div role="status" class="text-sm text-success-text empty:hidden">{notice}</div>

		{#if loadError}
			<div class="flex min-w-0 flex-wrap items-center gap-3">
				<p role="alert" class="flex items-center gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="size-4 shrink-0" />{LOAD_FAILED}</p>
				<button type="button" class="btn btn-outline" onclick={load}><Icon name="refresh" />다시 불러오기</button>
			</div>
		{:else if assistants === null}
			<p class="text-sm text-muted-foreground">불러오는 중…</p>
		{:else}
			<p class="text-sm font-medium tabular-nums" data-count>{assistants.length}/{MAX}{full ? ' (가득 찼습니다)' : ''}</p>
			{#if assistants.length === 0}
				<p class="text-sm text-muted-foreground">등록된 조교가 없습니다.</p>
			{/if}
			<ul aria-label="등록된 조교" class="flex min-w-0 flex-col gap-2">
				{#each assistants as a (a.id)}
					<li class="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-2">
						<div class="flex min-w-0 flex-col gap-0.5">
							<span class="font-medium break-words">{a.name}</span>
							<span class="text-sm break-all text-muted-foreground">{a.email}</span>
							<!-- 색만이 아니라 아이콘과 글로(AC31) -->
							{#if a.signed_in}
								<span data-signed-in class="flex items-center gap-1 text-sm font-medium text-success-text"><Icon name="check" class="size-4" />로그인 중</span>
							{:else}
								<span data-signed-out class="flex items-center gap-1 text-sm text-muted-foreground"><Icon name="clock" class="size-4" />로그인 안 함</span>
							{/if}
						</div>
						{#if !archived}
							<div class="flex min-w-0 flex-wrap gap-2">
								{#if a.signed_in}
									<button
										type="button"
										class="btn btn-outline aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
										aria-label={`로그인 끊기: ${a.name}`}
										aria-disabled={busy || undefined}
										onclick={() => signOut(a)}><Icon name="log-out" class="size-4" />로그인 끊기</button
									>
								{/if}
								<button
									type="button"
									use:track={a.id}
									class="btn btn-ghost text-destructive-strong"
									aria-label={`해제: ${a.name}`}
									onclick={() => (removing = a)}><Icon name="xmark" class="size-4" />해제</button
								>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}

		{#if !archived}
			<div class="flex min-w-0 flex-col gap-2 border-t border-border pt-4">
				<h3 class="text-base font-semibold">조교 입장 링크</h3>
				<p class="text-sm text-muted-foreground">
					등록한 조교에게 이 링크를 보내 주세요. 학생 초대 링크와 다른 링크이고, 링크를 다시 만들면 이전 링크는 바로 쓸 수 없게 됩니다.
				</p>
				{#if invite?.url}
					<div class="flex min-w-0 flex-col gap-2">
						<label for="{uid}-link" class="label">조교 입장 링크 주소</label>
						<input
							id="{uid}-link"
							type="text"
							readonly
							class="input w-full min-w-0"
							value={invite.url}
							bind:this={linkInput}
							onfocus={(e) => e.currentTarget.select()}
						/>
						<div class="flex min-w-0 flex-wrap gap-2">
							<button type="button" class="btn btn-default" onclick={copyLink}><Icon name="copy" />복사</button>
							<button type="button" class="btn btn-outline aria-disabled:cursor-not-allowed aria-disabled:opacity-60" aria-disabled={busy || undefined} onclick={makeLink}>
								<Icon name="refresh" />링크 다시 만들기
							</button>
						</div>
					</div>
				{:else if invite}
					<div>
						<button type="button" class="btn btn-default aria-disabled:cursor-not-allowed aria-disabled:opacity-60" aria-disabled={busy || undefined} onclick={makeLink}>
							<Icon name="link" />링크 만들기
						</button>
					</div>
				{/if}
				{#if inviteError}
					<p role="alert" class="flex items-start gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{inviteError}</p>
				{/if}
			</div>
		{/if}

		<div class="flex min-w-0 flex-col gap-2 border-t border-border pt-4">
			<h3 class="text-base font-semibold">대기 중인 인증 코드</h3>
			<p class="text-sm text-muted-foreground">
				인증 메일을 받지 못한 조교가 '교수님께 알리기'를 누르면 코드가 여기에 보입니다. 조교에게 알려 주세요. 코드를 볼 때마다 기록됩니다.
			</p>
			{#if codesError}
				<p role="alert" class="flex items-start gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{codesError}</p>
			{:else if codes === null}
				<p class="text-sm text-muted-foreground">불러오는 중…</p>
			{:else if codes.length === 0}
				<p class="text-sm text-muted-foreground">대기 중인 인증 코드가 없습니다.</p>
			{:else}
				<ul aria-label="대기 중인 인증 코드" class="flex min-w-0 flex-col gap-2">
					{#each codes as c (c.id)}
						<li class="flex min-w-0 flex-col gap-0.5 rounded-md border border-border px-3 py-2">
							<span class="flex min-w-0 flex-wrap items-baseline gap-x-2">
								<span class="font-medium break-words">{c.name}</span>
								<span class="text-sm text-muted-foreground"><time datetime={c.notified_at}>{clockTime(c.notified_at)}</time> 요청</span>
							</span>
							{#if c.status === 'used'}
								<span class="text-sm font-medium text-success-text">사용됨 ({clockTime(c.used_at)})</span>
							{:else if expired(c) || c.status !== 'waiting'}
								<span class="text-sm text-muted-foreground">만료됨</span>
							{:else}
								<span class="flex flex-wrap items-baseline gap-x-3">
									<span data-code class="font-mono text-2xl font-semibold tracking-[0.2em]">{c.code}</span>
									<span class="text-sm text-muted-foreground">{clockTime(c.expires_at)}까지</span>
								</span>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</div>
</section>

{#if removing}
	<ConfirmDialog
		title="조교를 해제할까요?"
		description={`${removing.name} 조교의 권한과 모든 기기의 로그인이 바로 끝나고, 이 강좌에 다시 입장할 수 없습니다. 같은 이메일은 다시 등록할 수 있습니다.`}
		confirmLabel="해제"
		busyLabel="해제하는 중…"
		onConfirm={confirmRemove}
		onDone={closeRemove}
		onCancel={closeRemove}
	/>
{/if}
