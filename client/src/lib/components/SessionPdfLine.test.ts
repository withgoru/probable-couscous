// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchPdfInfo: vi.fn(), uploadPdf: vi.fn(), removePdf: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchPdfInfo: api.fetchPdfInfo,
	uploadPdf: api.uploadPdf,
	removePdf: api.removePdf
}));

import { ApiError } from '#lib/api.js';
import SessionPdfLine from './SessionPdfLine.svelte';

const MB = 1024 * 1024;
const ROW = { id: 3, title: '3주차 1회차' };
const pdf = (file: File = new File(['%PDF-1.7'], 'week03.pdf', { type: 'application/pdf' })) => file;

function setup(props: { editable?: boolean; onChanged?: () => void } = {}) {
	return render(SessionPdfLine, { classroomId: 7, sessionId: ROW.id, title: ROW.title, editable: true, ...props });
}
const fileInput = (c: HTMLElement) => c.querySelector('input[type="file"]') as HTMLInputElement;
async function choose(c: HTMLElement, file: File) {
	await fireEvent.change(fileInput(c), { target: { files: [file] } });
}

beforeEach(() => {
	api.fetchPdfInfo.mockReset().mockResolvedValue(null);
	api.uploadPdf.mockReset();
	api.removePdf.mockReset();
});
afterEach(cleanup);

describe('올린 PDF 표시 (AC7)', () => {
	it('올린 PDF가 없으면 "아직 없음"과 PDF 올리기만 보인다', async () => {
		setup();
		expect(await screen.findByText('아직 없음')).toBeTruthy();
		expect(screen.getByText('슬라이드 PDF')).toBeTruthy();
		expect(screen.getByRole('button', { name: /^PDF 올리기/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /PDF 바꾸기|PDF 지우기/ })).toBeNull();
		expect(api.fetchPdfInfo).toHaveBeenCalledWith(7, 3);
	});

	it('올린 파일 이름과 크기를 보이고 PDF 바꾸기·PDF 지우기가 나온다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: 2.4 * MB });
		setup();
		expect(await screen.findByText('week03.pdf · 2.4MB')).toBeTruthy();
		expect(screen.getByRole('button', { name: /^PDF 바꾸기/ })).toBeTruthy();
		expect(screen.getByRole('button', { name: /^PDF 지우기/ })).toBeTruthy();
		expect(screen.queryByText('아직 없음')).toBeNull();
	});

	it('크기를 모르면 이름만 보인다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'a.pdf', size_bytes: null });
		setup();
		expect(await screen.findByText('a.pdf')).toBeTruthy();
	});

	it('1MB보다 작으면 KB로 보인다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'a.pdf', size_bytes: 300 * 1024 });
		setup();
		expect(await screen.findByText('a.pdf · 300KB')).toBeTruthy();
	});

	it('확인하지 못하면(파일 없음 410 등) 서버 안내를 보이고 다시 올릴 수 있다', async () => {
		api.fetchPdfInfo.mockRejectedValue(new ApiError(410, 'PDF 파일을 찾을 수 없습니다. 다시 올려 주세요.'));
		setup();
		expect((await screen.findByRole('alert')).textContent).toContain('PDF 파일을 찾을 수 없습니다. 다시 올려 주세요.');
		expect(screen.getByRole('button', { name: /^PDF 올리기/ })).toBeTruthy();
	});

	it('보관된 강좌처럼 고칠 수 없으면 올린 파일만 보이고 버튼이 없다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: MB });
		setup({ editable: false });
		expect(await screen.findByText('week03.pdf · 1.0MB')).toBeTruthy();
		expect(screen.queryByRole('button')).toBeNull();
	});
});

