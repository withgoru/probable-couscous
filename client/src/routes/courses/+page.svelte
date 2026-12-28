<script lang="ts">
	import { invalidate, replaceState } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { cloneClassroom, createClassroom, type Classroom } from '#lib/api.js';
	import ArchiveDialog from '#lib/components/ArchiveDialog.svelte';
	import ClassroomCard from '#lib/components/ClassroomCard.svelte';
	import ClassroomForm from '#lib/components/ClassroomForm.svelte';
	import EmptyCourses from '#lib/components/EmptyCourses.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import UnarchiveDialog from '#lib/components/UnarchiveDialog.svelte';
	import { PROVISIONAL, SPEC } from '#lib/publishText.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// 열려 있는 폼 하나. key가 바뀌면 폼이 새로 만들어져 이전 입력이 남지 않는다
	type OpenForm = { key: number; source: Classroom | null; opener: HTMLElement | null };

	// GitHub 저장소 연결에서 확인 시간이 지나 돌아오면 주소에 `?publish=expired`가 붙는다(006 T012). 한 번 알리고 주소에서 지운다
	let publishExpired = $state(typeof location !== 'undefined' && new URLSearchParams(location.search).get('publish') === 'expired');
	// 강좌를 삭제하고 돌아오면 주소에 `?deleted=1`이 붙는다(001 T044). 한 번 알리고 주소에서 지운다
	let deleted = $state(typeof location !== 'undefined' && new URLSearchParams(location.search).get('deleted') === '1');
	onMount(() => {
		if (deleted || publishExpired) replaceState('/courses', {});
		// 이동 경로의 강좌 바꾸기 목록에서 온 새 강좌 만들기(009 AC9): 폼을 열고 주소에서 지운다
		else if (new URLSearchParams(location.search).get('new') === '1') {
			replaceState('/courses', {});
			startCreate();
		}
	});

	let tab = $state('active');
	let form = $state<OpenForm | null>(null);
	let formCount = 0;
	let created = $state<string | null>(null);
	let archived = $state<string | null>(null);
	let reopened = $state<string | null>(null);
	let reopening = $state<{ classroom: Classroom; opener: HTMLElement } | null>(null);
	let archiving = $state<{ classroom: Classroom; opener: HTMLElement } | null>(null);
	let createButton: HTMLButtonElement;
	let archivedTab = $state<HTMLButtonElement | null>(null);
	let activeTab = $state<HTMLButtonElement | null>(null);

	const byStatus = $derived({
		active: data.classrooms.filter((c) => c.status === 'active'),
		archived: data.classrooms.filter((c) => c.status === 'archived')
	});

	function startCreate(opener: HTMLElement = createButton) {
		form = { key: ++formCount, source: null, opener };
		created = null;
		reopened = null;
		tab = 'active'; // 새 강좌는 진행 중 목록 맨 앞에 생긴다
	}

	function startClone(source: Classroom, opener: HTMLElement) {
		// 탭은 그대로 둔다. 눌렀던 카드가 보여야 닫을 때 그 버튼으로 포커스를 돌려줄 수 있다
		form = { key: ++formCount, source, opener };
		created = null;
		reopened = null;
	}

	async function closeForm(backToOpener = true) {
		const opener = form?.opener;
		form = null;
		await tick();
		// 열었던 버튼으로 포커스를 돌려준다. 만든 뒤에는 그 버튼이 가려질 수 있어 새 강좌 만들기 버튼으로 간다
		(backToOpener && opener && opener.isConnected ? opener : createButton)?.focus();
	}

	async function onCreated(classroom: Classroom) {
		await invalidate('app:classrooms');
		created = classroom.name;
		archived = null;
		reopened = null;
		tab = 'active';
		await closeForm(false);
	}

	function startArchive(classroom: Classroom, opener: HTMLElement) {
		archiving = { classroom, opener };
	}

	async function cancelArchive() {
		const opener = archiving?.opener;
		archiving = null;
		await tick();
		opener?.focus();
	}

	async function onArchived(classroom: Classroom) {
		archiving = null;
		created = null;
		reopened = null;
		archived = classroom.name;
		await invalidate('app:classrooms');
		tab = 'archived'; // 확인하면 보관됨 탭으로 옮겨진다(AC9)
		await tick();
		archivedTab?.focus(); // 눌렀던 카드는 진행 중 목록에서 사라졌다
	}

	function startReopen(classroom: Classroom, opener: HTMLElement) {
		reopening = { classroom, opener };
	}

	async function cancelReopen(refused: boolean) {
		const opener = reopening?.opener;
		reopening = null;
		// 거절됐다면 다른 창에서 바뀐 것이니 목록을 다시 받는다
		if (refused) await invalidate('app:classrooms');
		await tick();
		// 카드가 사라졌으면 보관됨 탭으로 포커스를 옮긴다
		(opener && opener.isConnected ? opener : archivedTab)?.focus();
	}

	async function onReopened() {
		const name = reopening?.classroom.name ?? null;
		reopening = null;
		created = null;
		archived = null;
		reopened = name;
		await invalidate('app:classrooms');
		tab = 'active'; // 다시 열면 진행 중 탭으로 옮겨진다(AC52)
		await tick();
		activeTab?.focus(); // 눌렀던 카드는 보관됨 목록에서 사라졌다
	}

	const formText = $derived(
		form?.source
			? {
					title: form.source.status === 'archived' ? '새 학기로 복제' : '분반 만들기',
					description: '이름과 분반을 확인하고 고칠 수 있습니다. 수강생 명단과 기록은 새로 시작합니다.'
				}
			: { title: '새 강좌 만들기', description: '분반 이름은 비워 둘 수 있습니다.' }
	);
