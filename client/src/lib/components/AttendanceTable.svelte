<script lang="ts">
	import { tick, untrack } from 'svelte';
	import {
		ApiError,
		changeAttendance,
		decideAttendanceRequest,
		fetchAttendanceTable,
		type AttendanceRequest,
		type AttendanceRow,
		type AttendanceStatus,
		type AttendanceTable
	} from '#lib/api.js';
	import { clockTime } from '#lib/time.js';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import Icon, { type IconName } from './Icon.svelte';

	// 관리 페이지의 회차별 출석 현황(003 AC20~AC23, AC25, T024).
	// 표: 학번, 이름, 상태(아이콘과 글), 출석 시각. 위에 "출석 N / M"과 전체·출석·결석 거르기가 있다.
	// 상태는 학생마다 직접 바꾼다(AC21). 코드로 출석한 학생을 결석으로 바꿀 때만 확인한다.
	// 대기 중인 수기 출석 요청도 여기서 승인·거절한다(끝난 회차도, AC20).
	// 관리 페이지에는 출석 실시간 알림이 오지 않는다. 바꾼 뒤, 회차 상태가 바뀔 때, **다시 불러오기**를 누를 때 새로 받고,
	// 수업이 진행 중인 동안은 10초마다 저절로 받는다(사용자 결정 2026-11-30). 저절로 받을 때는 초점과 안내를 건드리지 않는다.
	type Props = {
		classroomId: number;
		sessionId: number;
		/** 회차 상태(예정·진행 중·끝남). 바뀌면(다른 기기에서 수업을 시작함 등) 현황을 다시 받는다. */
		status?: string;
	};
	let { classroomId, sessionId, status }: Props = $props();

	type Filter = 'all' | 'present' | 'absent';
	type Notice = { title: string; hint?: string };
	/** 초점이 있던 곳. 그 행이나 요청이 사라지면 같은 자리의 다음 것으로 옮긴다(C14). */
	type FocusSpot = { kind: 'row' | 'request'; index: number } | null;

	const NETWORK_HINT = '네트워크 연결을 확인하고 다시 눌러 주세요.';
	const RETRY_HINT = '잠시 뒤 다시 눌러 주세요.';
	const STATUS: Record<AttendanceStatus, { label: string; icon: IconName; badge: string }> = {
		present: { label: '출석', icon: 'check', badge: 'badge-success' },
		manual: { label: '출석 (수기)', icon: 'check', badge: 'badge-info' },
		absent: { label: '결석', icon: 'xmark', badge: 'badge-secondary' }
	};
	const FILTERS: { value: Filter; label: string; empty: string }[] = [
		{ value: 'all', label: '전체', empty: '' },
		{ value: 'present', label: '출석', empty: '출석한 학생이 없습니다.' },
		{ value: 'absent', label: '결석', empty: '결석한 학생이 없습니다.' }
	];

	let table = $state<AttendanceTable | null>(null);
	let loadError = $state<Notice | null>(null);
	let filter = $state<Filter>('all');
	let busy = $state<Set<string>>(new Set()); // `s<명단 번호>`(바꾸기), `r<요청 번호>`(승인·거절)
	let notice = $state<Notice | null>(null);
	let confirming = $state<{ row: AttendanceRow; opener: HTMLElement; spot: FocusSpot } | null>(null);
	let tableRegion = $state<HTMLElement | null>(null);
	let reloadButton = $state<HTMLButtonElement | null>(null);
	let requestList = $state<HTMLElement | null>(null);
	let loadSeq = 0;

	const isPresent = (s: AttendanceStatus) => s !== 'absent';
	// 학번 순(숫자로 읽을 수 있으면 숫자 순). 서버는 명단 순서로 준다
	const students = $derived(
		table?.started
			? [...table.students].sort((a, b) => a.student_no.localeCompare(b.student_no, 'ko', { numeric: true }))
			: []
	);
	const counts = $derived({
		all: students.length,
		present: students.filter((s) => isPresent(s.status)).length,
		absent: students.filter((s) => !isPresent(s.status)).length
	});
	const shown = $derived(
		filter === 'all' ? students : students.filter((s) => isPresent(s.status) === (filter === 'present'))
	);

	/** 서버 오류(5xx)만 다시 눌러 볼 만하다. 403·404·409·422는 다시 눌러도 같다. */
	function apiNotice(e: ApiError): Notice {
		return e.status >= 500 ? { title: e.message, hint: RETRY_HINT } : { title: e.message };
	}

	async function load() {
		const seq = ++loadSeq;
		try {
			const next = await fetchAttendanceTable(classroomId, sessionId);
			if (seq !== loadSeq) return; // 늦게 온 이전 응답은 버린다
			table = next;
			loadError = null;
		} catch (e) {
			// 받아 둔 표가 있으면 그대로 두고 실패만 알린다
			if (seq !== loadSeq) return;
			loadError =
				e instanceof ApiError
					? apiNotice(e)
					: { title: '출석 현황을 불러오지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 불러오기를 눌러 주세요.' };
		}
	}
	void load();

	// 회차 상태가 바뀌면(예정 → 진행 중 → 끝남) 다시 받는다. 처음 값은 위에서 받았다
	let lastStatus = untrack(() => status);
	$effect(() => {
		const now = status;
		untrack(() => {
			if (now === lastStatus) return;
			lastStatus = now;
			void load();
		});
	});

	// 진행 중인 회차는 10초마다 다시 받는다. 탭이 가려져 있으면 건너뛴다
	const POLL_MS = 10_000;
	$effect(() => {
		if (status !== 'live') return;
		const timer = setInterval(() => {
			if (!document.hidden) void load();
		}, POLL_MS);
		return () => clearInterval(timer);
	});

	function setBusy(key: string, on: boolean) {
		const next = new Set(busy);
		if (on) next.add(key);
		else next.delete(key);
		busy = next;
	}

	/** 지금 초점이 표의 몇 번째 행이나 몇 번째 요청 안에 있는지. */
	function focusSpot(): FocusSpot {
		const active = document.activeElement;
		const item = active?.closest<HTMLElement>('[data-spot]');
		if (!item) return null;
		const kind = item.dataset.spot as 'row' | 'request';
		const all = [...(item.parentElement?.querySelectorAll<HTMLElement>(`:scope > [data-spot="${kind}"]`) ?? [])];
		return { kind, index: all.indexOf(item) };
	}

	/** 다시 받은 뒤, 초점이 있던 행이나 요청이 사라졌으면 같은 자리의 다음 버튼으로, 없으면 표나 다시 불러오기로 옮긴다. */
	async function reload(spot: FocusSpot = null) {
		await load();
		await tick();
		const active = document.activeElement;
		if (active && active !== document.body && active.isConnected) return;
		if (!spot) return;
		const selector = spot.kind === 'row' ? 'tbody [data-change]' : '[data-approve]';
		const scope = spot.kind === 'row' ? tableRegion : requestList;
		const buttons = [...(scope?.querySelectorAll<HTMLElement>(selector) ?? [])];
		const target = buttons[Math.min(spot.index, buttons.length - 1)];
		(target ?? (spot.kind === 'row' ? tableRegion : null) ?? reloadButton)?.focus();
	}

	/** 사용자가 누른 다시 불러오기: 지난 안내를 지우고 지금 현황을 받는다. */
	function refresh() {
		notice = null;
		void reload();
	}

	/** 바꾼다. 실패하면 알릴 내용을 돌려준다. 서버가 거절했으면(명단에서 빠짐 등) 현황을 다시 받는다. */
	async function change(row: AttendanceRow, to: 'present' | 'absent', spot: FocusSpot): Promise<Notice | null> {
		const key = `s${row.roster_entry_id}`;
		setBusy(key, true);
		try {
			const view = await changeAttendance(classroomId, sessionId, row.roster_entry_id, to);
			// 다시 받기 전에 이 행부터 바꾼다(다른 바꾸기의 다시 받기가 늦어도 버튼이 예전 상태로 보이지 않게)
			if (table?.started) {
				const students = table.students.map((s) => (s.roster_entry_id === row.roster_entry_id ? { ...s, status: view.status, at: view.at, source: view.source } : s));
				table = { ...table, students };
			}
			await reload(spot);
			return null;
		} catch (e) {
			if (e instanceof ApiError && (e.status === 404 || e.status === 409)) void reload(spot);
			if (e instanceof ApiError) return apiNotice(e);
			return { title: `${row.name} 학생의 출석을 바꾸지 못했습니다.`, hint: NETWORK_HINT };
		} finally {
			setBusy(key, false);
		}
	}

	async function press(row: AttendanceRow, opener: HTMLElement) {
		if (busy.has(`s${row.roster_entry_id}`)) return;
		const spot = focusSpot();
		notice = null;
		if (row.status === 'absent') {
			notice = await change(row, 'present', spot);
		} else if (row.source === 'code') {
			confirming = { row, opener, spot }; // AC21: 코드 출석을 결석으로 바꿀 때만 확인한다
		} else {
			notice = await change(row, 'absent', spot);
		}
	}

	async function closeConfirm() {
		const c = confirming;
		confirming = null;
		await tick();
		if (c?.opener.isConnected) c.opener.focus();
		else if (c) {
			// 거르기 때문에 그 행이 사라졌다
			const buttons = [...(tableRegion?.querySelectorAll<HTMLElement>('tbody [data-change]') ?? [])];
			const index = c.spot?.index ?? 0;
			(buttons[Math.min(index, buttons.length - 1)] ?? tableRegion ?? reloadButton)?.focus();
		}
	}

	async function decide(request: AttendanceRequest, decision: 'approve' | 'reject') {
		const key = `r${request.id}`;
		if (busy.has(key)) return;
		const spot = focusSpot();
		setBusy(key, true);
		notice = null;
		try {
			await decideAttendanceRequest(classroomId, request.id, decision);
			await reload(spot);
		} catch (e) {
			if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
				// 이미 처리했거나(다른 화면에서) 명단에서 빠졌다. 지금 현황을 다시 받는다
				notice = { title: e.message };
				void reload(spot);
			} else if (e instanceof ApiError) {
				notice = apiNotice(e);
			} else {
				notice = { title: `${request.name} 학생의 요청을 처리하지 못했습니다.`, hint: NETWORK_HINT };
			}
		} finally {
			setBusy(key, false);
		}
	}
