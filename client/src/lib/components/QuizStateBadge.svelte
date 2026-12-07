<script lang="ts">
	import Icon, { type IconName } from './Icon.svelte';
	import type { QuizState } from '#lib/quiz.js';

	// 005 퀴즈 상태 배지. 상태는 색과 함께 아이콘과 글로 보인다(AC30, C14). 관리 페이지와 교수 퀴즈 탭(T017)이 함께 쓴다.
	let { state }: { state: QuizState } = $props();

	const LOOK: Record<QuizState, { label: string; badge: string; icon: IconName }> = {
		ready: { label: '준비됨', badge: 'badge-secondary', icon: 'clock' },
		open: { label: '열림', badge: 'badge-info', icon: 'play' },
		closed: { label: '마감됨', badge: 'badge-outline', icon: 'lock' }
	};
	const look = $derived(LOOK[state]);
</script>

<span class="badge {look.badge}"><Icon name={look.icon} class="size-3.5" />{look.label}</span>
