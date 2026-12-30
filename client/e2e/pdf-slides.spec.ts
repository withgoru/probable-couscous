import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { controlSockets } from './class-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';
import { blockExternal, connectRepo, LAPTOP, loginProfessor, makePdf, newSession, pdfText, PHONE, shown } from './pdf-helpers';

// 011 T021: PDF 수업 슬라이드 전체 흐름 한 줄기(실제 서버·DB·브라우저, 외부 요청 차단).
// 올리기 → 회차 연결(2~4쪽) → 미리 보기 → 수업(교수·학생·프로젝터) → 재접속 → 공개(범위 밖 없음) → 자료 포함·제외 복제.
const NOTES_NOTICE = 'PDF는 발표자 노트가 포함되어 있는지 자동으로 확인할 수 없습니다. 수업 전에 직접 확인해 주세요.';
const MARKS = ['PAGE-1', 'PAGE-2', 'PAGE-3', 'PAGE-4', 'PAGE-5'];
const SECOND = { timeout: 1_000 }; // AC13 "1초 안에"

/** 화면이 그 쪽을 다 그려 넘길 수 있게 된 뒤에 누른다. */
async function press(page: Page, name: string) {
	const button = page.getByRole('button', { name, exact: true });
	await expect(button).toHaveAttribute('aria-disabled', 'false');
	await button.click();
}

