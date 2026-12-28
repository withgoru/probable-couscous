/**
 * pdf.js 정적 자산 경로 설정(011 T004, AC12, C12).
 *
 * 모든 자산은 같은 출처 상대 경로(`/pdfjs/{버전}/...`)에서만 불러온다. 외부 CDN 주소를 쓰지 않는다.
 */

export const PDFJS_VERSION = '6.5.438';
export const PDFJS_ASSET_BASE = `/pdfjs/${PDFJS_VERSION}`;

export function pdfjsAssetOptions() {
	return {
		cMapUrl: `${PDFJS_ASSET_BASE}/cmaps/`,
		cMapPacked: true,
		standardFontDataUrl: `${PDFJS_ASSET_BASE}/standard_fonts/`,
		wasmUrl: `${PDFJS_ASSET_BASE}/wasm/`,
		iccUrl: `${PDFJS_ASSET_BASE}/iccs/`,
		workerUrl: `${PDFJS_ASSET_BASE}/pdf.worker.min.mjs`
	} as const;
}

export function isSameOriginRelativePath(url: string): boolean {
	return url.startsWith('/') && !url.startsWith('//') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url);
}
