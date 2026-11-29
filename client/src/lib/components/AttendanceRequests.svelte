<script lang="ts">
	import { tick } from 'svelte';
	import {
		ApiError,
		decideAttendanceRequest,
		fetchAttendanceRequests,
		type AttendanceRequest
	} from '#lib/api.js';
	import { clockTime } from '#lib/time.js';
	import Icon from './Icon.svelte';

	// 교수 수업 화면의 "수기 출석 요청 N"(003 AC18, AC19, T018). 펼치면 요청마다 학번·이름·사유·시각과 승인·거절이 있다.
	// 수(N)는 서버의 출석 수 알림(`attendance.tally`의 pending)으로 1초 안에 바뀐다. 펼친 동안 수가 바뀌면 목록을 다시 받는다.
	// 학번과 이름은 교수 화면에만 있다(프로젝터와 학생 화면에는 오지 않는다, C7·AC27).
	// 접혀 있을 때는 슬라이드를 밀어내지 않게 한 줄로만 보인다.
	type Props = {
		classroomId: number;
		sessionId: number;
		/** 대기 중인 요청 수(`live.attendance.pending`). 아직 모르면 null. */
		pending: number | null;
		/** 이미 처리됐거나 사라진 요청을 만났다. 수업 상태(수)를 다시 받는다. */
		onStale: () => void;
	};
	let { classroomId, sessionId, pending, onStale }: Props = $props();

	const NETWORK_HINT = '네트워크 연결을 확인하고 다시 눌러 주세요.';
	const RETRY_HINT = '잠시 뒤 다시 눌러 주세요.';

	let expanded = $state(false);
	let requests = $state<AttendanceRequest[] | null>(null);
	let loadFailed = $state(false);
	let deciding = $state<Set<number>>(new Set());
	let notice = $state<{ title: string; hint?: string } | null>(null);
	let toggleButton = $state<HTMLButtonElement | null>(null);
	let listElement = $state<HTMLUListElement | null>(null);
	let loadSeq = 0;
	// 처리가 끝난(또는 이미 처리된) 요청. 처리는 되돌리지 않으므로, 그 전에 시작한 목록 받기가 늦게 와도 다시 보이지 않게 한다
	const decided = new Set<number>();

	async function load() {
		const seq = ++loadSeq;
		loadFailed = false;
		try {
			const list = await fetchAttendanceRequests(classroomId, sessionId);
			if (seq === loadSeq && expanded) requests = list.filter((r) => !decided.has(r.id));
		} catch {
			// 받아 둔 목록이 있으면 그대로 두고 실패만 알린다(쓸 수 있는 목록을 지우지 않는다)
			if (seq === loadSeq && expanded) loadFailed = true;
		}
	}

	function toggle() {
		expanded = !expanded;
		if (expanded) void load();
		else {
			loadSeq += 1; // 접은 뒤에 온 응답은 버린다
			requests = null;
			loadFailed = false;
			notice = null;
		}
	}

	// 펼친 동안 대기 요청 수가 바뀌면(새 요청, 다른 화면의 처리) 목록을 다시 받는다
	let lastPending: number | null = null;
	$effect(() => {
		const now = pending;
		if (expanded && lastPending !== null && now !== lastPending) void load();
		lastPending = now;
	});

	async function decide(request: AttendanceRequest, decision: 'approve' | 'reject') {
		if (deciding.has(request.id)) return;
		deciding = new Set([...deciding, request.id]);
		notice = null;
		try {
			await decideAttendanceRequest(classroomId, request.id, decision);
			await remove(request.id);
		} catch (e) {
			if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
				// 이미 처리했거나(409) 명단에서 빠져 찾을 수 없다(404). 목록에서 빼고 수를 다시 받는다
				notice = { title: e.message };
				onStale();
				await remove(request.id);
			} else if (e instanceof ApiError) {
				notice = { title: e.message, hint: RETRY_HINT }; // 서버 오류: 처리되지 않았으니 그대로 둔다
			} else {
				notice = { title: `${request.name} 학생의 요청을 처리하지 못했습니다.`, hint: NETWORK_HINT };
			}
		} finally {
			const next = new Set(deciding);
			next.delete(request.id);
			deciding = next;
		}
	}

	/**
	 * 목록에서 뺀다. 초점이 그 요청 안에 있었으면(또는 갈 곳을 잃었으면) 다음 요청의 승인으로, 없으면 펼침 버튼으로
	 * 옮긴다(C14). 교수가 그사이 다른 곳(채팅, 슬라이드)으로 갔으면 초점을 빼앗지 않는다.
	 */
	async function remove(id: number) {
		decided.add(id);
		if (!requests) return;
		const index = requests.findIndex((r) => r.id === id);
		const row = listElement?.querySelector(`[data-request="${id}"]`);
		const focusWasInRow = !!row && row.contains(document.activeElement);
		requests = requests.filter((r) => r.id !== id);
		await tick();
		if (!focusWasInRow && document.activeElement !== document.body) return;
		const buttons = listElement?.querySelectorAll<HTMLButtonElement>('button[data-approve]') ?? [];
		const target = index >= 0 ? buttons[Math.min(index, buttons.length - 1)] : undefined;
		(target ?? toggleButton)?.focus();
	}