test('올리기 → 연결 → 미리 보기 → 수업 동기화 → 재접속 → 공개 → 자료 포함·제외 복제, 외부 요청 0건', async ({ browser }) => {
	test.setTimeout(240_000);
	const kim = student('pdfflow', '김철수', '20240001');
	const room = await classroomWith([kim], `PDF 흐름 ${Date.now()}`);
	const sid = await newSession(room, '1주차');
	const sbase = `/api/classrooms/${room.id}/sessions/${sid}`;

	const external: string[] = [];
	const contexts: BrowserContext[] = [];
	const open = async (viewport: { width: number; height: number }) => {
		const context = await browser.newContext({ viewport });
		contexts.push(context);
		await blockExternal(context, external);
		return context;
	};

	try {
		// 1. 강좌 PDF 올리기(AC1, AC2)
		const desk = await open(LAPTOP);
		const teacher = await desk.newPage();
		await loginProfessor(teacher);
		await openCourse(teacher, room.id, 'sessions');
		const materials = teacher.getByRole('region', { name: '강좌 PDF 자료' });
		await expect(materials).toContainText('PDF로 내보낸 뒤 올려 주세요.');
		await expect(materials).toContainText('가로(16:9) 슬라이드를 권장합니다. 세로 문서는 작게 보입니다.');
		const chooser = teacher.waitForEvent('filechooser');
		await materials.getByRole('button', { name: 'PDF 올리기' }).click();
		await (await chooser).setFiles({ name: 'week1.pdf', mimeType: 'application/pdf', buffer: makePdf(MARKS) });
		const uploaded = materials.getByRole('listitem').filter({ hasText: 'week1.pdf' });
		await expect(uploaded).toContainText('5쪽');
		await expect(uploaded).toContainText('준비됨');

		// 2. 회차에 2~4쪽을 수업 슬라이드로 연결(AC7)
		await teacher.goto(`/courses/${room.id}/sessions/${sid}`);
		await noTransitions(teacher);
		await teacher.getByLabel('강좌 PDF').selectOption({ label: 'week1.pdf (5쪽)' });
		await teacher.getByLabel('시작 쪽').fill('2');
		await teacher.getByLabel(/^끝 쪽/).fill('4');
		await teacher.getByRole('radio', { name: '수업 슬라이드로 사용' }).check();
		await teacher.getByRole('button', { name: 'PDF 연결', exact: true }).click();
		await expect(teacher.getByRole('status').filter({ hasText: 'PDF 연결을 저장했습니다.' })).toBeVisible();

		// 3. 수업 전 미리 보기: 범위의 첫 쪽부터 끝 쪽까지만(AC9)
		await teacher.getByRole('button', { name: '미리 보기: 1주차' }).click();
		await expect(teacher.getByText(NOTES_NOTICE)).toBeVisible();
		const preview = teacher.getByTitle('PDF 미리 보기: week1.pdf').contentFrame();
		await expect(preview.locator('.textLayer')).toHaveText('PAGE-2');
		await expect(preview.getByText('1 / 3쪽', { exact: true })).toBeVisible();
		for (const mark of ['PAGE-3', 'PAGE-4']) {
			await preview.getByRole('button', { name: '다음' }).click();
			await expect(preview.locator('.textLayer')).toHaveText(mark);
		}
		await expect(preview.getByRole('button', { name: '다음' })).toBeDisabled();

		// 4. 학생이 먼저 들어와 기다리고, 교수가 수업을 시작한다
		const phone = await (await open(PHONE)).newPage();
		const sockets = await controlSockets(phone);
		await requestCode(phone, room.token, kim.email);
		await typeCode(phone, await lastCode(kim.email));
		await phone.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(phone.getByText('지금 진행 중인 수업이 없습니다.', { exact: false })).toBeVisible();

		await teacher.getByRole('button', { name: '수업 시작' }).click();
		await teacher.getByRole('alertdialog').getByRole('button', { name: '수업 시작' }).click();
		await expect(teacher).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
		await noTransitions(teacher);
		await skipAttendance(room.api, room.id, sid);
		const popup = desk.waitForEvent('page');
		await teacher.getByRole('button', { name: '프로젝터 화면 열기' }).click();
		const projector = await popup;

		await expect(shown(teacher, '현재 슬라이드')).toHaveText('PAGE-2');
		await expect(shown(projector, '슬라이드')).toHaveText('PAGE-2');
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-2');
		await expect(shown(teacher, '다음 슬라이드 미리보기')).toHaveText('PAGE-3');
		await expect(teacher.getByText('PDF 슬라이드에는 발표자 노트가 없습니다.')).toBeVisible();
		// 프로젝터에는 쪽만 있고, 비공개라 학생은 따라가기만 한다(AC14)
		await expect(projector.getByRole('button', { name: /^(이전|다음)$/ })).toHaveCount(0);
		await expect(projector.getByTitle('슬라이드').contentFrame().getByRole('navigation')).toHaveCount(0);
		await expect(phone.getByRole('button', { name: '다음' })).toHaveCount(0);

		// 넘기면 1초 안에 같은 쪽(AC13)
		await press(teacher, '다음');
		await Promise.all([
			expect(shown(projector, '슬라이드')).toHaveText('PAGE-3', SECOND),
			expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-3', SECOND)
		]);

		// 5. 학생 연결이 끊긴 동안 넘긴 쪽으로 돌아온다. 새로 고쳐도 같다(AC16)
		await sockets.drop();
		await expect(phone.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeVisible();
		await press(teacher, '다음');
		await expect(shown(projector, '슬라이드')).toHaveText('PAGE-4');
		await sockets.restore();
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-4', { timeout: 20_000 });
		await projector.reload();
		await expect(shown(projector, '슬라이드')).toHaveText('PAGE-4');
		await phone.reload();
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-4');
		await expect(teacher.getByRole('button', { name: '다음', exact: true })).toBeDisabled(); // 범위의 끝

		// 수업 중에 공개하면 학생이 직접 넘겨 보고 교수 화면으로 돌아온다(AC14)
		const settings = await desk.newPage();
		await settings.goto(`/courses/${room.id}/sessions/${sid}`);
		await expect(settings.getByText('수업 중에는 슬라이드를 바꿀 수 없습니다.').first()).toBeVisible();
		await settings.getByRole('switch', { name: '학생에게 공개' }).click();
		await expect(settings.getByRole('status').filter({ hasText: '학생에게 공개했습니다.' })).toBeVisible();
		await settings.close();
		await press(phone, '이전');
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-3');
		await expect(shown(projector, '슬라이드')).toHaveText('PAGE-4'); // 학생이 넘겨도 수업 위치는 그대로
		await phone.getByRole('button', { name: '교수 화면으로' }).click();
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-4');

		await teacher.getByRole('button', { name: '수업 종료' }).click();
		await teacher.getByRole('alertdialog').getByRole('button', { name: '수업 종료' }).click();
		await expect(teacher).toHaveURL(new RegExp(`/courses/${room.id}/sessions/${sid}$`));
		await expect(shown(phone, '다시 보는 슬라이드')).toHaveText('PAGE-4'); // 공개 PDF는 다시 본다
		await projector.close();

		// 6. 공개: 확인 상자 없이는 못 누르고, 올라간 파일은 미리 본 회차 PDF 그대로다(AC17~AC19)
		const sliced = await (await room.api.get(`${sbase}/pdf`)).body();
		await connectRepo(teacher, room.id);
	// 가짜 저장소는 spec 전체가 함께 쓰므로 이번 공개로 새로 생긴 경로만 센다.
	const before = Object.keys(((await (await room.api.get('/api/test/github')).json()) as { head_files: Record<string, string> }).head_files);
		const card = teacher.getByRole('region', { name: '수업 후 공개' });
		await card.getByRole('listitem').filter({ hasText: '1주차' }).getByRole('button', { name: /^공개: / }).click();
		await expect(teacher.getByText('슬라이드 PDF · 2~4쪽', { exact: false })).toBeVisible();
		await teacher.getByRole('checkbox', { name: /week1\.pdf/ }).check();
		await teacher.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }).check();
		await expect(teacher.getByRole('button', { name: '공개하기' })).toBeDisabled();
		await teacher.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' }).check();
		await teacher.getByRole('button', { name: '공개하기' }).click();
		await expect(teacher.getByRole('status')).toContainText('공개했습니다.', { timeout: 60_000 });

		const repo = (await (await room.api.get('/api/test/github')).json()) as {
			head_files: Record<string, string>;
			blobs: string[];
			violations: string[];
		};
		expect(repo.violations).toEqual([]);
		const published = Object.entries(repo.head_files)
			.filter(([path]) => path.endsWith('.pdf') && !before.includes(path))
			.map(([, b64]) => Buffer.from(b64, 'base64'))
			.filter((bytes) => bytes.equals(sliced));
		expect(published, '미리 본 회차 PDF와 같은 바이트가 올라간다').toHaveLength(1);
		const text = pdfText(published[0]);
		for (const inside of ['PAGE-2', 'PAGE-3', 'PAGE-4']) expect(text).toContain(inside);
		// 저장소에 올라간 어떤 덩어리에도 범위 밖 쪽이 없다(C3)
		for (const blob of repo.blobs) {
			const content = pdfText(Buffer.from(blob, 'base64'));
			for (const outside of ['PAGE-1', 'PAGE-5']) expect(content.includes(outside), `${outside}가 올라갔다`).toBe(false);
		}

		// 7. 분반 만들기: 고르기 전에는 만들 수 없고, 자료 포함·제외(AC25)
		for (const include of [true, false]) {
			const name = `복제 ${include ? '포함' : '제외'} ${Date.now()}`;
			await openCourse(teacher, room.id, 'settings');
			await teacher.getByRole('button', { name: '분반 만들기' }).click();
			await teacher.getByLabel('강좌 이름').fill(name);
			const make = teacher.getByRole('button', { name: '만들기', exact: true });
			await expect(make).toBeDisabled();
			await teacher.getByRole('radio', { name: include ? /^자료 포함/ : /^자료 제외/ }).check();
			const created = teacher.waitForResponse((r) => r.url().endsWith(`/api/classrooms/${room.id}/clone`));
			await make.click();
			const response = await created;
			expect(response.status()).toBeLessThan(300);
			const copy = (await response.json()) as { id: number };

			const pdfs = (await (await room.api.get(`/api/classrooms/${copy.id}/pdfs`)).json()) as { items: { original_name: string }[] };
			const sessions = (await (await room.api.get(`/api/classrooms/${copy.id}/sessions`)).json()) as {
				items: { id: number; title: string; pdf: null | { link_id: number; first_page: number; last_page: number; as_slides: boolean; public: boolean } }[];
			};
			expect(sessions.items.map((s) => s.title)).toEqual(['1주차']);
			if (!include) {
				expect(pdfs.items).toEqual([]);
				expect(sessions.items[0].pdf).toBeNull();
				continue;
			}
			expect(pdfs.items.map((p) => p.original_name)).toEqual(['week1.pdf']);
			expect(sessions.items[0].pdf).toMatchObject({ first_page: 2, last_page: 4, as_slides: true, public: false });
			const own = await room.api.get(`/api/class/${copy.id}/sessions/${sessions.items[0].id}/slides/${sessions.items[0].pdf!.link_id}.pdf`);
			expect(own.status()).toBe(200);
			expect(pdfText(await own.body())).toContain('PAGE-2');
		}

		expect(external, '우리 서버 밖으로 나간 요청').toEqual([]);
	} finally {
		await Promise.all(contexts.map((c) => c.close()));
	}
});
