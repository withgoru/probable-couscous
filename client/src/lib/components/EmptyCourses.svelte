<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';

	// 진행 중인 강좌가 하나도 없을 때 목록 자리에 보이는 안내(009 AC8). 내 강좌와 마이페이지가 함께 쓴다
	let { onCreate }: { onCreate: (opener: HTMLElement) => void } = $props();
</script>

<div class="flex flex-col items-start gap-4 py-2">
	<p class="text-sm text-muted-foreground">아직 강좌가 없습니다.</p>
	<button type="button" class="btn btn-default btn-lg" onclick={(e) => onCreate(e.currentTarget)}>
		<Icon name="plus" />첫 강좌 만들기
	</button>
</div>
