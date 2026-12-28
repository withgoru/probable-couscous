/**
 * PDF 뷰어 ↔ 부모 수업 화면 deckBridge 5종 계약(011 T006, AC13, AC14).
 *
 * `slides-template/setup/root.ts`와 동일한 메시지를 주고받는다.
 * - 뷰어 → 부모: `deck:moved{slide, click: 0, clicksTotal: 0, total}`, `deck:ready{total}`, `deck:intent{direction}`
 * - 부모 → 뷰어: `deck:goto{slide, click}`, `deck:mode{mode}`
 *
 * 같은 출처이고 부모 창(`window.parent`)에서 온 메시지만 받는다.
 * 혼자 열렸거나(부모 없음) 다른 출처에서 온 메시지는 무시한다.
 * `follow`·`present`에서는 키 입력으로 직접 이동하지 않고 `deck:intent`만 보내며, `browse`에서만 직접 이동한다.
 */

import type { DeckMode, Direction } from './deckBridge';

export type PdfBridgeOptions = {
	origin?: string;
	target?: Pick<Window, 'addEventListener' | 'removeEventListener'> & { parent?: Window | null };
	initialMode?: DeckMode;
	/** false이면 부모 제어 임베드로서 `browse` 모드에서도 직접 이동하지 않고 `deck:intent`만 보낸다. */
	allowLocalNav?: boolean;
	onGoto: (slide: number) => void;
	onLocalMove: (direction: Direction) => void;
	onModeChange?: (mode: DeckMode) => void;
};

function isEditableTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as { tagName?: string; isContentEditable?: boolean };
	const tag = el.tagName?.toUpperCase();
	return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

function isDeckMode(value: unknown): value is DeckMode {
	return value === 'follow' || value === 'browse' || value === 'present';
}

export function createPdfBridge(options: PdfBridgeOptions) {
	const win = options.target ?? window;
	const origin = options.origin ?? window.location.origin;
	const parent = win.parent ?? null;
	const embedded = parent !== null && parent !== win;
	let mode: DeckMode = options.initialMode ?? 'follow';
	const allowLocalNav = options.allowLocalNav ?? true;
	let total = 0;

	function post(message: Record<string, unknown>) {
		if (!embedded || !parent) return;
		parent.postMessage(message, origin);
	}

	function onMessage(event: Event) {
		if (!embedded) return;
		const { origin: from, source, data } = event as MessageEvent;
		if (from !== origin || source !== parent) return;
		if (!data || typeof data !== 'object') return;
		const message = data as Record<string, unknown>;
		if (message.type === 'deck:goto') {
			const rawSlide = Number(message.slide);
			if (!Number.isFinite(rawSlide)) return;
			const slide = Math.max(1, Math.floor(rawSlide));
			const clamped = total > 0 ? Math.min(slide, total) : slide;
			options.onGoto(clamped);
		} else if (message.type === 'deck:mode' && isDeckMode(message.mode)) {
			mode = message.mode;
			options.onModeChange?.(mode);
		}
	}

	function handleNav(direction: Direction) {
		if (allowLocalNav && mode === 'browse') {
			options.onLocalMove(direction);
		} else {
			post({ type: 'deck:intent', direction });
		}
	}

	function onKeyDown(event: Event) {
		const keyEvent = event as KeyboardEvent;
		if (keyEvent.altKey || keyEvent.ctrlKey || keyEvent.metaKey) return;
		if (isEditableTarget(keyEvent.target)) return;
		if (keyEvent.key === 'ArrowRight' || keyEvent.key === ' ') {
			keyEvent.preventDefault();
			handleNav('next');
		} else if (keyEvent.key === 'ArrowLeft') {
			keyEvent.preventDefault();
			handleNav('prev');
		}
	}

	win.addEventListener('message', onMessage);
	win.addEventListener('keydown', onKeyDown);

	return {
		get mode(): DeckMode {
			return mode;
		},
		get embedded(): boolean {
			return embedded;
		},
		emitMoved(slide: number, pageTotal: number) {
			total = pageTotal;
			post({ type: 'deck:moved', slide, click: 0, clicksTotal: 0, total: pageTotal });
		},
		emitReady(pageTotal: number) {
			total = pageTotal;
			post({ type: 'deck:ready', total: pageTotal });
		},
		/** 첫 로드 시 `moved`를 `ready`보다 먼저 보낸다(plan 브리지 계약). */
		emitInitial(slide: number, pageTotal: number) {
			total = pageTotal;
			post({ type: 'deck:moved', slide, click: 0, clicksTotal: 0, total: pageTotal });
			post({ type: 'deck:ready', total: pageTotal });
		},
		handleNav,
		stop() {
			win.removeEventListener('message', onMessage);
			win.removeEventListener('keydown', onKeyDown);
		}
	};
}
