<script lang="ts">
	import { onMount } from 'svelte';
	import { assistantLinkFor } from '#lib/assistantReentry.js';
	import Icon from './Icon.svelte';

	// 조교 연결이 끝났을 때의 안내(007 오류와 예외 동작, T026). 서버가 `goodbye`로 준 문구를 그대로 보인다:
	// "로그인이 끊겼습니다. 다시 입장해 주세요." / "이 강좌의 조교 권한이 해제되었습니다." (강좌 보관은 로그인 끊김으로 온다)
	// 붙기 전에 거절돼 문구를 못 받은 경우(goodbye 없음)에는 이유를 하나로 알릴 수 없어 두 가능성을 함께 말한다.
	// 로그아웃 단추는 없다(C16, 사용자 결정 2026-12-21). 다시 입장하는 길은 이 기기에서 입장에 쓴 링크뿐이다.
	let { classroomId, goodbye }: { classroomId: number; goodbye: { reason: string; message: string } | null } = $props();

	const removed = $derived(goodbye?.reason === 'assistant_removed');
	const message = $derived(
		goodbye?.message ?? '이 강좌에 더 이상 들어올 수 없습니다. 로그인이 끊겼거나 조교 권한이 해제되었을 수 있습니다.'
	);
	const link = $derived(removed ? null : assistantLinkFor(classroomId));
	let heading = $state<HTMLElement | null>(null);

	// 화면이 바뀐 것을 읽어 주는 도구에도 알리려고 제목으로 초점을 옮긴다
	onMount(() => heading?.focus());
</script>

<svelte:head><title>연결이 끝났습니다 · 조교 · 강의 상호작용 도구</title></svelte:head>

<main class="mx-auto flex min-h-dvh w-full max-w-md min-w-0 flex-col gap-4 px-6 pt-10 pb-8">
	<h1 bind:this={heading} tabindex="-1" class="text-2xl leading-tight font-bold outline-none">연결이 끝났습니다</h1>
	<div role="alert" class="alert alert-destructive">
		<Icon name="warning-circle" />
		<div class="alert-title leading-6 font-medium break-words">{message}</div>
	</div>
	{#if removed}
		<p class="text-sm text-muted-foreground">이 강좌에는 다시 입장할 수 없습니다. 필요하면 교수님께 문의해 주세요.</p>
	{:else if link}
		<a href={link} class="btn btn-default btn-lg w-full"><Icon name="refresh" />다시 입장하기</a>
	{:else}
		<p class="text-sm text-muted-foreground">교수님께 받은 조교 입장 링크를 다시 열어 주세요.</p>
	{/if}
</main>
