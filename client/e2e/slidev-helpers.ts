import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { openCourse } from './helpers';
import { BASE } from './pdf-helpers';

// 012 T013: 소스 저장소 E2E 두 파일이 함께 쓰는 준비. GitHub와 산출물 저장소는 e2e/server.py의 가짜다.
export type Source = { key: string; title: string; variant?: 'v1' | 'v2' | 'notes' };

const post = async (api: APIRequestContext, url: string, data: unknown) => {
	const res = await api.post(url, { data, headers: { Origin: BASE } });
	expect(res.status(), await res.text()).toBe(200);
};
export const publishArtifact = (api: APIRequestContext, sessions: Source[]) => post(api, '/api/test/github/source-artifact', { sessions });
export const sourceSettings = (api: APIRequestContext, data: { actions?: boolean; second_repo?: boolean }) =>
	post(api, '/api/test/github/source-settings', data);

export const card = (page: Page) => page.getByRole('region', { name: 'Slidev 소스 저장소' });

/**
 * GitHub 설치·인증 화면에서 돌아오는 것을 흉내 낸다(publish-flow.spec.ts와 같다). 연결 링크가 가리키는 주소를 실제 서버가 받아
 * 상태 값과 쿠키를 만들고, 브라우저는 곧바로 콜백 주소로 간다. 링크를 누르기(키보드 포함) 전에 부른다.
 */
export async function fakeGithubReturn(page: Page) {
	await page.route('**/slidev-source/github/install', async (route) => {
		const started = await page.request.get(route.request().url(), { maxRedirects: 0 });
		expect(started.status()).toBe(302);
		const state = new URL(started.headers()['location']).searchParams.get('state');
		const { code } = await (await page.request.post('/api/test/github/oauth-code', { headers: { Origin: BASE } })).json();
		await route.fulfill({ status: 302, headers: { location: `${BASE}/api/publish/github/setup?state=${state}&code=${code}` } });
	});
}

/** 저장소가 하나일 때: 연결 버튼을 누르면 고르지 않고 바로 연결된다. */
export async function connectSource(page: Page, roomId: number) {
	await fakeGithubReturn(page);
	await openCourse(page, roomId, 'settings');
	await card(page).getByRole('link', { name: '소스 저장소 연결' }).click();
	await expect(card(page).getByText('연결됨', { exact: true })).toBeVisible();
}