</script>

<svelte:head><title>내 강좌 · 강의 상호작용 도구</title></svelte:head>

<main class="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-8 sm:px-8">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="text-3xl font-bold tracking-tight">내 강좌</h1>
		<button
			bind:this={createButton}
			type="button"
			class="btn btn-default"
			aria-expanded={form !== null && form.source === null}
			aria-controls="create-form"
			onclick={() => startCreate()}
		>
			<Icon name="plus" />새 강좌 만들기
		</button>
	</div>

	{#if publishExpired}
		<ErrorNotice title={SPEC.expired} hint={PROVISIONAL.expiredHint} />
	{/if}

	{#if deleted}
		<div role="status" class="alert alert-info">
			<Icon name="check" />
			<div class="alert-title">강좌를 삭제했습니다.</div>
		</div>
	{/if}

	{#if created}
		<div role="status" class="alert alert-info">
			<Icon name="check" />
			<div class="alert-title">강좌를 만들었습니다: {created}</div>
		</div>
	{/if}

	{#if archived}
		<div role="status" class="alert alert-info">
			<Icon name="check" />
			<div class="alert-title">강좌를 보관했습니다: {archived}</div>
		</div>
	{/if}

	{#if reopened}
		<div role="status" class="alert alert-info">
			<Icon name="check" />
			<div class="alert-title">강좌를 다시 열었습니다: {reopened}</div>
		</div>
	{/if}

	{#if reopening}
		{#key reopening.classroom.id}
			<UnarchiveDialog classroom={reopening.classroom} onDone={onReopened} onCancel={cancelReopen} />
		{/key}
	{/if}

	{#if archiving}
		{#key archiving.classroom.id}
			<ArchiveDialog
				classroom={archiving.classroom}
				{onArchived}
				onAlready={() => invalidate('app:classrooms')}
				onCancel={cancelArchive}
			/>
		{/key}
	{/if}

	{#if form}
		{#key form.key}
			<ClassroomForm
				title={formText.title}
				description={formText.description}
				initialName={form.source?.name ?? ''}
				initialSection={form.source?.section_name ?? ''}
				requireMaterials={Boolean(form.source)}
				save={form.source ? (input) => cloneClassroom(form!.source!.id, input) : createClassroom}
				{onCreated}
				onCancel={() => closeForm()}
			/>
		{/key}
	{/if}

	<Tabs.Root bind:value={tab}>
		<Tabs.List>
			<Tabs.Trigger value="active" bind:ref={activeTab}>
				진행 중 <span class="badge badge-secondary ml-2">{data.counts.active}</span>
			</Tabs.Trigger>
			<Tabs.Trigger value="archived" bind:ref={archivedTab}>
				보관됨 <span class="badge badge-secondary ml-2">{data.counts.archived}</span>
			</Tabs.Trigger>
		</Tabs.List>
		{#each ['active', 'archived'] as const as status (status)}
			<Tabs.Content value={status} class="pt-4">
				{#if byStatus[status].length === 0}
					{#if status === 'active'}
						<EmptyCourses onCreate={startCreate} />
					{:else}
						<p class="text-sm text-muted-foreground">보관된 강좌가 없습니다.</p>
					{/if}
				{:else}
					<ul class="grid grid-cols-[repeat(auto-fit,minmax(min(20rem,100%),1fr))] gap-4">
						{#each byStatus[status] as classroom (classroom.id)}
							<ClassroomCard {classroom} onClone={startClone} onArchive={startArchive} onUnarchive={startReopen} />
						{/each}
					</ul>
				{/if}
			</Tabs.Content>
		{/each}
	</Tabs.Root>
</main>
