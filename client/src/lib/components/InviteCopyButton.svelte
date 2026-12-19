<script lang="ts">
	import { onMount, onDestroy, tick } from 'svelte';
	import { fetchInvite } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import { copyText, selectText } from '#lib/copyText.js';

	// 수업 화면 상단 줄의 초대 링크 복사 버튼(002 AC12, AC58). 링크는 미리 받아 두고, 누르면 기다리지 않고 바로 복사한다.
	// 안내는 헤더에 붙은 떠 있는 상자에 그려서 상단 줄을 밀지 않는다(헤더가 relative여야 한다)
	let { classroomId }: { classroomId: number } = $props();

	const SHOW_MS = 4000;
	const PANEL =
		'absolute right-6 top-full z-50 mt-1 w-[min(20rem,calc(100%-3rem))] rounded-md border border-border bg-card p-3 shadow-md';

	let link = $state<string | null>(null);
	let notice = $state<'' | 'ok' | 'changed'>('');
	let failed = $state(false); // 복사 실패: 링크를 직접 복사하게 칸을 보인다
	let missing = $state(false); // 링크를 아직 받지 못한 채 눌렀다
	let button = $state<HTMLButtonElement | null>(null);
	let input = $state<HTMLInputElement | null>(null);

	let timer: ReturnType<typeof setTimeout> | undefined;
	// 응답 순서와 복사 순서를 가리는 번호(화면 상태가 아니다)
	let loadSeq = 0;
	let copySeq = 0;
	let destroyed = false;
	// 방금 복사한 링크. 다시 받은 링크가 이것과 다르면 "바뀌었습니다"로 알린다
	let copied: string | null = null;
	let copying = false;
	// 복사 결과가 나오기 전에 다시 받은 링크가 달랐다(결과가 나오면 알린다)
	let changedEarly = false;

	function clearNotice() {
		clearTimeout(timer);
		timer = undefined;
		notice = '';
	}

	async function showNotice(kind: 'ok' | 'changed') {
		clearNotice();
		const mine = copySeq;
		// 글을 지웠다 다시 넣어 화면 읽기 도구가 한 번 더 읽게 한다
		await tick();
		if (destroyed || mine !== copySeq) return;
		notice = kind;
		timer = setTimeout(clearNotice, SHOW_MS);
	}

	async function load() {
		const mine = ++loadSeq;
		try {
			const invite = await fetchInvite(classroomId, fetch);
			// 늦게 온 옛 응답과 없어진 뒤의 응답은 버린다
			if (destroyed || mine !== loadSeq) return;
			link = invite.url;
			missing = false;
			const differs = copied !== null && invite.url !== copied;
			copied = null;
			if (differs) {
				// 복사 결과가 아직 없으면 결과가 나온 뒤에 알린다. 실패했으면 쥔 링크가 없으니 알리지 않는다
				if (copying) changedEarly = true;
				else if (!failed) void showNotice('changed');
			}
			if (failed && input && document.activeElement === input) {
				await tick();
				if (!destroyed) selectText(input);
			}
		} catch {
			// 실패하면 이미 쥐고 있는 링크를 그대로 둔다
			if (!destroyed && mine === loadSeq) copied = null;
		}
	}

	async function onCopy() {
		const url = link;
		if (url === null) {
			// 받지 못한 링크를 복사한 척하지 않는다
			clearNotice();
			failed = false;
			missing = true;
			void load();
			return;
		}
		const mine = ++copySeq;
		const done = copyText(url); // 누른 동작 안에서 바로 복사한다
		copied = url;
		copying = true;
		changedEarly = false;
		void load();
		const ok = await done;
		if (destroyed || mine !== copySeq) return;
		copying = false;
		if (ok) {
			failed = false;
			missing = false;
			void showNotice(changedEarly ? 'changed' : 'ok');
		} else {
			copied = null;
			clearNotice();
			failed = true;
			await tick();
			input?.focus();
			selectText(input);
		}
	}

	function closeFailure() {
		failed = false;
		missing = false;
		button?.focus();
	}

	// 안내 상자 안의 키는 슬라이드를 넘기지 않게 위로 올리지 않는다
	function onPanelKey(event: KeyboardEvent) {
		event.stopPropagation();
		if (event.key === 'Escape') {
			event.preventDefault();
			closeFailure();
		}
	}

	function onVisible() {
		if (document.visibilityState === 'visible') void load();
	}
	function onFocus() {
		void load();
	}

	onMount(() => {
		void load();
		document.addEventListener('visibilitychange', onVisible);
		window.addEventListener('focus', onFocus);
		return () => {
			document.removeEventListener('visibilitychange', onVisible);
			window.removeEventListener('focus', onFocus);
		};
	});
	onDestroy(() => {
		destroyed = true;
		clearTimeout(timer);
	});
</script>

<div class="contents">
	<button type="button" class="btn btn-outline" bind:this={button} onclick={onCopy}>
		<Icon name="copy" />초대 링크 복사
	</button>
	<!-- 알림 영역은 처음부터 있어야 화면 읽기 도구가 글이 바뀔 때 읽는다. 비어 있을 때는 자리를 차지하지 않는다 -->
	<p
		role="status"
		class={notice
			? `${PANEL} pointer-events-none flex items-start gap-2 text-sm font-medium ${notice === 'ok' ? 'text-success-text' : 'text-foreground'}`
			: 'sr-only'}
	>
		{#if notice === 'ok'}<Icon name="check" class="mt-0.5 size-4 shrink-0" />초대 링크를 복사했습니다.{:else if notice === 'changed'}<Icon
				name="info-circle"
				class="mt-0.5 size-4 shrink-0"
			/>초대 링크가 바뀌었습니다. 다시 눌러 새 링크를 복사해 주세요.{/if}
	</p>
	{#if failed}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class={`${PANEL} flex flex-col gap-2`} onkeydown={onPanelKey}>
			<p role="alert" class="flex items-start gap-2 text-sm text-destructive-strong">
				<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />복사하지 못했습니다. 링크를 직접 선택해 복사해 주세요.
			</p>
			<input
				type="text"
				class="input min-w-0"
				readonly
				aria-label="초대 링크 주소"
				value={link ?? ''}
				bind:this={input}
				onfocus={(e) => e.currentTarget.select()}
			/>
			<button type="button" class="btn btn-outline self-end" onclick={closeFailure}>닫기</button>
		</div>
	{:else if missing}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class={`${PANEL} flex flex-col gap-2`} onkeydown={onPanelKey}>
			<p role="alert" class="flex items-start gap-2 text-sm text-destructive-strong">
				<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />초대 링크를 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.
			</p>
			<button type="button" class="btn btn-outline self-end" onclick={closeFailure}>닫기</button>
		</div>
	{/if}
</div>
