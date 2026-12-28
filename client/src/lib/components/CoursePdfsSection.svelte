<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ApiError,
		deleteCoursePdf,
		fetchCoursePdfs,
		replaceCoursePdf,
		uploadCoursePdf,
		type CoursePdf,
		type CoursePdfSessionUse
	} from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { fileSize } from '#lib/publishFormat.js';

	// 011 T013: 강좌 PDF 자료 관리 구역(AC1~AC5, AC24).
	// 안내 2문구는 항상 노출하고 자동 경고 배지는 두지 않는다(사용자 결정 2026-12-27).
	let {
		classroomId,
		editable = true,
		onChanged
	}: {
		classroomId: number;
		editable?: boolean;
		onChanged?: () => void | Promise<void>;
	} = $props();

	const EXPORT_HINT = 'PowerPoint(PPTX)나 Google Slides는 직접 올리지 않고 PDF로 내보낸 뒤 올려 주세요.';
	const ASPECT_HINT = '가로(16:9) 슬라이드를 권장합니다. 세로 문서는 작게 보입니다.';

	let items = $state<CoursePdf[] | null>(null);
	let loadFailed = $state(false);
	let busy = $state(false);
	let problem = $state<{ title: string; hint?: string } | null>(null);
	let notice = $state<string | null>(null);

	let uploadInput = $state<HTMLInputElement | null>(null);
	let replaceInput = $state<HTMLInputElement | null>(null);
	let replaceTargetId = $state<number | null>(null);

	type PendingAction =
		| { kind: 'replace'; pdf: CoursePdf; file: File; sessions: CoursePdfSessionUse[]; message: string }
		| { kind: 'delete'; pdf: CoursePdf; sessions: CoursePdfSessionUse[]; message: string };
	let confirming = $state<PendingAction | null>(null);

	const notifyChanged = () => void Promise.resolve(onChanged?.()).catch(() => {});

	async function load() {
		try {
			items = await fetchCoursePdfs(classroomId);
			loadFailed = false;
		} catch (e) {
			loadFailed = true;
			problem = e instanceof ApiError ? { title: e.message } : { title: '강좌 PDF 목록을 불러오지 못했습니다.' };
		}
	}

	onMount(() => {
		void load();
	});

	function statusLabel(status: CoursePdf['status']): { text: string; icon: 'check' | 'clock' | 'warning-circle'; cls: string } {
		if (status === 'ready') return { text: '준비됨', icon: 'check', cls: 'text-success-text' };
		if (status === 'pending') return { text: '확인 중', icon: 'clock', cls: 'text-warning-text' };
		return { text: '다시 올려 주세요', icon: 'warning-circle', cls: 'text-destructive-strong' };
	}

	function sessionsHint(sessions: CoursePdfSessionUse[]): string | undefined {
		if (sessions.length === 0) return undefined;
		return `사용 중인 회차: ${sessions.map((s) => `${s.title}${s.status === 'live' ? '(수업 중)' : ''}`).join(', ')}`;
	}

	async function onUploadFile(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file || busy) return;
		busy = true;
		problem = null;
		notice = null;
		try {
			await uploadCoursePdf(classroomId, file);
			notice = 'PDF를 올렸습니다.';
			await load();
			notifyChanged();
		} catch (e) {
			problem = e instanceof ApiError ? { title: e.message } : { title: 'PDF를 올리지 못했습니다. 잠시 뒤 다시 시도해 주세요.' };
		} finally {
			busy = false;
		}
	}

	function startReplace(pdf: CoursePdf) {
		replaceTargetId = pdf.id;
		replaceInput?.click();
	}

	async function onReplaceFile(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		const targetId = replaceTargetId;
		replaceTargetId = null;
		const target = items?.find((p) => p.id === targetId);
		if (!file || !target || busy) return;

		busy = true;
		problem = null;
		notice = null;
		try {
			await replaceCoursePdf(classroomId, target.id, file, false);
			notice = 'PDF를 교체했습니다.';
			await load();
			notifyChanged();
		} catch (e) {
			if (e instanceof ApiError && e.status === 409 && e.data?.code === 'in_use') {
				const sessions = (e.data.sessions as CoursePdfSessionUse[] | undefined) ?? [];
				confirming = { kind: 'replace', pdf: target, file, sessions, message: e.message };
			} else if (e instanceof ApiError && e.status === 409 && e.data?.code === 'session_live') {
				const sessions = (e.data.sessions as CoursePdfSessionUse[] | undefined) ?? [];
				problem = { title: e.message, hint: sessionsHint(sessions) };
			} else {
				problem = e instanceof ApiError ? { title: e.message } : { title: 'PDF를 교체하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' };
			}
		} finally {
			busy = false;
		}
	}

	async function requestDelete(pdf: CoursePdf) {
		if (busy) return;
		busy = true;
		problem = null;
		notice = null;
		try {
			await deleteCoursePdf(classroomId, pdf.id, false);
			notice = 'PDF를 지웠습니다.';
			await load();
			notifyChanged();
		} catch (e) {
			if (e instanceof ApiError && e.status === 409 && e.data?.code === 'in_use') {
				const sessions = (e.data.sessions as CoursePdfSessionUse[] | undefined) ?? [];
				confirming = { kind: 'delete', pdf, sessions, message: e.message };
			} else if (e instanceof ApiError && e.status === 409 && e.data?.code === 'session_live') {
				const sessions = (e.data.sessions as CoursePdfSessionUse[] | undefined) ?? [];
				problem = { title: e.message, hint: sessionsHint(sessions) };
			} else {
				problem = e instanceof ApiError ? { title: e.message } : { title: 'PDF를 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.' };
			}
		} finally {
			busy = false;
		}
	}

	async function confirmAction() {
		const action = confirming;
		if (!action) return null;
		try {
			if (action.kind === 'replace') {
				await replaceCoursePdf(classroomId, action.pdf.id, action.file, true);
				notice = 'PDF를 교체했습니다.';
			} else {
				await deleteCoursePdf(classroomId, action.pdf.id, true);
				notice = 'PDF를 지웠습니다.';
			}
			await load();
			notifyChanged();
			return null;
		} catch (e) {
			return e instanceof ApiError
				? { title: e.message }
				: { title: '요청을 처리하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
	}
</script>

<section class="card min-w-0 gap-3 py-5" aria-labelledby="course-pdfs-title">
	<div class="card-header min-w-0">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 id="course-pdfs-title" class="card-title">강좌 PDF 자료</h2>
			{#if editable}
				<button
					type="button"
					class="btn btn-outline min-h-11"
					disabled={busy}
					onclick={() => uploadInput?.click()}
				>
					<Icon name="plus" class="size-4" />PDF 올리기
				</button>
			{/if}
		</div>
		<p class="text-sm text-muted-foreground">{EXPORT_HINT}</p>
		<p class="text-sm text-muted-foreground">{ASPECT_HINT}</p>
	</div>

	<div class="card-content flex min-w-0 flex-col gap-3">
		{#if notice}
			<p role="status" class="flex items-center gap-1 text-sm text-success-text">
				<Icon name="check" class="size-4 shrink-0" />{notice}
			</p>
		{/if}
		{#if problem}
			<ErrorNotice title={problem.title} hint={problem.hint} />
		{/if}

		{#if items === null && !loadFailed}
			<p class="text-sm text-muted-foreground">불러오는 중…</p>
		{:else if items && items.length === 0}
			<p class="text-sm text-muted-foreground">올려 둔 강좌 PDF가 없습니다.</p>
		{:else if items}
			<ul aria-label="강좌 PDF 목록" class="flex min-w-0 flex-col divide-y divide-border">
				{#each items as pdf (pdf.id)}
					{@const st = statusLabel(pdf.status)}
					<li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
						<div class="flex min-w-0 flex-1 flex-col gap-1">
							<p class="break-all text-sm font-medium">{pdf.original_name}</p>
							<div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
								<span class="tabular-nums">{fileSize(pdf.size_bytes)}</span>
								{#if pdf.page_count !== null}
									<span class="tabular-nums">· {pdf.page_count}쪽</span>
								{/if}
								<span class="inline-flex items-center gap-1 {st.cls}">
									<Icon name={st.icon} class="size-3.5 shrink-0" />{st.text}
								</span>
							</div>
							{#if pdf.sessions.length > 0}
								<p class="text-xs text-muted-foreground">
									사용 중인 회차: {pdf.sessions.map((s) => `${s.title}${s.status === 'live' ? '(수업 중)' : ''}`).join(', ')}
								</p>
							{/if}
						</div>
						{#if editable}
							<div class="flex flex-wrap gap-2">
								<button
									type="button"
									class="btn btn-outline min-h-11"
									disabled={busy}
									aria-label={`교체: ${pdf.original_name}`}
									onclick={() => startReplace(pdf)}
								>
									교체
								</button>
								<button
									type="button"
									class="btn btn-outline min-h-11 text-destructive-strong"
									disabled={busy}
									aria-label={`지우기: ${pdf.original_name}`}
									onclick={() => void requestDelete(pdf)}
								>
									지우기
								</button>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	<input
		bind:this={uploadInput}
		type="file"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		accept=".pdf,application/pdf"
		onchange={onUploadFile}
	/>
	<input
		bind:this={replaceInput}
		type="file"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		accept=".pdf,application/pdf"
		onchange={onReplaceFile}
	/>
</section>

{#if confirming}
	<ConfirmDialog
		title={confirming.kind === 'replace' ? 'PDF를 교체할까요?' : 'PDF를 지울까요?'}
		description={`${confirming.message} 영향 회차: ${confirming.sessions.map((s) => s.title).join(', ')}`}
		confirmLabel={confirming.kind === 'replace' ? '교체' : '지우기'}
		busyLabel="처리하는 중…"
		tone={confirming.kind === 'delete' ? 'destructive' : 'default'}
		onConfirm={confirmAction}
		onDone={() => (confirming = null)}
		onCancel={() => (confirming = null)}
	/>
{/if}
