import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { lastCode, newCode, typeCode } from './helpers';

let seq = 0;
/** 이 실행에서 처음 쓰는 조교 이메일(메일함을 테스트끼리 같이 쓰므로 겹치지 않게). */
export const taEmail = (prefix: string) => `${prefix}${++seq}-${Date.now()}@e2e-ta.kr`;

type Room = { id: number; api: APIRequestContext };

/** 조교를 등록하고 입장 링크 토큰을 돌려준다(교수 API). */
export async function addAssistant(room: Room, name: string, email: string) {
	const added = await room.api.post(`/api/classrooms/${room.id}/assistants`, { data: { name, email } });
	expect(added.status(), await added.text()).toBe(201);
	const assistant = (await added.json()) as { id: number };
	const link = (await (await room.api.post(`/api/classrooms/${room.id}/assistants/invite/regenerate`)).json()) as { token: string };
	return { id: assistant.id, token: link.token };
}

/**
 * 실제 입장 화면으로 들어간다: 링크 → 이메일 → 코드 → 조교 화면(/assistant/{강좌}).
 * 같은 이메일로 이미 코드를 받은 적이 있으면(학생 입장 등) `previousCode`를 주어 새 코드가 올 때까지 기다린다.
 */
export async function enterAsAssistant(page: Page, roomId: number, token: string, email: string, previousCode?: string) {
	await page.goto(`/assistant/join/${token}`);
	await page.getByLabel('이메일').fill(email);
	await page.getByLabel('이메일').press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: '메일로 받은 코드' })).toBeVisible();
	await typeCode(page, previousCode ? await newCode(email, previousCode) : await lastCode(email));
	await expect(page).toHaveURL(new RegExp(`/assistant/${roomId}(/live)?$`));
}

/** 이 화면이 받은 응답 중 거절(401·403)을 모은다(plan 위험 8: 조교 화면의 네트워크 응답 중 403이 0건이어야 한다). */
export function watchDenied(page: Page) {
	const denied: string[] = [];
	const onResponse = (r: { status(): number; url(): string; request(): { method(): string } }) => {
		if (r.status() === 401 || r.status() === 403) denied.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
	};
	page.on('response', onResponse);
	return { denied, stop: () => page.off('response', onResponse) };
}