</script>

<section class="card gap-3 py-5" aria-labelledby="attendance-table-title">
	<div class="card-header flex-row flex-wrap items-center justify-between gap-3">
		<div class="flex flex-col gap-1">
			<h2 id="attendance-table-title" class="card-title">출석 현황</h2>
			{#if table?.started}
				<p class="text-sm font-medium tabular-nums">출석 {table.present} / {table.roster}</p>
			{/if}
		</div>
		<button type="button" class="btn btn-outline" bind:this={reloadButton} onclick={refresh}>
			<Icon name="refresh" class="size-4" />다시 불러오기
		</button>
	</div>
	<div class="card-content flex flex-col gap-3">
		<!-- 자리는 늘 두고 글만 넣는다(화면 낭독기가 바뀐 글을 읽는다) -->
		<div role="status" class="text-sm">
			{#if notice}
				<p class="flex flex-wrap items-center gap-1">
					<Icon name="warning-circle" class="size-4 text-destructive-strong" />
					<span class="text-destructive-strong">{notice.title}</span>
					{#if notice.hint}<span class="text-muted-foreground">{notice.hint}</span>{/if}
				</p>
			{:else if loadError}
				<p class="flex flex-wrap items-center gap-1">
					<Icon name="warning-circle" class="size-4 text-destructive-strong" />
					<span class="text-destructive-strong">{loadError.title}</span>
					{#if loadError.hint}<span class="text-muted-foreground">{loadError.hint}</span>{/if}
				</p>
			{/if}
		</div>

		{#if table === null}
			{#if !loadError}<p class="text-sm text-muted-foreground">출석 현황을 불러오는 중…</p>{/if}
		{:else if !table.started}
			<p class="text-sm text-muted-foreground">아직 수업하지 않은 회차입니다.</p>
		{:else}
			{#if table.requests.length > 0}
				<div class="flex flex-col gap-2 rounded-md border border-border p-3">
					<h3 class="font-semibold">
						대기 중인 수기 출석 요청 {table.requests.length}
					</h3>
					<ul aria-label="대기 중인 수기 출석 요청" class="flex flex-col divide-y divide-border" bind:this={requestList}>
						{#each table.requests as request (request.id)}
							{@const deciding = busy.has(`r${request.id}`)}
							<li class="flex flex-wrap items-start justify-between gap-3 py-3" data-spot="request">
								<div class="flex min-w-0 flex-col gap-1">
									<p class="flex flex-wrap items-baseline gap-2">
										<span class="font-semibold">{request.name}</span>
										<span class="text-sm text-muted-foreground tabular-nums">{request.student_no}</span>
										<time class="text-sm text-muted-foreground" datetime={request.created_at}>
											{clockTime(request.created_at)}
										</time>
									</p>
									<p class="break-words whitespace-pre-line">{request.reason}</p>
								</div>
								<div class="flex gap-2">
									<button
										type="button"
										class="btn btn-default aria-disabled:opacity-50"
										data-approve
										aria-label="승인: {request.name}"
										aria-disabled={deciding}
										onclick={() => decide(request, 'approve')}
									>
										승인
									</button>
									<button
										type="button"
										class="btn btn-outline aria-disabled:opacity-50"
										aria-label="거절: {request.name}"
										aria-disabled={deciding}
										onclick={() => decide(request, 'reject')}
									>
										거절
									</button>
								</div>
							</li>
						{/each}
					</ul>
				</div>
			{/if}

			{#if table.roster === 0}
				<p class="text-sm text-muted-foreground">명단에 학생이 없습니다. 명단을 먼저 넣어 주세요.</p>
			{:else}
				<div role="group" aria-label="상태로 거르기" class="flex flex-wrap gap-2">
					{#each FILTERS as f (f.value)}
						<button
							type="button"
							class="btn {filter === f.value ? 'btn-default' : 'btn-outline'}"
							aria-pressed={filter === f.value}
							onclick={() => (filter = f.value)}
						>
							{f.label} <span class="tabular-nums">{counts[f.value]}</span>
						</button>
					{/each}
				</div>
				<!-- 좁은 화면에서는 표만 가로로 스크롤한다. 키보드로 스크롤하려면 이 영역이 초점을 받아야 한다(WCAG 2.1.1) -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					bind:this={tableRegion}
					role="region"
					aria-label="출석 현황 표"
					tabindex="0"
					class="overflow-x-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
				>
					<table aria-label="출석 현황" class="w-full min-w-[36rem] text-left text-sm">
						<thead class="border-b text-muted-foreground">
							<tr>
								<th scope="col" class="px-3 py-2 font-medium">학번</th>
								<th scope="col" class="px-3 py-2 font-medium">이름</th>
								<th scope="col" class="px-3 py-2 font-medium">상태</th>
								<th scope="col" class="px-3 py-2 font-medium">출석 시각</th>
								<th scope="col" class="px-3 py-2 font-medium">바꾸기</th>
							</tr>
						</thead>
						<tbody>
							{#each shown as row (row.roster_entry_id)}
								{@const s = STATUS[row.status]}
								{@const target = row.status === 'absent' ? '출석' : '결석'}
								<tr class="border-b last:border-0" data-spot="row">
									<td class="px-3 py-2 tabular-nums">{row.student_no}</td>
									<td class="px-3 py-2">{row.name}</td>
									<!-- 상태는 색만이 아니라 아이콘과 글로 전달한다(C14) -->
									<td class="px-3 py-2"><span class="badge {s.badge}"><Icon name={s.icon} />{s.label}</span></td>
									<td class="px-3 py-2 tabular-nums">
										{#if row.at}<time datetime={row.at}>{clockTime(row.at)}</time>{:else}—{/if}
									</td>
									<td class="px-3 py-1">
										<button
											type="button"
											class="btn btn-outline aria-disabled:opacity-50"
											data-change
											aria-label="{target}으로 바꾸기: {row.name}"
											aria-disabled={busy.has(`s${row.roster_entry_id}`)}
											onclick={(ev) => press(row, ev.currentTarget)}
										>
											{target}으로 바꾸기
										</button>
									</td>
								</tr>
							{:else}
								<tr>
									<td colspan="5" class="px-3 py-4 text-muted-foreground">
										{FILTERS.find((f) => f.value === filter)?.empty}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		{/if}
	</div>
	{#if confirming}
		{@const c = confirming}
		{#key c.row.roster_entry_id}
			<ConfirmDialog
				title="코드로 출석한 학생입니다. 결석으로 바꿀까요?"
				description="{c.row.student_no} {c.row.name}. 나중에 다시 출석으로 바꾸면 출석 (수기)가 됩니다."
				confirmLabel="결석으로 바꾸기"
				busyLabel="바꾸는 중…"
				onConfirm={() => change(c.row, 'absent', c.spot)}
				onDone={closeConfirm}
				onCancel={closeConfirm}
			/>
		{/key}
	{/if}
</section>
