<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask, TextLayer } from 'pdfjs-dist';
	import { pdfjsAssetOptions } from '#lib/pdfAssets.js';
	import { createPdfBridge } from '#lib/pdfBridge.js';
	import {
		clampedDpr,
		computeContainScale,
		createPageAnnouncer,
		parsePdfViewerParams,
		pdfSourceUrl
	} from '#lib/pdfFit.js';
	import type { DeckMode } from '#lib/deckBridge.js';

	// 011 T005/T006: 독립 PDF 뷰어 화면(/viewer/pdf?c=&s=&l=[&preview=1]).
	// 앱 틀 없이 16:9 고정 상자(#1e1b18) 안에 쪽마다 contain으로 그리고, deckBridge 5종 계약으로 대화한다.
	const LOAD_FAILED = 'PDF를 불러오지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.';
	const INVALID_PARAMS = 'PDF 주소를 확인하지 못했습니다. 회차 화면에서 다시 열어 주세요.';

	let box = $state<HTMLDivElement | null>(null);
	let canvas = $state<HTMLCanvasElement | null>(null);
	let textLayerEl = $state<HTMLDivElement | null>(null);

	let status = $state<'loading' | 'ready' | 'error' | 'invalid'>('loading');
	let errorMessage = $state('');
	let currentSlide = $state(1);
	let totalPages = $state(0);
	let mode = $state<DeckMode>('follow');
	let isEmbedded = $state(false);
	let isPreview = $state(false);
	let announcement = $state('');
	let stageWidth = $state(0);
	let stageHeight = $state(0);

	// 부모 제어 임베드(!preview && embedded)는 내부 <nav>를 숨기고 부모로 intent만 보낸다.
	const showLocalNav = $derived((isPreview || !isEmbedded) && mode === 'browse' && status === 'ready');

	let pdfDoc: PDFDocumentProxy | null = null;
	let loadingTask: PDFDocumentLoadingTask | null = null;
	let activeRender: RenderTask | null = null;
	let activeTextLayer: TextLayer | null = null;
	let renderSeq = 0;
	let pdfjsModule: typeof import('pdfjs-dist/legacy/build/pdf.mjs') | null = null;
	let bridge: ReturnType<typeof createPdfBridge> | null = null;
	let announcer: ReturnType<typeof createPageAnnouncer> | null = null;

	function cancelRender() {
		if (activeRender) {
			try {
				activeRender.cancel();
			} catch {
				// 이미 끝났거나 취소된 작업은 무시한다
			}
			activeRender = null;
		}
		if (activeTextLayer) {
			try {
				activeTextLayer.cancel();
			} catch {
				// 이미 끝났거나 취소된 작업은 무시한다
			}
			activeTextLayer = null;
		}
	}

	async function ensurePdfjs() {
		if (!pdfjsModule) {
			pdfjsModule = await import('pdfjs-dist/legacy/build/pdf.mjs');
			// copy-pdfjs-assets.mjs가 복사한 동일 출처 worker를 사용해 중복 번들을 없앤다.
			pdfjsModule.GlobalWorkerOptions.workerSrc = pdfjsAssetOptions().workerUrl;
		}
		return pdfjsModule;
	}

	async function renderPage(slide: number, notifyBridge = true) {
		if (!pdfDoc || !box || !canvas || !textLayerEl || !pdfjsModule) return;
		const safeSlide = Math.min(Math.max(1, slide), pdfDoc.numPages);
		currentSlide = safeSlide;

		const rect = box.getBoundingClientRect();
		const boxW = rect.width || box.clientWidth;
		const boxH = rect.height || box.clientHeight;
		if (boxW <= 0 || boxH <= 0) return;

		cancelRender();
		const seq = ++renderSeq;

		try {
			const pdfPage = await pdfDoc.getPage(safeSlide);
			if (seq !== renderSeq) return;

			const baseViewport = pdfPage.getViewport({ scale: 1 });
			const fit = computeContainScale(boxW, boxH, baseViewport.width, baseViewport.height);
			if (!fit) return;

			stageWidth = fit.width;
			stageHeight = fit.height;

			const dpr = clampedDpr(window.devicePixelRatio);
			const viewport = pdfPage.getViewport({ scale: fit.scale });
			const renderViewport = pdfPage.getViewport({ scale: fit.scale * dpr });

			canvas.width = Math.max(1, Math.floor(renderViewport.width));
			canvas.height = Math.max(1, Math.floor(renderViewport.height));
			canvas.style.width = `${fit.width}px`;
			canvas.style.height = `${fit.height}px`;

			const task = pdfPage.render({
				canvas,
				viewport: renderViewport
			});
			activeRender = task;
			await task.promise;
			if (seq !== renderSeq) return;
			activeRender = null;

			// 텍스트 계층: pdf.js 6.5.438의 필수 CSS 변수와 함께 글자 선택·복사·화면 낭독을 지원한다(AC23).
			textLayerEl.replaceChildren();
			textLayerEl.style.width = `${fit.width}px`;
			textLayerEl.style.height = `${fit.height}px`;
			textLayerEl.style.setProperty('--total-scale-factor', String(fit.scale));
			textLayerEl.style.setProperty('--scale-round-x', '1px');
			textLayerEl.style.setProperty('--scale-round-y', '1px');
			const textLayer = new pdfjsModule.TextLayer({
				textContentSource: pdfPage.streamTextContent(),
				container: textLayerEl,
				viewport
			});
			activeTextLayer = textLayer;
			await textLayer.render();
			if (seq !== renderSeq) return;
			activeTextLayer = null;

			announcer?.schedule(safeSlide, pdfDoc.numPages);
			if (notifyBridge) bridge?.emitMoved(safeSlide, pdfDoc.numPages);
		} catch (err) {
			if (seq !== renderSeq) return;
			if (err && typeof err === 'object' && 'name' in err && err.name === 'RenderingCancelledException') {
				return;
			}
			errorMessage = LOAD_FAILED;
			status = 'error';
		}
	}

	async function destroyDocument() {
		cancelRender();
		pdfDoc = null;
		if (loadingTask) {
			try {
				await loadingTask.destroy();
			} catch {
				// 정리 실패 무시
			}
			loadingTask = null;
		}
	}

	async function loadPdf() {
		const params = parsePdfViewerParams(page.url.searchParams);
		if (!params) {
			status = 'invalid';
			errorMessage = INVALID_PARAMS;
			return;
		}

		isPreview = params.preview;
		status = 'loading';
		errorMessage = '';
		await destroyDocument();

		let task: PDFDocumentLoadingTask | null = null;
		try {
			const pdfjs = await ensurePdfjs();
			const assets = pdfjsAssetOptions();
			task = pdfjs.getDocument({
				url: pdfSourceUrl(params),
				withCredentials: true,
				disableAutoFetch: true,
				disableStream: true,
				cMapUrl: assets.cMapUrl,
				cMapPacked: assets.cMapPacked,
				standardFontDataUrl: assets.standardFontDataUrl,
				wasmUrl: assets.wasmUrl,
				iccUrl: assets.iccUrl
			});
			loadingTask = task;
			const doc = await task.promise;
			if (loadingTask !== task) {
				await task.destroy();
				return;
			}
			pdfDoc = doc;
			totalPages = doc.numPages;
			currentSlide = 1;
			status = 'ready';

			// plan 브리지 계약: moved를 ready보다 먼저 보낸다.
			bridge?.emitInitial(1, doc.numPages);
			await renderPage(1, false);
		} catch {
			if (task !== null && loadingTask !== task) return;
			errorMessage = LOAD_FAILED;
			status = 'error';
		}
	}

	function moveLocal(direction: 'next' | 'prev') {
		if (!pdfDoc || status !== 'ready') return;
		const next = direction === 'next' ? currentSlide + 1 : currentSlide - 1;
		if (next < 1 || next > pdfDoc.numPages || next === currentSlide) return;
		void renderPage(next, true);
	}

	onMount(() => {
		const params = parsePdfViewerParams(page.url.searchParams);
		const embedded = window.parent !== window;
		const preview = params?.preview === true;
		const localControl = preview || !embedded;
		isEmbedded = embedded;
		isPreview = preview;
		mode = localControl ? 'browse' : 'follow';

		announcer = createPageAnnouncer((text) => {
			announcement = text;
		});
		bridge = createPdfBridge({
			initialMode: localControl ? 'browse' : 'follow',
			allowLocalNav: localControl,
			onGoto: (slide) => {
				if (status === 'ready') void renderPage(slide, true);
			},
			onLocalMove: moveLocal,
			onModeChange: (nextMode) => {
				mode = nextMode;
				document.documentElement.dataset.classroomMode = nextMode;
			}
		});

		const observer =
			typeof ResizeObserver !== 'undefined' && box
				? new ResizeObserver(() => {
						if (status === 'ready' && pdfDoc) void renderPage(currentSlide, false);
					})
				: null;
		if (observer && box) observer.observe(box);

		void loadPdf();

		return () => {
			observer?.disconnect();
			announcer?.cancel();
			bridge?.stop();
			void destroyDocument();
		};
	});
