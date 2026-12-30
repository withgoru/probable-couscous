<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import {
		ApiError,
		fetchCoursePdfs,
		linkSessionPdf,
		setDeckVisibility,
		unlinkSessionPdf,
		type CoursePdf,
		type SessionPdfLink
	} from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { PRIVATE_TEXT, PUBLIC_TEXT } from '#lib/deckText.js';
	import { fileSize } from '#lib/publishFormat.js';

	// 011 T014/T018: 회차 자료 구역의 PDF 연결·범위 지정·슬라이드 종류 선택·공개 스위치·미리 보기(AC6~AC9, AC14, AC24).
	let {
		classroomId,
		sessionId,
		sessionStatus = 'scheduled',
		title,
		editable,
		initialPdf = null,
		onChanged
	}: {
		classroomId: number;
		sessionId: number;
		sessionStatus?: 'scheduled' | 'live' | 'ended';
		title: string;
		editable: boolean;
		initialPdf?: SessionPdfLink | { original_name: string; size_bytes: number } | null;
		onChanged?: () => void | Promise<void>;
	} = $props();

	const NOTES_NOTICE = 'PDF는 발표자 노트가 포함되어 있는지 자동으로 확인할 수 없습니다. 수업 전에 직접 확인해 주세요.';
	const LIVE_LOCKED = '수업 중에는 슬라이드를 바꿀 수 없습니다.';
	const uid = $props.id();

	const toLink = (v: typeof initialPdf): SessionPdfLink | null => (v && 'link_id' in v ? v : null);
	const initialLink = untrack(() => toLink(initialPdf));

	let pdfs = $state<CoursePdf[]>([]);
	let loaded = $state(false);
	let current = $state<SessionPdfLink | null>(initialLink);
	let selectedPdfId = $state(initialLink ? String(initialLink.pdf_id) : '');
	let firstPage = $state(initialLink ? String(initialLink.first_page) : '1');
	let lastPage = $state(
		initialLink?.last_page !== null && initialLink?.last_page !== undefined ? String(initialLink.last_page) : ''
	);
	let asSlides = $state(initialLink?.as_slides ?? false);

	let busy = $state(false);
	let publicBusy = $state(false);
	let previewOpen = $state(false);
	let notice = $state<string | null>(null);
	let problem = $state<string | null>(null);
	let fieldErrors = $state<{ pdf_id?: string; first_page?: string; last_page?: string }>({});

	type PendingReplace = { pdf_id: number; first_page: number; last_page: number | null; as_slides: boolean; message: string };
	let confirmingReplace = $state<PendingReplace | null>(null);

	const locked = $derived(sessionStatus === 'live');
	const canEdit = $derived(editable && !locked);
	const notifyChanged = () => void Promise.resolve(onChanged?.()).catch(() => {});

	const selectedPdf = $derived(pdfs.find((p) => String(p.id) === selectedPdfId) ?? null);
	const rangeText = $derived.by(() => {
		if (!current) return '';
		const end = current.last_page ?? current.page_count;
		return end ? `${current.first_page}~${end}쪽` : `${current.first_page}쪽~끝`;
	});
	const statusInfo = $derived.by(() => {
		const s = current?.status;
		if (s === 'ready') return { text: '준비됨', icon: 'check' as const, cls: 'text-success-text' };
		if (s === 'pending') return { text: '만드는 중', icon: 'clock' as const, cls: 'text-warning-text' };
		if (s === 'out_of_range') return { text: '범위를 다시 지정해 주세요', icon: 'warning-circle' as const, cls: 'text-destructive-strong' };
		return { text: '다시 올려 주세요', icon: 'warning-circle' as const, cls: 'text-destructive-strong' };
	});

	const previewSrc = $derived(
		current ? `/viewer/pdf?c=${classroomId}&s=${sessionId}&l=${current.link_id}&preview=1` : ''
	);

	function applySelection(pdfId: string) {
		selectedPdfId = pdfId;
		fieldErrors = {};
		const found = pdfs.find((p) => String(p.id) === pdfId);
		if (found) {
			firstPage = '1';
			lastPage = found.page_count !== null ? String(found.page_count) : '';
		}
	}

	onMount(() => {
		let alive = true;
		fetchCoursePdfs(classroomId)
			.then((items) => {
				if (!alive) return;
				pdfs = items;
				if (!current) {
					const linked = items
						.flatMap((p) => p.sessions.map((s) => ({ p, s })))
						.find(({ s }) => s.session_id === sessionId);
					if (linked) {
						current = {
							link_id: linked.s.link_id,
							pdf_id: linked.p.id,
							original_name: linked.p.original_name,
							first_page: linked.s.first_page,
							last_page: linked.s.last_page,
							page_count: linked.p.page_count,
							as_slides: linked.s.as_slides,
							public: linked.s.public,
							size_bytes: null,
							status: linked.s.link_status
						};
						selectedPdfId = String(linked.p.id);
						firstPage = String(linked.s.first_page);
						lastPage = linked.s.last_page !== null ? String(linked.s.last_page) : '';
						asSlides = linked.s.as_slides;
					}
				}
			})
			.catch((e) => {
				if (!alive) return;
				problem = e instanceof ApiError ? e.message : '강좌 PDF 목록을 불러오지 못했습니다.';
			})
			.finally(() => {
				if (alive) loaded = true;
			});
		return () => {
			alive = false;
		};
	});

	async function performSave(input: {
		pdf_id: number;
		first_page: number;
		last_page: number | null;
		as_slides: boolean;
		replace_deck?: boolean;
	}) {
		const saved = await linkSessionPdf(classroomId, sessionId, input);
		current = saved;
		selectedPdfId = String(saved.pdf_id);
		firstPage = String(saved.first_page);
		lastPage = saved.last_page !== null ? String(saved.last_page) : '';
		asSlides = saved.as_slides;
		notice = 'PDF 연결을 저장했습니다.';
		notifyChanged();
	}

	async function saveLink(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !canEdit) return;
		problem = null;
		notice = null;
		fieldErrors = {};

		const pdfId = Number(selectedPdfId);
		if (!selectedPdfId || !Number.isInteger(pdfId) || pdfId < 1) {
			fieldErrors = { pdf_id: '강좌 PDF를 골라 주세요.' };
			return;
		}
		const firstRaw = String(firstPage ?? '').trim();
		const first = Number(firstRaw);
		if (!firstRaw || !Number.isInteger(first) || first < 1) {
			fieldErrors = { first_page: '시작 쪽은 1 이상의 정수로 입력해 주세요.' };
			return;
		}
		let last: number | null = null;
		const lastRaw = String(lastPage ?? '').trim();
		if (lastRaw !== '') {
			const parsed = Number(lastRaw);
			if (!Number.isInteger(parsed) || parsed < 1) {
				fieldErrors = { last_page: '끝 쪽은 1 이상의 정수로 입력해 주세요.' };
				return;
			}
			last = parsed;
		}

		busy = true;
		try {
			await performSave({
				pdf_id: pdfId,
				first_page: first,
				last_page: last,
				as_slides: asSlides
			});
		} catch (e) {
			if (e instanceof ApiError && e.status === 409 && e.field === 'replace_deck') {
				confirmingReplace = {
					pdf_id: pdfId,
					first_page: first,
					last_page: last,
					as_slides: asSlides,
					message: e.message
				};
				return;
			}
			if (e instanceof ApiError && e.status === 422 && e.field) {
				if (e.field === 'pdf_id' || e.field === 'first_page' || e.field === 'last_page') {
					fieldErrors = { [e.field]: e.message };
					return;
				}
			}
			problem = e instanceof ApiError ? e.message : 'PDF 연결을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
		} finally {
			busy = false;
		}
	}

	async function confirmReplaceDeck() {
		const pending = confirmingReplace;
		if (!pending) return null;
		const { message: _msg, ...input } = pending;
		try {
			await performSave({ ...input, replace_deck: true });
			return null;
		} catch (e) {
			return e instanceof ApiError
				? { title: e.message }
				: { title: 'PDF 연결을 저장하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
	}

	async function togglePublic() {
		if (!current || !current.as_slides || !editable || publicBusy) return;
		const next = !current.public;
		publicBusy = true;
		problem = null;
		notice = null;
		try {
			await setDeckVisibility(classroomId, sessionId, next);
			current = { ...current, public: next };
			notice = next ? '학생에게 공개했습니다.' : '비공개로 바꿨습니다.';
			notifyChanged();
		} catch (e) {
			problem = e instanceof ApiError ? e.message : '공개 여부를 바꾸지 못했습니다. 다시 눌러 주세요.';
		} finally {
			publicBusy = false;
		}
	}

	async function unlink() {
		if (busy || !canEdit || !current) return;
		busy = true;
		problem = null;
		notice = null;
		fieldErrors = {};
		try {
			await unlinkSessionPdf(classroomId, sessionId);
			current = null;
			previewOpen = false;
			selectedPdfId = '';
			firstPage = '1';
			lastPage = '';
			asSlides = false;
			notice = 'PDF 연결을 해제했습니다.';
			notifyChanged();
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) {
				current = null;
				previewOpen = false;
				notifyChanged();
			} else {
				problem = e instanceof ApiError ? e.message : 'PDF 연결을 해제하지 못했습니다.';
			}
		} finally {
			busy = false;
		}
	}
</script>

<div class="flex min-w-0 flex-col gap-3">
	<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
		<Icon name="page" class="size-4 text-muted-foreground" />
		<span class="font-medium">
			{current?.as_slides ? '슬라이드 PDF (수업 슬라이드)' : '슬라이드 PDF (공개용)'}
		</span>
		{#if current}
			<span class="break-all font-mono text-xs">
				{current.original_name} · {rangeText}{current.size_bytes !== null ? ` · ${fileSize(current.size_bytes)}` : ''}
			</span>
			<span class="inline-flex items-center gap-1 text-xs {statusInfo.cls}">
				<Icon name={statusInfo.icon} class="size-3.5 shrink-0" />{statusInfo.text}
			</span>
		{:else if loaded}
			<span class="text-muted-foreground">연결된 PDF 없음</span>
		{/if}
	</div>

	{#if notice}
		<p role="status" class="flex items-center gap-1 text-sm text-success-text">
			<Icon name="check" class="size-4 shrink-0" />{notice}
		</p>
	{/if}
	{#if problem}<ErrorNotice title={problem} />{/if}

	{#if current?.as_slides}
		<div class="flex flex-col gap-1">
			<label class="flex min-h-11 cursor-pointer items-center gap-3 self-start">
				<button
					type="button"
					role="switch"
					class="switch"
					aria-checked={current.public}
					aria-labelledby="{uid}-pub-label"
					aria-describedby="{uid}-pub-state"
					disabled={!editable || publicBusy}
					onclick={togglePublic}><span class="switch-thumb"></span></button
				>
				<span id="{uid}-pub-label" class="text-sm font-medium">학생에게 공개</span>
			</label>
			<p id="{uid}-pub-state" class="flex items-center gap-1.5 text-sm text-muted-foreground">
				<Icon name={current.public ? 'eye' : 'eye-closed'} class="size-4 shrink-0" />
				{current.public ? PUBLIC_TEXT : PRIVATE_TEXT}
			</p>
		</div>
	{/if}

	{#if locked && editable}
		<p class="text-sm text-muted-foreground">{LIVE_LOCKED}</p>
	{/if}

	{#if canEdit && loaded}
		<form class="flex min-w-0 flex-col gap-3" onsubmit={saveLink} novalidate>
			<div class="flex min-w-0 flex-col gap-1.5">
				<label for="{uid}-pdf" class="label">강좌 PDF</label>
				<select
					id="{uid}-pdf"
					class="input min-h-11 w-full min-w-0"
					value={selectedPdfId}
					disabled={busy || pdfs.length === 0}
					aria-invalid={fieldErrors.pdf_id ? 'true' : undefined}
					aria-describedby={fieldErrors.pdf_id ? `${uid}-pdf-err` : undefined}
					onchange={(e) => applySelection((e.currentTarget as HTMLSelectElement).value)}
				>
					<option value="">{pdfs.length === 0 ? '강좌 PDF를 먼저 올려 주세요' : 'PDF 선택'}</option>
					{#each pdfs as pdf (pdf.id)}
						<option value={String(pdf.id)}>
							{pdf.original_name}{pdf.page_count !== null ? ` (${pdf.page_count}쪽)` : ''}
						</option>
					{/each}
				</select>
				{#if fieldErrors.pdf_id}
					<p id="{uid}-pdf-err" role="alert" class="text-sm text-destructive-strong">{fieldErrors.pdf_id}</p>
				{/if}
			</div>

			<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<div class="flex min-w-0 flex-col gap-1.5">
					<label for="{uid}-first" class="label">시작 쪽</label>
					<input
						id="{uid}-first"
						type="number"
						min="1"
						inputmode="numeric"
						class="input min-h-11 w-full min-w-0"
						bind:value={firstPage}
						aria-invalid={fieldErrors.first_page ? 'true' : undefined}
						aria-describedby={fieldErrors.first_page ? `${uid}-first-err` : undefined}
					/>
					{#if fieldErrors.first_page}
						<p id="{uid}-first-err" role="alert" class="text-sm text-destructive-strong">{fieldErrors.first_page}</p>
					{/if}
				</div>
				<div class="flex min-w-0 flex-col gap-1.5">
					<label for="{uid}-last" class="label">
						끝 쪽{selectedPdf?.page_count !== null && selectedPdf?.page_count !== undefined ? ` (최대 ${selectedPdf.page_count})` : ''}
					</label>
					<input
						id="{uid}-last"
						type="number"
						min="1"
						inputmode="numeric"
						class="input min-h-11 w-full min-w-0"
						placeholder={selectedPdf?.page_count !== null && selectedPdf?.page_count !== undefined ? String(selectedPdf.page_count) : '끝 쪽'}
						bind:value={lastPage}
						aria-invalid={fieldErrors.last_page ? 'true' : undefined}
						aria-describedby={fieldErrors.last_page ? `${uid}-last-err` : undefined}
					/>
					{#if fieldErrors.last_page}
						<p id="{uid}-last-err" role="alert" class="text-sm text-destructive-strong">{fieldErrors.last_page}</p>
					{/if}
				</div>
			</div>

			<fieldset class="flex min-w-0 flex-col gap-1">
				<legend class="label mb-1">사용 방식</legend>
				<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
					<input type="radio" name="{uid}-mode" class="size-6 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" checked={!asSlides} onchange={() => (asSlides = false)} />
					공개용으로만 연결
				</label>
				<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
					<input type="radio" name="{uid}-mode" class="size-6 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" checked={asSlides} onchange={() => (asSlides = true)} />
					수업 슬라이드로 사용
				</label>
			</fieldset>

			<div class="flex flex-wrap gap-2">
				<button type="submit" class="btn btn-outline min-h-11" disabled={busy || pdfs.length === 0}>
					{busy ? '저장하는 중…' : current ? 'PDF 범위 저장' : 'PDF 연결'}
				</button>
				{#if current}
					<button
						type="button"
						class="btn btn-outline min-h-11"
						aria-expanded={previewOpen}
						aria-label={`${previewOpen ? '미리 보기 닫기' : '미리 보기'}: ${title}`}
						onclick={() => (previewOpen = !previewOpen)}
					>
						{previewOpen ? '미리 보기 닫기' : '미리 보기'}
					</button>
					<button
						type="button"
						class="btn btn-outline min-h-11 text-destructive-strong"
						disabled={busy}
						aria-label={`PDF 연결 해제: ${title}`}
						onclick={() => void unlink()}
					>
						연결 해제
					</button>
				{/if}
			</div>
		</form>
	{:else if current}
		<div class="flex flex-wrap gap-2">
			<button
				type="button"
				class="btn btn-outline min-h-11"
				aria-expanded={previewOpen}
				aria-label={`${previewOpen ? '미리 보기 닫기' : '미리 보기'}: ${title}`}
				onclick={() => (previewOpen = !previewOpen)}
			>
				{previewOpen ? '미리 보기 닫기' : '미리 보기'}
			</button>
		</div>
	{/if}

	<p class="text-xs text-muted-foreground">{NOTES_NOTICE}</p>

	{#if previewOpen && current}
		<div class="overflow-hidden rounded-md border border-border bg-[#1e1b18]">
			<iframe
				title={`PDF 미리 보기: ${current.original_name}`}
				src={previewSrc}
				class="aspect-[16/10] w-full border-0"
			></iframe>
		</div>
	{/if}
</div>

{#if confirmingReplace}
	<ConfirmDialog
		title="PDF 슬라이드로 바꿀까요?"
		description={`${confirmingReplace.message} 기존 Slidev 묶음 연결이 해제됩니다.`}
		confirmLabel="바꾸기"
		busyLabel="바꾸는 중…"
		tone="default"
		onConfirm={confirmReplaceDeck}
		onDone={() => (confirmingReplace = null)}
		onCancel={() => (confirmingReplace = null)}
	/>
{/if}
