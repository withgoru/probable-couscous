import { describe, expect, it, vi } from 'vitest';
import { connectDeck, type DeckSnapshot, type Direction } from './deckBridge';
import { createPdfBridge } from './pdfBridge';

type Handler = (event: Event) => void;

function makeFakeWindow(origin: string, parent: Window | null) {
	const handlers = new Map<string, Set<Handler>>();
	const win = {
		parent,
		addEventListener(type: string, handler: Handler) {
			if (!handlers.has(type)) handlers.set(type, new Set());
			handlers.get(type)!.add(handler);
		},
		removeEventListener(type: string, handler: Handler) {
			handlers.get(type)?.delete(handler);
		},
		send(type: string, event: Record<string, unknown>) {
			for (const handler of handlers.get(type) ?? []) handler(event as unknown as Event);
		}
	};
	return { win: win as unknown as Window & { send(type: string, event: Record<string, unknown>): void }, origin };
}

describe('pdfBridge (011 T006)', () => {
	const origin = 'https://class.example.test';

	it('emits deck:moved before deck:ready with click:0 and clicksTotal:0', () => {
		const posted: Array<{ msg: Record<string, unknown>; targetOrigin: string }> = [];
		const parent = {
			postMessage(msg: Record<string, unknown>, targetOrigin: string) {
				posted.push({ msg, targetOrigin });
			}
		} as unknown as Window;
		const { win } = makeFakeWindow(origin, parent);
		const bridge = createPdfBridge({ origin, target: win, onGoto: vi.fn(), onLocalMove: vi.fn() });

		bridge.emitInitial(1, 12);
		expect(posted.map((p) => p.msg)).toEqual([
			{ type: 'deck:moved', slide: 1, click: 0, clicksTotal: 0, total: 12 },
			{ type: 'deck:ready', total: 12 }
		]);
		expect(posted.every((p) => p.targetOrigin === origin)).toBe(true);
		bridge.stop();
	});

	it('ignores messages from other origins or when there is no parent window', () => {
		const posted: unknown[] = [];
		const parent = { postMessage: (m: unknown) => posted.push(m) } as unknown as Window;
		const { win } = makeFakeWindow(origin, parent);
		const onGoto = vi.fn();
		const bridge = createPdfBridge({ origin, target: win, onGoto, onLocalMove: vi.fn() });

		// Different origin
		win.send('message', { origin: 'https://evil.test', source: parent, data: { type: 'deck:goto', slide: 3, click: 0 } });
		// Wrong source
		win.send('message', { origin, source: {}, data: { type: 'deck:goto', slide: 3, click: 0 } });
		expect(onGoto).not.toHaveBeenCalled();

		// Valid message
		win.send('message', { origin, source: parent, data: { type: 'deck:goto', slide: 3, click: 0 } });
		expect(onGoto).toHaveBeenCalledWith(3);
		bridge.stop();

		// Standalone window (parent === self)
		const standalone = makeFakeWindow(origin, null).win;
		Object.defineProperty(standalone, 'parent', { value: standalone });
		const solo = createPdfBridge({ origin, target: standalone, onGoto: vi.fn(), onLocalMove: vi.fn() });
		expect(solo.embedded).toBe(false);
		solo.emitInitial(1, 5);
		expect(posted).toEqual([]);
		solo.stop();
	});

	it('sends deck:intent in follow/present modes and moves locally only in browse mode', () => {
		const posted: Record<string, unknown>[] = [];
		const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) } as unknown as Window;
		const { win } = makeFakeWindow(origin, parent);
		const onLocalMove = vi.fn();
		const bridge = createPdfBridge({ origin, target: win, onGoto: vi.fn(), onLocalMove });

		// Default is follow
		bridge.handleNav('next');
		expect(onLocalMove).not.toHaveBeenCalled();
		expect(posted.at(-1)).toEqual({ type: 'deck:intent', direction: 'next' });

		// Switch to present
		win.send('message', { origin, source: parent, data: { type: 'deck:mode', mode: 'present' } });
		bridge.handleNav('prev');
		expect(onLocalMove).not.toHaveBeenCalled();
		expect(posted.at(-1)).toEqual({ type: 'deck:intent', direction: 'prev' });

		// Switch to browse (default allowLocalNav: true)
		win.send('message', { origin, source: parent, data: { type: 'deck:mode', mode: 'browse' } });
		bridge.handleNav('next');
		expect(onLocalMove).toHaveBeenCalledWith('next');
		expect(posted).toHaveLength(2);
		bridge.stop();
	});

	it('never moves locally in parent-controlled embeds (allowLocalNav: false)', () => {
		const posted: Record<string, unknown>[] = [];
		const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) } as unknown as Window;
		const { win } = makeFakeWindow(origin, parent);
		const onLocalMove = vi.fn();
		const bridge = createPdfBridge({
			origin,
			target: win,
			allowLocalNav: false,
			initialMode: 'browse',
			onGoto: vi.fn(),
			onLocalMove
		});

		bridge.handleNav('next');
		expect(onLocalMove).not.toHaveBeenCalled();
		expect(posted).toEqual([{ type: 'deck:intent', direction: 'next' }]);
		bridge.stop();
	});

	it('interoperates end-to-end with connectDeck', () => {
		const parentBus = makeFakeWindow(origin, null).win;
		const childBus = makeFakeWindow(origin, null).win;
		const intents: Direction[] = [];
		const gotos: number[] = [];

		const parentWin = {
			postMessage(data: unknown, targetOrigin: string) {
				parentBus.send('message', { origin: targetOrigin, source: childWin, data });
			}
		} as unknown as Window;

		const childWin = {
			parent: parentWin,
			addEventListener: childBus.addEventListener.bind(childBus),
			removeEventListener: childBus.removeEventListener.bind(childBus),
			postMessage(data: unknown, targetOrigin: string) {
				childBus.send('message', { origin: targetOrigin, source: parentWin, data });
			}
		} as unknown as Window;

		const deck = connectDeck(() => childWin, {
			origin,
			target: parentBus,
			onIntent: (dir) => intents.push(dir)
		});
		const snapshots: DeckSnapshot[] = [];
		deck.subscribe((s) => snapshots.push(s));

		const pdf = createPdfBridge({
			origin,
			target: childWin,
			onGoto: (slide) => {
				gotos.push(slide);
				pdf.emitMoved(slide, 8);
			},
			onLocalMove: vi.fn()
		});

		deck.setMode('follow');
		deck.goto({ slide: 2, click: 0 });
		pdf.emitInitial(1, 8);

		expect(gotos).toEqual([2]);
		expect(snapshots.at(-1)).toEqual({
			ready: true,
			total: 8,
			position: { slide: 2, click: 0 },
			clicksTotal: 0
		});

		pdf.handleNav('next');
		expect(intents).toEqual(['next']);

		pdf.stop();
		deck.stop();
	});
});