</script>

<svelte:head><title>PDF 슬라이드 · 강의 상호작용 도구</title></svelte:head>

<div class="flex h-dvh w-full flex-col bg-[#1e1b18] text-white">
	<p role="status" aria-live="polite" class="sr-only">{announcement}</p>

	<div class="flex min-h-0 flex-1 items-center justify-center">
		<div
			bind:this={box}
			data-pdf-stage
			class="relative flex aspect-video max-h-full w-full items-center justify-center overflow-hidden bg-[#1e1b18]"
		>
			<div
				class="relative {status === 'ready' ? 'block' : 'hidden'}"
				style="width: {stageWidth}px; height: {stageHeight}px;"
			>
				<canvas bind:this={canvas} aria-hidden="true" class="block h-full w-full"></canvas>
				<div
					bind:this={textLayerEl}
					class="textLayer absolute inset-0 overflow-hidden select-text leading-none"
				></div>
			</div>

			{#if status === 'loading'}
				<p role="status" class="px-4 text-center text-sm text-white/80">PDF를 불러오는 중…</p>
			{:else if status === 'invalid'}
				<div role="alert" class="flex max-w-md flex-col items-center gap-3 px-4 text-center">
					<p class="text-sm font-medium text-white">{errorMessage}</p>
				</div>
			{:else if status === 'error'}
				<div role="alert" class="flex max-w-md flex-col items-center gap-3 px-4 text-center">
					<p class="text-sm font-medium text-white">{errorMessage}</p>
					<button
						type="button"
						class="min-h-11 rounded-md border border-white/40 bg-white/10 px-4 text-sm font-medium text-white hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
						onclick={() => void loadPdf()}
					>
						다시 시도
					</button>
				</div>
			{/if}
		</div>
	</div>

	{#if showLocalNav}
		<nav aria-label="PDF 쪽 이동" class="flex shrink-0 items-center justify-center gap-3 px-3 py-2">
			<button
				type="button"
				class="min-h-11 rounded-md border border-white/30 bg-white/10 px-4 text-sm font-medium text-white disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
				disabled={currentSlide <= 1}
				onclick={() => moveLocal('prev')}
			>
				이전
			</button>
			<span class="min-w-16 text-center text-sm tabular-nums text-white/90">
				{currentSlide} / {totalPages}쪽
			</span>
			<button
				type="button"
				class="min-h-11 rounded-md border border-white/30 bg-white/10 px-4 text-sm font-medium text-white disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
				disabled={currentSlide >= totalPages}
				onclick={() => moveLocal('next')}
			>
				다음
			</button>
		</nav>
	{/if}
</div>

<style>
	/* pdfjs-dist 6.5.438 pdf_viewer.css TextLayer 필수 변수·좌표 규칙 */
	.textLayer {
		--min-font-size: 1;
		--text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
		--min-font-size-inv: calc(1 / var(--min-font-size));
		line-height: 1;
		transform-origin: 0 0;
		text-size-adjust: none;
		forced-color-adjust: none;
		z-index: 0;
	}
	.textLayer :global(:is(span, br)) {
		color: transparent;
		position: absolute;
		white-space: pre;
		cursor: text;
		transform-origin: 0% 0%;
		user-select: text;
	}
	.textLayer :global(> :not(.markedContent)),
	.textLayer :global(.markedContent span:not(.markedContent)) {
		z-index: 1;
		--font-height: 0;
		font-size: calc(var(--text-scale-factor) * var(--font-height));
		--scale-x: 1;
		--rotate: 0deg;
		transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
	}
	.textLayer :global(.markedContent) {
		display: contents;
	}
	.textLayer :global(span[role='img']) {
		user-select: none;
		cursor: default;
	}
	.textLayer :global(::selection) {
		background: rgba(59, 130, 246, 0.35);
	}
</style>
