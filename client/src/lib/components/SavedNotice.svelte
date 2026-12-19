<script lang="ts">
	import { tick, onDestroy } from 'svelte';
	import Icon from '#lib/components/Icon.svelte';

	// 저장이 끝났다는 짧은 알림(002 AC52). 올리기·퀴즈 저장 구역이 함께 쓴다.
	// 알림 영역은 처음부터 있어야 읽는 도구가 글이 바뀔 때 읽는다. 비어 있을 때는 자리를 차지하지 않는다
	const SHOW_MS = 4000;
	let visible = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	// clear·없어짐이 끝나지 않은 show를 무르게 하는 번호(화면 상태가 아니라 반응형이 아니다)
	let seq = 0;

	export function clear() {
		seq++;
		clearTimeout(timer);
		timer = undefined;
		visible = false;
	}

	/** 보이는 동안 다시 부르면 글을 지웠다 다시 넣어 한 번 더 읽히고, 4초를 다시 센다. */
	export async function show() {
		clear();
		const mine = seq;
		await tick();
		if (mine !== seq) return;
		visible = true;
		timer = setTimeout(clear, SHOW_MS);
	}

	onDestroy(() => {
		seq++;
		clearTimeout(timer);
	});
</script>

<p role="status" class={visible ? 'flex items-center gap-2 text-sm font-medium text-success-text' : 'sr-only'}>
	{#if visible}<Icon name="check" />저장되었습니다.{/if}
</p>