describe('올리기·바꾸기·지우기 (AC7)', () => {
	it('PDF 올리기 버튼이 파일 선택 창을 연다(키보드로 누를 수 있는 버튼)', async () => {
		const { container } = setup();
		const click = vi.spyOn(fileInput(container), 'click');
		await fireEvent.click(await screen.findByRole('button', { name: /^PDF 올리기/ }));
		expect(click).toHaveBeenCalled();
		expect(fileInput(container).accept).toContain('pdf');
	});

	it('파일을 고르면 올리고 올린 이름과 크기가 보인다', async () => {
		api.uploadPdf.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: 2.4 * MB });
		const { container } = setup();
		await screen.findByText('아직 없음');
		const file = pdf();
		await choose(container, file);
		expect(api.uploadPdf).toHaveBeenCalledWith(7, 3, file);
		expect(await screen.findByText('week03.pdf · 2.4MB')).toBeTruthy();
		expect(screen.getByRole('button', { name: /^PDF 바꾸기/ })).toBeTruthy();
	});

	it('바꾸기도 같은 길이고 새 파일 정보로 바뀐다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'old.pdf', size_bytes: MB });
		api.uploadPdf.mockResolvedValue({ original_name: 'new.pdf', size_bytes: 2 * MB });
		const { container } = setup();
		await screen.findByText('old.pdf · 1.0MB');
		await choose(container, pdf(new File(['%PDF-'], 'new.pdf')));
		expect(await screen.findByText('new.pdf · 2.0MB')).toBeTruthy();
		expect(screen.queryByText(/old\.pdf/)).toBeNull();
	});

	it('형식·크기 오류는 서버 문구가 위험 알림으로 보이고 이전 PDF는 그대로다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'old.pdf', size_bytes: MB });
		api.uploadPdf.mockRejectedValue(new ApiError(422, 'PDF 파일만 올릴 수 있습니다(최대 30MB).'));
		const { container } = setup();
		await screen.findByText('old.pdf · 1.0MB');
		await choose(container, pdf(new File(['x'], 'a.txt')));
		expect((await screen.findByRole('alert')).textContent).toContain('PDF 파일만 올릴 수 있습니다(최대 30MB).');
		expect(screen.getByText('old.pdf · 1.0MB')).toBeTruthy();
	});

	it('네트워크 오류는 무엇이 잘못됐고 어떻게 하면 되는지 알려 준다', async () => {
		api.uploadPdf.mockRejectedValue(new TypeError('network'));
		const { container } = setup();
		await screen.findByText('아직 없음');
		await choose(container, pdf());
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toMatch(/올리지 못했습니다/);
		expect(alert.textContent).toMatch(/다시/);
	});

	it('올리는 동안에는 버튼이 꺼지고 같은 파일을 다시 골라도 한 번만 올라간다', async () => {
		let finish!: (v: unknown) => void;
		api.uploadPdf.mockReturnValue(new Promise((r) => (finish = r)));
		const { container } = setup();
		await screen.findByText('아직 없음');
		await choose(container, pdf());
		await choose(container, pdf());
		expect(api.uploadPdf).toHaveBeenCalledTimes(1);
		expect((screen.getByRole('button', { name: /^PDF 올리기/ }) as HTMLButtonElement).disabled).toBe(true);
		finish({ original_name: 'week03.pdf', size_bytes: 10 });
		await waitFor(() => expect((screen.getByRole('button', { name: /^PDF 바꾸기/ }) as HTMLButtonElement).disabled).toBe(false));
	});

	it('PDF 지우기: 지우면 "아직 없음"으로 돌아간다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: MB });
		api.removePdf.mockResolvedValue(undefined);
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: /^PDF 지우기/ }));
		expect(api.removePdf).toHaveBeenCalledWith(7, 3);
		expect(await screen.findByText('아직 없음')).toBeTruthy();
	});

	it('PDF 지우기가 실패하면 서버 안내를 보이고 파일은 그대로 보인다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: MB });
		api.removePdf.mockRejectedValue(new TypeError('network'));
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: /^PDF 지우기/ }));
		expect((await screen.findByRole('alert')).textContent).toMatch(/지우지 못했습니다/);
		expect(screen.getByText('week03.pdf · 1.0MB')).toBeTruthy();
	});

	it('다른 화면에서 이미 지웠으면(404) 지운 것으로 본다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: MB });
		api.removePdf.mockRejectedValue(new ApiError(404, '이 회차에 올린 PDF가 없습니다.'));
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: /^PDF 지우기/ }));
		expect(await screen.findByText('아직 없음')).toBeTruthy();
		expect(screen.queryByRole('alert')).toBeNull();
	});
});

describe('실패 뒤에도 알려진 상태는 유지', () => {
	it('올리기가 거절돼도 없던 PDF는 "아직 없음"으로 남는다', async () => {
		api.uploadPdf.mockRejectedValue(new ApiError(422, 'PDF 파일만 올릴 수 있습니다(최대 30MB).'));
		const { container } = setup();
		await screen.findByText('아직 없음');
		await choose(container, pdf(new File(['x'], 'a.txt')));
		await screen.findByRole('alert');
		expect(screen.getByText('아직 없음')).toBeTruthy();
	});
});

describe('접근성 (AC26)', () => {
	it('버튼 이름에 회차 이름이 붙어 여러 회차 중 어느 것인지 알 수 있다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: MB });
		setup();
		expect(await screen.findByRole('button', { name: 'PDF 바꾸기: 3주차 1회차' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'PDF 지우기: 3주차 1회차' })).toBeTruthy();
	});

	it('파일 칸은 화면 낭독기와 탭 순서에서 빠지고 버튼만 쓴다', async () => {
		const { container } = setup();
		await screen.findByText('아직 없음');
		const input = fileInput(container);
		expect(input.tabIndex).toBe(-1);
		expect(input.getAttribute('aria-hidden')).toBe('true');
	});

	it('올린 파일 정보는 상태 영역(role=status)에 있어 바뀌면 한 번 읽힌다', async () => {
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'week03.pdf', size_bytes: MB });
		setup();
		await screen.findByText('week03.pdf · 1.0MB');
		expect(screen.getAllByRole('status')).toHaveLength(1);
		expect(screen.getByRole('status').textContent).toContain('week03.pdf');
	});
});

describe('바뀜 알림 (002 AC51)', () => {
	it('올리기와 지우기에 성공하면 알리고, 실패하면 알리지 않는다', async () => {
		const onChanged = vi.fn();
		api.uploadPdf.mockRejectedValueOnce(new ApiError(422, '거절')).mockResolvedValue({ original_name: 'a.pdf', size_bytes: 1 });
		api.removePdf.mockResolvedValue(undefined);
		const { container } = setup({ onChanged });
		await screen.findByText('아직 없음');
		await choose(container, pdf());
		await screen.findByRole('alert');
		expect(onChanged).not.toHaveBeenCalled();
		await choose(container, pdf());
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
		await fireEvent.click(await screen.findByRole('button', { name: /^PDF 지우기/ }));
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
	});
});

describe('이미 지운 PDF 지우기 (002 AC51)', () => {
	it('404여도 알린다', async () => {
		const onChanged = vi.fn();
		api.fetchPdfInfo.mockResolvedValue({ original_name: 'a.pdf', size_bytes: 1 });
		api.removePdf.mockRejectedValue(new ApiError(404, '없음'));
		setup({ onChanged });
		await fireEvent.click(await screen.findByRole('button', { name: /^PDF 지우기/ }));
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
	});
});
