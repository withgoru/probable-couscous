<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import Icon, { type IconName } from '#lib/components/Icon.svelte';
	import { PRIVATE_TEXT, PUBLIC_TEXT } from '#lib/deckText.js';

	// 수업 전 회차의 준비 요약(002 AC51). 시작 확인 창(AC53)도 같이 쓴다. 따로 상태를 두지 않고 회차 목록의 값에서 만든다.
	// links=false면 줄이 링크가 아니다(확인 창 뒤 화면이 움직이지 않게).
	let { session, links = true }: { session: ClassSession; links?: boolean } = $props();

	type Row = { name: string; value: string; href: string; icon: IconName; missing?: boolean };

	const rows = $derived.by<Row[]>(() => {
		const { deck, pdf, quiz_count: quizzes = 0 } = session;
		const row = (name: string, href: string, value: string, missing = false): Row => ({
			name,
			href,
			value,
			missing,
			icon: missing ? 'warning-circle' : 'check'
		});
		const pdfLink = pdf && 'link_id' in pdf ? pdf : null;
		const pdfAsSlides = pdfLink?.as_slides === true;
		const pdfRange = pdfLink
			? pdfLink.last_page
				? `${pdfLink.first_page}~${pdfLink.last_page}쪽`
				: `${pdfLink.first_page}쪽~끝`
			: '';
		const pdfCount =
			pdfLink && pdfLink.last_page ? Math.max(1, pdfLink.last_page - pdfLink.first_page + 1) : pdfLink?.page_count ?? null;
		const pdfStatusBad = pdfLink ? pdfLink.status !== 'ready' : false;
		const pdfLabel = !pdfLink
			? '있음'
			: pdfStatusBad
				? pdfLink.status === 'pending'
					? `PDF · ${pdfLink.original_name} · 만드는 중`
					: `PDF · ${pdfLink.original_name} · 다시 확인 필요`
				: `PDF · ${pdfLink.original_name} · ${pdfRange}${pdfCount ? ` · ${pdfCount}쪽` : ''}`;

		const list = pdfAsSlides && pdfLink
			? [
					row('슬라이드 묶음', '#zone-pdf', 'PDF 슬라이드 사용 중', false),
					row('슬라이드 PDF', '#zone-pdf', pdfLabel, pdfStatusBad),
					row('퀴즈', '#quiz-heading', quizzes > 0 ? `${quizzes}개` : '없음', quizzes === 0),
					{
						name: '학생 공개',
						href: '#zone-pdf',
						value: pdfLink.public ? PUBLIC_TEXT : PRIVATE_TEXT,
						icon: (pdfLink.public ? 'eye' : 'eye-closed') as IconName
					}
				]
			: [
					!deck
						? row('슬라이드 묶음', '#deck-heading', '비어 있음', true)
						: !deck.available
							? row('슬라이드 묶음', '#deck-heading', '열 수 없음 · 다시 올려 주세요', true)
							: row('슬라이드 묶음', '#deck-heading', `올라가 있음 · ${deck.original_name} · 슬라이드 ${deck.slide_count}장`),
					row('슬라이드 PDF', '#zone-pdf', pdf ? '있음' : '비어 있음', !pdf),
					row('퀴즈', '#quiz-heading', quizzes > 0 ? `${quizzes}개` : '없음', quizzes === 0)
				];
		if (!pdfAsSlides && deck)
			list.push({
				name: '학생 공개',
				href: '#deck-public',
				value: deck.public ? PUBLIC_TEXT : PRIVATE_TEXT,
				icon: deck.public ? 'eye' : 'eye-closed'
			});
		return list;
	});
</script>

{#snippet content(row: Row)}
	<Icon name={row.icon} class="size-4 flex-none {row.missing ? 'text-warning-text' : 'text-muted-foreground'}" />
	<span class="w-28 flex-none text-muted-foreground">{row.name}</span>
	<span class="min-w-0 flex-1 break-words {row.missing ? 'font-semibold text-warning-text' : 'font-medium'}">{row.value}</span>
{/snippet}

<ul aria-label="준비 요약" class="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-sm">
	{#each rows as row (row.name)}
		<li>
			{#if links}
				<a
					href={row.href}
					class="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
					>{@render content(row)}</a
				>
			{:else}
				<div class="flex min-h-11 items-center gap-3 px-3 py-2">{@render content(row)}</div>
			{/if}
		</li>
	{/each}
</ul>
<p class="text-sm text-muted-foreground">수업을 시작하면 학생에게 열립니다. 공개한 슬라이드는 지금도 학생이 미리 볼 수 있습니다.</p>
