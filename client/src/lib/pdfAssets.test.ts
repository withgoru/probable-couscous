import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFJS_ASSET_BASE, PDFJS_VERSION, isSameOriginRelativePath, pdfjsAssetOptions } from './pdfAssets';

const CLIENT_ROOT = resolve(import.meta.dirname, '..', '..');

describe('pdfAssets (011 T004)', () => {
	it('returns same-origin relative URLs for all pdf.js assets', () => {
		const opts = pdfjsAssetOptions();
		expect(opts.cMapPacked).toBe(true);
		for (const url of [opts.cMapUrl, opts.standardFontDataUrl, opts.wasmUrl, opts.iccUrl, opts.workerUrl]) {
			expect(isSameOriginRelativePath(url), `${url} must be same-origin relative`).toBe(true);
			expect(url.startsWith(`${PDFJS_ASSET_BASE}/`)).toBe(true);
		}
	});

	it('rejects external CDN and protocol-relative URLs', () => {
		expect(isSameOriginRelativePath('https://cdn.example.com/cmaps/')).toBe(false);
		expect(isSameOriginRelativePath('http://example.com/cmaps/')).toBe(false);
		expect(isSameOriginRelativePath('//cdn.example.com/cmaps/')).toBe(false);
		expect(isSameOriginRelativePath('data:application/octet-stream;base64,AA==')).toBe(false);
	});

	it('copies cmaps, standard_fonts, wasm, iccs, and worker into static/pdfjs/{version}', () => {
		const staticRoot = join(CLIENT_ROOT, 'static', 'pdfjs', PDFJS_VERSION);
		expect(existsSync(join(staticRoot, 'cmaps'))).toBe(true);
		expect(existsSync(join(staticRoot, 'standard_fonts'))).toBe(true);
		expect(existsSync(join(staticRoot, 'wasm'))).toBe(true);
		expect(existsSync(join(staticRoot, 'iccs'))).toBe(true);
		expect(existsSync(join(staticRoot, 'pdf.worker.min.mjs'))).toBe(true);
	});
});
