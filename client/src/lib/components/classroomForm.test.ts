// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ClassroomForm from './ClassroomForm.svelte';

describe('ClassroomForm (011 T015)', () => {
	afterEach(cleanup);
	it('keeps new classroom form unchanged when requireMaterials is false', async () => {
		const save = vi.fn().mockResolvedValue({ id: 1, name: '새 강좌', section_name: null, status: 'active' });
		render(ClassroomForm, {
			title: '새 강좌 만들기',
			description: '설명',
			save,
			onCreated: vi.fn(),
			onCancel: vi.fn()
		});

		expect(screen.queryByRole('radio')).toBeNull();
		await fireEvent.input(screen.getByLabelText('강좌 이름'), { target: { value: '새 강좌' } });
		const submit = screen.getByRole('button', { name: '만들기' }) as HTMLButtonElement;
		expect(submit.disabled).toBe(false);
		await fireEvent.click(submit);

		await waitFor(() => expect(save).toHaveBeenCalledWith({ name: '새 강좌', section_name: null }));
	});

	it('requires choosing materials option for clone mode with no preselection', async () => {
		const save = vi.fn().mockResolvedValue({ id: 2, name: '복제 강좌', section_name: '2분반', status: 'active' });
		render(ClassroomForm, {
			title: '분반 만들기',
			description: '설명',
			initialName: '복제 강좌',
			initialSection: '2분반',
			requireMaterials: true,
			save,
			onCreated: vi.fn(),
			onCancel: vi.fn()
		});

		const exclude = screen.getByRole('radio', { name: '자료 제외(템플릿만)' }) as HTMLInputElement;
		const include = screen.getByRole('radio', { name: '자료 포함(전체 복사한 뒤 수정)' }) as HTMLInputElement;
		expect(exclude.checked).toBe(false);
		expect(include.checked).toBe(false);

		const submit = screen.getByRole('button', { name: '만들기' }) as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		expect(screen.getByText('복제할 자료 포함 여부를 골라 주세요.')).toBeTruthy();

		await fireEvent.click(exclude);
		expect(submit.disabled).toBe(false);
		await fireEvent.click(submit);

		await waitFor(() =>
			expect(save).toHaveBeenCalledWith({ name: '복제 강좌', section_name: '2분반', materials: 'exclude' })
		);
	});
});
