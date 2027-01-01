<script lang="ts">
	import { tick } from 'svelte';
	import { goto, invalidate, replaceState } from '$app/navigation';
	import { cloneClassroom, type Classroom } from '#lib/api.js';
	import AbsenceExemptionSettings from '#lib/components/AbsenceExemptionSettings.svelte';
	import ArchiveDialog from '#lib/components/ArchiveDialog.svelte';
	import AssistantSettings from '#lib/components/AssistantSettings.svelte';
	import AttendanceSettings from '#lib/components/AttendanceSettings.svelte';
	import ChatStartModeSettings from '#lib/components/ChatStartModeSettings.svelte';
	import ChatWordsSettings from '#lib/components/ChatWordsSettings.svelte';
	import DeleteClassroomDialog from '#lib/components/DeleteClassroomDialog.svelte';
	import ClassroomForm from '#lib/components/ClassroomForm.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import SlidevSourceCard from '#lib/components/SlidevSourceCard.svelte';
	import type { CourseLayoutData } from '../+layout.js';

	// 009 T017. 설정 탭: 이 강좌에만 적용되는 설정과 보관, 분반 만들기·새 학기로 복제. 값과 동작은 기존 관리 페이지와 같고 새 설정은 없다.
	// 강좌는 레이아웃이 불러온다. 보관하거나 다시 열면 app:sessions를 무효화해 강좌 정보를 다시 받는다.
	let { data }: { data: CourseLayoutData } = $props();
	const classroom = $derived(data.classroom);
	const archived = $derived(classroom?.status === 'archived');
	const cloneLabel = $derived(archived ? '새 학기로 복제' : '분반 만들기');
	// 012: GitHub에서 돌아오면 주소에 `?source=`가 붙는다. 카드가 한 번 처리한 뒤 지운다.
	const returnedSource = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('source');
	function clearReturnedSource() {
		if (returnedSource !== null) replaceState(location.pathname, {});
	}

	let cloning = $state(false);
	let cloneKey = $state(0);
	let made = $state<Classroom | null>(null);
	let archiving = $state(false);
	let deleting = $state(false);
	let deleteButton = $state<HTMLButtonElement | null>(null);
	let cloneButton = $state<HTMLButtonElement | null>(null);
	let archiveButton = $state<HTMLButtonElement | null>(null);
	let title = $state<HTMLHeadingElement | null>(null);

	function startClone() {
		cloneKey += 1;
		made = null;
		cloning = true;
	}
	async function closeClone() {
		cloning = false;
		await tick();
		cloneButton?.focus();
	}
	async function onMade(c: Classroom) {
		made = c;
		cloning = false;
		await tick();
		cloneButton?.focus();
	}
	async function cancelArchive() {
		archiving = false;
		await tick();
		archiveButton?.focus();
	}
	async function onArchived() {
		archiving = false;
		await invalidate('app:sessions'); // 배너가 나타나고 이 화면의 보관 버튼은 사라진다
		await tick();
		title?.focus();
	}
	async function cancelDelete() {
		deleting = false;
		await tick();
		deleteButton?.focus();
	}
	async function onDeleted() {
		// 강좌가 사라졌으니 이 화면에 머물지 않는다. 목록이 "강좌를 삭제했습니다."를 알린다(AC62)
		await goto('/courses?deleted=1', { invalidateAll: true });
	}
	const label = (c: Classroom) => `${c.name}${c.section_name ? ` (${c.section_name})` : ''}`;
</script>

<svelte:head><title>설정 · 강의 상호작용 도구</title></svelte:head>