</script>

<section
	aria-labelledby="attendance-requests-toggle"
	class={expanded ? 'card' : 'flex items-center'}
	data-expanded={expanded ? 'true' : 'false'}
>
	<div class={expanded ? 'card-header' : ''}>
		<button
			type="button"
			id="attendance-requests-toggle"
			class="btn btn-outline justify-start self-start"
			aria-expanded={expanded}
			aria-controls="attendance-requests-panel"
			bind:this={toggleButton}
			onclick={toggle}
		>
			<Icon
				name="nav-arrow-down"
				class="size-4 transition-transform motion-reduce:transition-none {expanded ? 'rotate-180' : ''}"
			/>
			수기 출석 요청 {pending ?? ''}
		</button>
	</div>
	<div id="attendance-requests-panel" class="card-content flex flex-col gap-3" hidden={!expanded}>
		<!-- 자리는 늘 두고 글만 넣는다. 처음부터 있는 알림 자리여야 화면 낭독기가 바뀐 글을 읽는다 -->
		<div role="status" class="text-sm">
			{#if notice}
				<p class="flex flex-wrap items-center gap-1">
					<Icon name="warning-circle" class="size-4 text-destructive-strong" />
					<span class="text-destructive-strong">{notice.title}</span>
					{#if notice.hint}<span class="text-muted-foreground">{notice.hint}</span>{/if}
				</p>
			{/if}
		</div>
		{#if expanded}
			{#if loadFailed}
				<div class="flex flex-wrap items-center gap-2">
					<p class="text-sm text-destructive-strong">요청 목록을 불러오지 못했습니다.</p>
					<button type="button" class="btn btn-outline" onclick={load}>다시 불러오기</button>
				</div>
			{/if}
			{#if requests === null}
				{#if !loadFailed}<p class="text-sm text-muted-foreground">요청을 불러오는 중…</p>{/if}
			{:else if requests.length === 0}
				<p class="text-sm text-muted-foreground">대기 중인 요청이 없습니다.</p>
			{:else}
				<ul aria-label="수기 출석 요청 목록" class="flex flex-col divide-y divide-border" bind:this={listElement}>
					{#each requests as request (request.id)}
						{@const busy = deciding.has(request.id)}
						<li class="flex flex-wrap items-start justify-between gap-3 py-3" data-request={request.id}>
							<div class="flex min-w-0 flex-col gap-1">
								<p class="flex flex-wrap items-baseline gap-2">
									<span class="font-semibold">{request.name}</span>
									<span class="text-sm text-muted-foreground">{request.student_no}</span>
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
									aria-disabled={busy}
									onclick={() => decide(request, 'approve')}
								>
									승인
								</button>
								<button
									type="button"
									class="btn btn-outline aria-disabled:opacity-50"
									aria-label="거절: {request.name}"
									aria-disabled={busy}
									onclick={() => decide(request, 'reject')}
								>
									거절
								</button>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		{/if}
	</div>
</section>
