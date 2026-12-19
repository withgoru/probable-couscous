<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { fetchSessions } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import InviteCard from '#lib/components/InviteCard.svelte';
	import type { CourseLayoutData } from '../+layout.js';
	import type { InviteTabData } from './+page.js';

	// 009 T015. 초대 링크 탭 본문: 링크, 복사, 다시 만들기는 기존 InviteCard가 맡는다.
	let { data }: { data: InviteTabData & CourseLayoutData } = $props();
	let retrying = $state(false);
	// 다른 창에서 수업을 시작했을 수 있어 누를 때 새로 확인하고, 못 받으면 받아 둔 목록을 따른다
	async function checkLive(): Promise<boolean> {
		try {
			return (await fetchSessions(data.classroom!.id)).some((s) => s.status === 'live');
		} catch {
			return (data.sessions ?? []).some((s) => s.status === 'live');
		}
	}
	async function retry() {
		retrying = true;
		try {
			await invalidate('app:invite');
		} finally {
			retrying = false;
		}
	}
</script>

<svelte:head><title>초대 링크 · 강의 상호작용 도구</title></svelte:head>

{#if data.classroom}
	<div class="flex flex-col gap-4 py-4">
		<h1 class="text-2xl font-semibold">초대 링크</h1>
		{#if data.invite}
			<InviteCard classroomId={data.classroom.id} invite={data.invite} onChanged={() => invalidate('app:invite')} {checkLive} />
		{:else if data.inviteFailed}
			<ErrorNotice title="초대 링크를 불러오지 못했습니다." hint="네트워크를 확인하고 다시 시도해 주세요." />
			<button type="button" class="btn btn-outline self-start" disabled={retrying} onclick={retry}>다시 시도</button>
		{/if}
	</div>
{/if}
