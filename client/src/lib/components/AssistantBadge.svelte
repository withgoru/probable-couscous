<script lang="ts">
	import Icon from './Icon.svelte';

	// 조교가 쓴 글의 작성자 표시(007 AC27, AC31). 색(성공색 계열)만이 아니라 이름 "조교"와 방패 아이콘으로 학생·교수와 구분한다.
	// 조교가 몇 명이든 학생 화면에는 모두 "조교"다. 크기는 부르는 쪽이 class로 정한다(프로젝터는 크게).
	let { class: className = '' }: { class?: string } = $props();
</script>

<span data-assistant-badge class="badge badge-success {className}"><Icon name="shield-check" class="size-3.5" />조교</span>
