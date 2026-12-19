<script lang="ts">
	import { onMount } from 'svelte';
	import { ApiError, fetchPdfInfo, removePdf, uploadPdf, type SessionPdf } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import { fileSize } from '#lib/publishFormat.js';
	import { PROVISIONAL } from '#lib/publishText.js';

	// 회차 행의 슬라이드 PDF 줄(006 AC7). 올리기·바꾸기·지우기. 올린 PDF는 공개하기 전에는 학생에게 보이지 않는다.
	// 거절 문구는 서버가 정한 것을 그대로 보인다(형식, 크기 상한)
	let {
		classroomId,
		sessionId,
		title,
		editable,
		onChanged
	}: {
		classroomId: number;
		sessionId: number;
		title: string;
		editable: boolean;
		/** 올리거나 지웠다. 회차 목록의 `pdf`를 쓰는 화면이 다시 받는다(002 AC51). */
		onChanged?: () => void | Promise<void>;
	} = $props();

	// 다시 받기가 실패해도 저장은 끝났다
	const changed = () => void Promise.resolve(onChanged?.()).catch(() => {});

	let loaded = $state(false);
	let unknown = $state(false); // 올린 PDF가 있는지 확인하지 못했다(없다고 하지 않는다)
	let pdf = $state<SessionPdf | null>(null);
	let busy = $state(false);
	let problem = $state<{ title: string; hint?: string } | null>(null);
	let fileInput = $state<HTMLInputElement | null>(null);

	onMount(() => {
		let alive = true;
		fetchPdfInfo(classroomId, sessionId)
			.then((info) => alive && (pdf = info))
			.catch((e) => {
				if (!alive) return;
				unknown = true;
				problem = e instanceof ApiError ? { title: e.message } : PROVISIONAL.pdfLoadFailed;
			})
			.finally(() => alive && (loaded = true));
		return () => (alive = false);
	});

	const summary = $derived(pdf ? (pdf.size_bytes === null ? pdf.original_name : `${pdf.original_name} · ${fileSize(pdf.size_bytes)}`) : '');

	async function upload(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = ''; // 같은 파일을 다시 골라도 다시 올린다
		if (!file || busy) return;
		busy = true;
		problem = null;
		try {
			pdf = await uploadPdf(classroomId, sessionId, file);
			unknown = false;
			changed();
		} catch (e) {
			problem =
				e instanceof ApiError
					? { title: e.message }
					: PROVISIONAL.pdfUploadFailed;
		} finally {
			busy = false;
		}
	}

	async function remove() {
		if (busy) return;
		busy = true;
		problem = null;
		try {
			await removePdf(classroomId, sessionId);
			pdf = null;
			changed();
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) {
				pdf = null; // 다른 화면에서 이미 지웠다
				changed();
			} else
				problem =
					e instanceof ApiError
						? { title: e.message }
						: PROVISIONAL.pdfRemoveFailed;
		} finally {
			busy = false;
		}
	}
</script>

<div class="flex flex-col gap-2">
	<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" aria-busy={busy}>
		<Icon name="page" class="size-4 text-muted-foreground" />
		<span class="text-muted-foreground">슬라이드 PDF</span>
		<!-- 올린 파일이 바뀌면 화면 낭독기가 이 자리를 한 번 읽는다 -->
		<span role="status" class="break-all">
			{#if !loaded}
				<!-- 확인 전에는 비워 둔다 -->
			{:else if pdf}
				<span class="font-mono text-xs">{summary}</span>
			{:else if !unknown}
				<span class="text-muted-foreground">아직 없음</span>
			{/if}
		</span>
		{#if editable && loaded}
			<div class="ml-auto flex flex-wrap gap-2">
				<button
					type="button"
					class="btn btn-outline"
					disabled={busy}
					aria-label={`${pdf ? 'PDF 바꾸기' : 'PDF 올리기'}: ${title}`}
					onclick={() => fileInput?.click()}>{pdf ? 'PDF 바꾸기' : 'PDF 올리기'}</button
				>
				{#if pdf}
					<button type="button" class="btn btn-outline" disabled={busy} aria-label={`PDF 지우기: ${title}`} onclick={remove}
						>PDF 지우기</button
					>
				{/if}
			</div>
		{/if}
	</div>
	<!-- 파일 칸은 버튼이 대신 연다. 화면 낭독기와 탭 순서에서는 뺀다 -->
	<input
		bind:this={fileInput}
		type="file"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		accept=".pdf,application/pdf"
		onchange={upload}
	/>
	{#if problem}<ErrorNotice title={problem.title} hint={problem.hint} />{/if}
</div>
