<script lang="ts">
	import { ApiError, removeDeck, setDeckVisibility, uploadDeck, type ClassSession } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import SavedNotice from '#lib/components/SavedNotice.svelte';
	import { PRIVATE_TEXT, PUBLIC_TEXT } from '#lib/deckText.js';
	import { dateTime } from '#lib/time.js';

	// 선택한 회차의 '이 회차의 자료'(002 AC5~AC7, AC47): 슬라이드 묶음(zip) 올리기·바꾸기·지우기, 학생에게 공개.
	// 거절 문구는 서버가 정한 것을 그대로 보인다(크기 상한도 서버 설정을 따른다)
	let {
		classroomId,
		session,
		onChanged
	}: {
		classroomId: number;
		session: ClassSession;
		onChanged: () => void | Promise<void>;
	} = $props();

	const LIVE_LOCKED = '수업 중에는 슬라이드를 바꿀 수 없습니다.';
	const deck = $derived(session.deck);
	const locked = $derived(session.status === 'live');

	let uploading = $state(false);
	let problem = $state<string | null>(null);
	let saved = $state<{ show(): void; clear(): void } | null>(null);
	let confirming = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);

	// 학생에게 공개(AC47). 누르는 즉시 바뀐 상태를 보이고, 실패하면 되돌린다. 회차 상태와 관계없이 바꾼다
	let pendingPublic = $state<{ deckId: number; value: boolean } | null>(null);
	let publicProblem = $state<{ title: string; hint?: string } | null>(null);
	const isPublic = $derived(
		deck ? (pendingPublic && pendingPublic.deckId === deck.id ? pendingPublic.value : deck.public) : false
	);

	async function togglePublic() {
		// 저장하는 동안 다시 눌러도 한 번만 보낸다. 묶음을 올리는 동안에는 새 묶음을 공개하지 않게 받지 않는다
		if (!deck || pendingPublic || uploading) return;
		const target = { deckId: deck.id, value: !deck.public };
		pendingPublic = target;
		publicProblem = null;
		saved?.clear();
		let reload = false; // 구역을 다시 불러와야 하는가
		let ok = false; // 서버에 저장됐는가(404는 아니다)
		try {
			await setDeckVisibility(classroomId, session.id, target.value);
			reload = ok = true;
		} catch (e) {
			publicProblem =
				e instanceof ApiError
					? { title: e.message }
					: { title: '공개 여부를 바꾸지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 눌러 주세요.' };
			if (e instanceof ApiError && e.status === 404) reload = true; // 묶음이 이미 지워졌다: 구역을 다시 불러온다
		}
		// 다시 불러오기가 실패해도 저장은 끝났다. 바꾸지 못했다고 하지 않는다
		if (reload) await Promise.resolve(onChanged()).catch(() => {});
		pendingPublic = null; // 성공하면 다시 받은 묶음이, 실패하면 원래 값이 보인다
		if (ok) saved?.show();
	}

	async function upload(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return; // 올리는 동안에는 입력 칸이 흐려져 다시 고를 수 없다
		uploading = true;
		problem = null;
		saved?.clear();
		let ok = false;
		try {
			await uploadDeck(classroomId, session.id, file);
			ok = true;
			// 다시 불러오기가 실패해도 올리기는 끝났다
			await Promise.resolve(onChanged()).catch(() => {});
		} catch (e) {
			problem =
				e instanceof ApiError ? e.message : '슬라이드를 올리지 못했습니다. 네트워크 연결을 확인하고 다시 올려 주세요.';
		} finally {
			uploading = false;
			input.value = ''; // 같은 파일을 다시 골라도 다시 올린다
		}
		if (ok) saved?.show();
	}

	async function remove() {
		saved?.clear();
		try {
			await removeDeck(classroomId, session.id);
		} catch (e) {
			return e instanceof ApiError
				? { title: e.message }
				: { title: '슬라이드를 지우지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
		// 다시 불러오기가 실패해도 지우기는 끝났다. 알림은 확인 창이 닫힌 뒤(onDone)에 보인다
		await Promise.resolve(onChanged()).catch(() => {});
		return null;
	}
</script>

<section class="card" aria-labelledby="deck-heading">
	<div class="card-header flex flex-row items-center justify-between gap-2">
		<h2 id="deck-heading" tabindex="-1" class="card-title text-xl">이 회차의 자료</h2>
		{#if deck}
			<span class="badge badge-success"><Icon name="check" />업로드됨</span>
		{:else}
			<span class="badge badge-secondary">비어 있음</span>
		{/if}
	</div>
	<div class="card-content flex flex-col gap-4">
		{#if deck}
			<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
				<dt class="text-muted-foreground">파일</dt>
				<dd class="font-medium break-all">{deck.original_name}</dd>
				<dt class="text-muted-foreground">올린 시각</dt>
				<dd>{dateTime(deck.uploaded_at)}</dd>
				<dt class="text-muted-foreground">분량</dt>
				<dd>슬라이드 {deck.slide_count}장</dd>
			</dl>
			{#if !deck.available}
				<ErrorNotice title="슬라이드를 열 수 없습니다. 묶음을 다시 올려 주세요." />
			{/if}
			<div id="deck-public" tabindex="-1" class="flex flex-col gap-1">
				<!-- 글자를 눌러도 바뀌고, 누를 수 있는 높이가 44px 이상이다(AC45) -->
				<label class="flex min-h-11 cursor-pointer items-center gap-3 self-start">
					<button
						type="button"
						role="switch"
						class="switch"
						aria-checked={isPublic}
						aria-labelledby="deck-public-label"
						aria-describedby="deck-public-state"
						disabled={uploading}
						onclick={togglePublic}><span class="switch-thumb"></span></button
					>
					<span id="deck-public-label" class="text-sm font-medium">학생에게 공개</span>
				</label>
				<p id="deck-public-state" class="text-sm text-muted-foreground">
					{isPublic ? PUBLIC_TEXT : PRIVATE_TEXT}
				</p>
				{#if publicProblem}<ErrorNotice title={publicProblem.title} hint={publicProblem.hint} />{/if}
			</div>
		{:else}
			<p class="text-sm text-muted-foreground">
				<strong>classroom(수업용 묶음)</strong> zip을 올려 주세요. 일반 Slidev <code>dist</code>와는 다릅니다. 슬라이드 없이도 수업을 시작할 수 있습니다.
			</p>
		{/if}

		<div class="flex flex-col gap-2">
			<label for="deck-file" class="label">슬라이드 묶음(zip) {deck ? '바꾸기' : '올리기'}</label>
			<input
				id="deck-file"
				type="file"
				class="input"
				accept=".zip,application/zip"
				bind:this={fileInput}
				disabled={locked || uploading}
				aria-describedby={locked ? 'deck-locked' : undefined}
				onchange={upload}
			/>
			{#if locked}<p id="deck-locked" class="text-sm text-muted-foreground">{LIVE_LOCKED}</p>{/if}
			{#if uploading}<p class="text-sm" role="status">올리는 중…</p>{/if}
		</div>
		{#if problem}<ErrorNotice title={problem} />{/if}
		<details class="rounded-md border border-border px-3 py-2 text-sm">
			<summary class="flex min-h-11 cursor-pointer items-center font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
				수업용 묶음(classroom) 빌드·GitHub Actions 연동 안내
			</summary>
			<div class="flex min-w-0 flex-col gap-2 pb-2 text-xs text-muted-foreground">
				<p>
					<strong>classroom(수업용 묶음)</strong>은 이 도구에서 슬라이드 동기화·발표자 노트 분리를 위해
					<code>classroom-deck.json</code>과 고정 기준 경로(<code>/__deck__/</code>)를 포함한 전용 zip입니다.
				</p>
				<p class="break-words">
					로컬 빌드(저장소 스크립트 사용): <code class="break-words">cd slides-template &amp;&amp; npm ci &amp;&amp; npm run build:classroom -- ../slides.md --out deck.zip</code>
				</p>
				<p>
					필수 머리말: <code>routerMode: hash</code>, <code>fonts.provider: none</code>, <code>favicon: false</code>
				</p>
				<p class="break-words">
					GitHub Actions 연동: 기본 브랜치에서 <code>upload-artifact</code>의 <code>name=classroom-decks</code>로 루트에
					<code>deck-&lt;NN-slug&gt;.zip</code>을 올리고, GitHub 앱의 <code>Actions: read</code> 권한을 승인한 뒤
					설정 탭에서 동기화하세요. 산출물이 100MB를 넘으면 회차별로 나누거나 여기서 직접 zip으로 올리세요.
				</p>
				<div>
					<a href="/courses/{classroomId}/settings" class="btn btn-outline min-h-11">설정 탭에서 저장소 연동하기</a>
				</div>
				<p>저장소 연동 여부와 관계없이 위의 직접 zip 업로드는 언제든 사용할 수 있습니다.</p>
			</div>
		</details>
		{#if deck}
			<button
				type="button"
				class="btn btn-outline text-destructive-strong self-start"
				aria-label="슬라이드 지우기"
				disabled={locked || uploading}
				aria-describedby={locked ? 'deck-locked' : undefined}
				onclick={() => (confirming = true)}
			>
				지우기
			</button>
		{/if}
		<!-- 맨 뒤에 둔다: 나타나고 사라져도 위의 버튼이 움직이지 않는다 -->
		<SavedNotice bind:this={saved} />
	</div>
</section>

{#if confirming && deck}
	<ConfirmDialog
		title="슬라이드 묶음을 지울까요?"
		description={`${deck.original_name} 파일을 지웁니다. 지운 뒤에도 다시 올릴 수 있습니다.`}
		confirmLabel="지우기"
		busyLabel="지우는 중…"
		onConfirm={remove}
		onDone={() => {
			confirming = false;
			saved?.show(); // 열린 창은 뒤 화면을 읽는 도구에서 가린다. 닫힌 뒤에 알린다
		}}
		onCancel={() => (confirming = false)}
	/>
{/if}