<div class="flex flex-col gap-4 pt-4">
	<h1 bind:this={title} tabindex="-1" class="text-2xl font-bold tracking-tight">설정</h1>
	{#if classroom}
		<!-- 강좌 설정: 출석 받는 시간(003 AC1)과 채팅 시작 방식(004 AC11). 강좌가 바뀌면 새로 시작한다 -->
		{#key classroom.id}
			<div class="grid min-w-0 gap-4 lg:grid-cols-2">
				<AttendanceSettings classroomId={classroom.id} minutes={classroom.attendance_minutes} {archived} />
				<ChatStartModeSettings classroomId={classroom.id} mode={classroom.chat_start_mode} {archived} />
				<AbsenceExemptionSettings classroomId={classroom.id} limit={classroom.absence_exemption_limit} {archived} />
				<ChatWordsSettings classroomId={classroom.id} {archived} />
				<AssistantSettings classroomId={classroom.id} {archived} />
			</div>
			<SlidevSourceCard
				classroomId={classroom.id}
				{archived}
				returned={returnedSource}
				onReturnedHandled={clearReturnedSource}
				onSynced={() => invalidate('app:sessions')}
			/>
		{/key}

		{#if made}
			<div role="status" class="alert alert-info">
				<Icon name="check" />
				<div class="flex flex-wrap items-center gap-3">
					<div class="alert-title">강좌를 만들었습니다: {label(made)}</div>
					<a href="/courses/{made.id}/sessions" class="btn btn-outline">새 강좌 열기</a>
				</div>
			</div>
		{/if}

		{#if cloning}
			{#key cloneKey}
				<ClassroomForm
					title={cloneLabel}
					description="이름과 분반을 확인하고 고칠 수 있습니다. 수강생 명단과 기록은 새로 시작합니다."
					initialName={classroom.name}
					initialSection={classroom.section_name ?? ''}
					requireMaterials
					save={(input) => cloneClassroom(classroom.id, input)}
					onCreated={onMade}
					onCancel={closeClone}
				/>
			{/key}
		{/if}

		<section class="card gap-4" aria-labelledby="course-actions">
			<div class="card-header">
				<h2 id="course-actions" class="card-title">강좌 관리</h2>
				<p class="card-description">수강생 명단과 기록은 새 강좌로 가져가지 않습니다.</p>
			</div>
			<div class="card-content flex flex-wrap gap-2">
				<button bind:this={cloneButton} type="button" class="btn btn-outline" onclick={startClone}>{cloneLabel}</button>
				{#if !archived}
					<!-- 학생 입장이 닫히고 되돌릴 수 없어 바로 보관하지 않고 확인 창을 연다 -->
					<button bind:this={archiveButton} type="button" class="btn btn-ghost text-destructive-strong" onclick={() => (archiving = true)}>
						보관
					</button>
				{/if}
			</div>
		</section>

		<!-- 맨 아래: 되돌릴 수 없는 일. 보관한 강좌에서도 쓸 수 있다(AC58) -->
		<section class="card gap-4" aria-labelledby="course-delete">
			<div class="card-header">
				<h2 id="course-delete" class="card-title">강좌 삭제</h2>
				<p class="card-description">수강생 명단과 기록을 지웁니다. 되돌릴 수 없습니다.</p>
			</div>
			<div class="card-content flex flex-col items-start gap-2">
				<button
					bind:this={deleteButton}
					type="button"
					class="btn btn-destructive"
					disabled={!!classroom.delete_blocked_reason}
					aria-describedby={classroom.delete_blocked_reason ? 'delete-blocked' : undefined}
					onclick={() => (deleting = true)}
				>
					강좌 삭제
				</button>
				{#if classroom.delete_blocked_reason}
					<p id="delete-blocked" class="text-sm text-muted-foreground">{classroom.delete_blocked_reason}</p>
				{/if}
			</div>
		</section>

		{#if deleting}
			<DeleteClassroomDialog {classroom} {onDeleted} onCancel={cancelDelete} />
		{/if}

		{#if archiving}
			<ArchiveDialog {classroom} {onArchived} onAlready={() => invalidate('app:sessions')} onCancel={cancelArchive} />
		{/if}
	{:else}
		<ErrorNotice title="강좌 정보를 불러오지 못했습니다." hint="내 강좌에서 다시 열어 주세요." />
	{/if}
</div>
