<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { ApiError, cancelStart, endSession, fetchDeckNotes, type DeckNotes } from '#lib/api.js';
	import { frameFocus } from '#lib/frameFocus.js';
	import { connectClass, type ClassLive, type ClassSnapshot, type GotoFailure } from '#lib/classLive.js';
	import AttendancePanel from '#lib/components/AttendancePanel.svelte';
	import AttendanceRequests from '#lib/components/AttendanceRequests.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import InviteCopyButton from '#lib/components/InviteCopyButton.svelte';
	import MoreMenu from '#lib/components/MoreMenu.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import ChatSwitches from '#lib/components/ChatSwitches.svelte';
	import ProfessorChat from '#lib/components/ProfessorChat.svelte';
	import SendPanel from '#lib/components/SendPanel.svelte';
	import ProfessorQuiz from '#lib/components/ProfessorQuiz.svelte';
	import { isProfessorQuiz } from '#lib/quiz.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { pendingCount, type LiveChat } from '#lib/chat.js';
	import { connectDeck, type DeckBridge, type DeckSnapshot, type Position } from '#lib/deckBridge.js';
	import { deckKey, deckKindOf, slideSrc } from '#lib/slideSrc.js';
	import { nextPosition, prevPosition } from '#lib/slides.js';
	import type { PageProps } from './$types';

	// 교수 수업 화면(002 AC12~AC14, AC16, AC17). 메뉴바가 없다(레이아웃이 수업 중 화면에는 그리지 않는다).
	// 위치의 진실은 서버다(C13): 넘기면 서버에 보내고, 서버가 DB에 쓴 뒤 발행한 위치로 이 화면과 다른 탭이 함께 움직인다
	let { data }: PageProps = $props();

	const EMPTY_DECK: DeckSnapshot = { ready: false, total: null, position: null, clicksTotal: null };

	let snapshot = $state<ClassSnapshot | null>(null);
	let mainDeck = $state<DeckSnapshot>(EMPTY_DECK);
	let notes = $state<DeckNotes | null>(null);
	let notesError = $state(false);
	let moving = $state(false); // ack를 받기 전에는 다시 보내지 않는다
	let moveError = $state<string | null>(null);
	let now = $state(Date.now());
	let attendanceDialog = $state(false); // 출석 마감 확인 창이 열려 있다
	// 지나온 슬라이드의 단계 수. 이전 슬라이드로 돌아갈 때 그 슬라이드의 마지막 단계로 간다
	const seenClicks = new Map<number, number>();

	let classLive: ClassLive | null = null;
	let currentFrame = $state<HTMLIFrameElement | null>(null);
	let nextFrame = $state<HTMLIFrameElement | null>(null);
	let currentBridge: DeckBridge | null = null;
	let nextBridge: DeckBridge | null = null;

	const liveState = $derived(snapshot?.state ?? null);
	const deck = $derived(liveState?.deck ?? null);
	const showSlides = $derived(!!deck?.available && liveState?.session.status === 'live');
	const current = $derived(liveState?.current ?? null);
	const total = $derived(mainDeck.total ?? deck?.slide_count ?? null);
	// 현재 슬라이드가 서버 위치를 그렸는가. 그리기 전에는 그 슬라이드의 단계 수를 모르므로 넘기지 않는다
	// (서버의 ack와 슬라이드가 따라오는 사이에 누르면 단계를 건너뛸 수 있다)
	const settled = $derived(
		!!current && mainDeck.position?.slide === current.slide && mainDeck.position.click === current.click
	);
	const clicksTotal = $derived(settled ? mainDeck.clicksTotal : null);
	const next = $derived(current ? nextPosition(current, clicksTotal, total) : null);
	const prev = $derived(current ? prevPosition(current, seenClicks) : null);
	// 연결이 끊기면 넘겨도 반영되지 않으니 흐린다(누른 척하지 않는다, 오류 동작 "교수 연결이 끊김")
	const offline = $derived(snapshot?.status === 'reconnecting');
	// 오른쪽 카드의 탭(004 AC12). 채팅 정보가 없는 상태(이전 서버)면 빈 목록이다
	const NO_CHAT: LiveChat = { mode: 'free', on_projector: false, messages: [] };
	const chat = $derived(liveState?.chat ?? NO_CHAT);
	// 탭 이름의 N: 이 회차의 글 수(공개 대기와 숨긴 글을 포함, 채팅 탭 목록과 같은 기준)
	const chatCount = $derived(chat.messages.filter((m) => typeof m.body === 'string').length);
	let sideTab = $state<'chat' | 'quiz' | 'send'>('chat');
	// 교수 연결이면 서버가 교수 모양(목록·실제 숫자)을 준다. 다른 모양이 오면 없는 것으로 본다
	const professorQuiz = $derived(liveState?.quiz && isProfessorQuiz(liveState.quiz) ? liveState.quiz : undefined);
	// 공개 대기 남은 초가 쓰는 서버 시각 차이. 화면이 다시 그려져도 처음 잰 값을 쓴다
	const chatClock: { serverNow: string | null; offset: number } = { serverNow: null, offset: 0 };
	// 다른 탭을 볼 때 채팅 탭 옆 `대기 N`(007 AC11): 승인 대기 글과 공개 시각이 오지 않은 자유 글. 숨긴 글은 세지 않는다.
	// 공개 시각은 서버 시각과의 차이(chatClock)로 재고, 가장 이른 공개 시각에 한 번만 깨어 다시 센다(매초 갱신하지 않는다, AC31).
	// 채팅 탭에서 새로 온 server_now를 ProfessorChat이 먼저 재도록 같은 값을 쓴다(둘 중 먼저 오는 쪽이 잰다).
	let clockNow = $state(Date.now());
	$effect.pre(() => {
		const sent = chat.server_now ?? null;
		if (sent === chatClock.serverNow) return;
		const server = sent ? Date.parse(sent) : NaN;
		chatClock.serverNow = sent;
		chatClock.offset = Number.isFinite(server) ? server - Date.now() : 0;
		clockNow = Date.now();
	});
	$effect.pre(() => {
		void chat.messages;
		clockNow = Date.now();
	});
	const waiting = $derived(pendingCount(chat.messages, clockNow + chatClock.offset));
	$effect(() => {
		const now = Date.now() + chatClock.offset;
		const next = Math.min(
			...chat.messages
				.map((m) => (m.pending_until && !m.hidden ? Date.parse(m.pending_until) : NaN))
				.filter((at) => at > now)
		);
		if (!Number.isFinite(next)) return;
		const timer = setTimeout(() => (clockNow = Date.now()), next - now + 1);
		return () => clearTimeout(timer);
	});
	const waitingAway = $derived(sideTab === 'chat' ? 0 : waiting);
	// 배지(aria-live 끔)는 읽히지 않는다. 0건에서 1건 이상이 될 때 별도 상태 영역이 한 번만 알린다. 숫자가 바뀌어도 다시 읽지 않는다
	let waitingNotice = $state('');
	let wasWaiting = false;
	$effect(() => {
		const count = waitingAway;
		if (count === 0) waitingNotice = '';
		else if (!wasWaiting) waitingNotice = `대기 중인 글이 ${count}건 있습니다.`;
		wasWaiting = count > 0;
	});
	let switchProblem = $state<{ title: string; hint?: string } | null>(null);
	// 기다리는 동안은 흐리게만 하고(초점을 잃지 않게) 처음과 끝에서만 누를 수 없게 한다
	const busy = $derived(moving || !settled || offline);
	const atStart = $derived(settled && !prev);
	const atEnd = $derived(settled && !next);
	const note = $derived(current && notes ? (notes.slides.find((s) => s.no === current.slide)?.note ?? '') : null);
	const countMismatch = $derived(
		notes && mainDeck.total !== null && notes.slide_count !== mainDeck.total
			? `노트(${notes.slide_count}장)와 슬라이드(${mainDeck.total}장)의 수가 다릅니다.`
			: null
	);
	const elapsed = $derived.by(() => {
		const started = liveState?.session.started_at;
		if (!started) return null;
		const minutes = Math.max(0, Math.floor((now - new Date(started).getTime()) / 60_000));
		return minutes >= 60 ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분` : `${minutes}분`;
	});
	const presence = $derived(snapshot?.presence ?? null);
	const online = $derived(presence ? presence.follow + presence.browse : null);
	// 끊긴 동안 현황은 마지막으로 받은 숫자다. 지금 숫자인 척하지 않는다
	const stale = $derived(offline ? ' (연결이 끊기기 전)' : '');
	const describe = (reason: string | false) =>
		[offline ? 'offline-notice' : null, reason || null].filter(Boolean).join(' ') || undefined;
	// 009 T020. 수업 화면에서 나가는 길: 이 회차의 회차 화면. 링크는 수업을 끝내지 않는다(연결·슬라이드 위치는 서버에 있다, C13)
	const sessionHref = $derived(
		data.classroom && liveState ? `/courses/${data.classroom.id}/sessions/${liveState.session.id}` : null
	);
	const heading = $derived(liveState ? `${liveState.session.title} · 수업 중` : '수업 화면');

	const UNCONFIRMED: Record<string, string> = {
		offline: '연결이 끊겨 마지막 이동을 확인하지 못했습니다. 연결된 뒤 화면의 위치를 보고 다시 눌러 주세요.',
		timeout: '서버 응답이 늦어 마지막 이동을 확인하지 못했습니다. 화면의 위치를 보고 다시 눌러 주세요.'
	};

	async function move(target: Position | null) {
		if (!target || busy || !classLive) return;
		moving = true;
		moveError = null;
		try {
			await classLive.goto(target); // 서버가 기록한 뒤 발행한 위치로 슬라이드가 움직인다
		} catch (e) {
			const failure = e as GotoFailure;
			// 끊기거나 늦으면 서버가 기록했는지 알 수 없다. 다시 붙은 뒤에도 남겨 두고 다음 넘기기에서 지운다
			moveError = UNCONFIRMED[failure?.reason ?? ''] ?? failure?.message ?? '넘기지 못했습니다. 다시 눌러 주세요.';
		} finally {
			moving = false;
		}
	}

	function typing(target: EventTarget | null): boolean {
		const el = target as HTMLElement | null;
		return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
	}

	/** Space를 제 동작으로 쓰는 요소(버튼, 링크). 여기서 Space는 그 요소를 누르는 것이다. */
	function pressable(target: EventTarget | null): boolean {
		const el = target as HTMLElement | null;
		return !!el?.closest?.('button, a[href], summary, [role="button"], [role="link"]');
	}

	/** 더보기 메뉴(열린 메뉴, 메뉴 항목, 여는 버튼). 여기서는 Space·화살표가 메뉴를 다루는 것이지 슬라이드를 넘기지 않는다. */
	function inMoreMenu(target: EventTarget | null): boolean {
		const el = target as HTMLElement | null;
		return !!document.querySelector('[role="menu"]') || !!el?.closest?.('[role="menu"], [role="menuitem"], [data-more-menu-trigger]');
	}

	/** ←·→를 제 동작으로 쓰는 요소(탭, 라디오, 슬라이더, 메뉴 등). 여기서 화살표는 그 요소 안에서 옮기는 것이다(004 AC12 탭). */
	function arrowWidget(target: EventTarget | null): boolean {
		const el = target as HTMLElement | null;
		return !!el?.closest?.(
			'[role="tablist"], [role="tab"], [role="radiogroup"], [role="radio"], [role="slider"], [role="listbox"], [role="menu"], [role="menubar"], [role="tree"], [role="grid"]'
		);
	}

	// 마우스(포인터)로 누른 탭. 초점은 남지만 키보드로 온 것이 아니므로 여기서 오는 ←·→는 발표용 리모컨으로 본다.
	// (:focus-visible은 키를 누르는 순간 참이 되어 쓸 수 없다.) Tab으로 초점을 옮기면 잊는다
	let pointerTab: Element | null = null;
	function onPointerCapture(event: PointerEvent) {
		pointerTab = (event.target as Element | null)?.closest?.('[role="tab"]') ?? null;
	}
	// 탭은 화살표를 버튼 자체에서 받으므로(bits-ui) 창에 닿기 전, 잡는 단계에서 가로챈다: 마우스로 누른 탭에 초점이 남은 채
	// 리모컨이 →를 보내면 탭을 바꾸지 않고 슬라이드를 넘긴다(리뷰). 키보드로 탭에 온 경우는 탭 안에서 옮긴다
	function onKeyCapture(event: KeyboardEvent) {
		if (event.key === 'Tab') pointerTab = null;
		const onTab = (event.target as Element | null)?.closest?.('[role="tab"]');
		if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && onTab && onTab === pointerTab) {
			event.stopPropagation();
			slideKey(event);
		}
	}
	$effect(() => {
		window.addEventListener('pointerdown', onPointerCapture, true);
		window.addEventListener('keydown', onKeyCapture, true);
		return () => {
			window.removeEventListener('pointerdown', onPointerCapture, true);
			window.removeEventListener('keydown', onKeyCapture, true);
		};
	});

	function onKey(event: KeyboardEvent) {
		if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && arrowWidget(event.target)) return;
		slideKey(event);
	}

	function slideKey(event: KeyboardEvent) {
		// 확인 창이 열린 동안에는 넘기지 않는다(발표용 리모컨은 화살표 키를 보낸다). 칸·패널 안의 확인 창(퀴즈 마감,
		// 보낸 자료 거두기 등)은 문서에 있는지로 본다
		if (endingSessionId !== null || cancelingSessionId !== null || attendanceDialog || inMoreMenu(event.target) || document.querySelector('[role="alertdialog"]')) return;
		if (!showSlides || event.repeat || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
		// 답 상자처럼 스크롤하는 곳에서 Space는 상자를 넘긴다
		if (event.key === ' ' && (event.shiftKey || pressable(event.target) || (event.target as Element | null)?.closest?.('[data-scroll-region]'))) return;
		if (event.key === 'ArrowRight' || event.key === ' ') {
			event.preventDefault();
			move(next);
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			move(prev);
		}
	}

	// 서버의 위치가 바뀌면 현재 슬라이드와 미리보기를 옮긴다
	$effect(() => {
		if (current) currentBridge?.goto(current);
	});
	$effect(() => {
		const target = next ?? current;
		if (target) nextBridge?.goto(target);
	});
	$effect(() => {
		if (mainDeck.position && mainDeck.clicksTotal !== null) seenClicks.set(mainDeck.position.slide, mainDeck.clicksTotal);
	});

	// 회차와 묶음이 정해지면 노트를 한 번 받는다
	let notesFor = '';
	$effect(() => {
		if (!data.classroom || !liveState || !deck?.available) return;
		const key = `${liveState.session.id}:${deckKey(deck)}`;
		if (key === notesFor) return;
		notesFor = key;
		notes = null;
		notesError = false;
		if (deckKindOf(deck) === 'pdf') return; // PDF 슬라이드는 발표자 노트를 요청하지 않는다(011 T019)
		// 묶음이 그 사이 바뀌었으면 늦게 온 예전 응답은 버린다
		fetchDeckNotes(data.classroom.id, liveState.session.id)
			.then((n) => {
				if (notesFor === key) notes = n;
			})
			.catch(() => {
				if (notesFor === key) notesError = true;
			});
	});

	// iframe이 생기면 다리를 잇는다(묶음이 바뀌면 iframe이 새로 생긴다)
	$effect(() => {
		if (!currentFrame) return;
		const frame = currentFrame;
		const bridge = connectDeck(() => frame.contentWindow, {
			onIntent: (direction) => move(direction === 'next' ? next : prev) // 슬라이드 안에서 넘기려 한 것도 넘기기다
		});
		bridge.setMode('present');
		const unsubscribe = bridge.subscribe((s) => (mainDeck = s));
		currentBridge = bridge;
		// 위치를 읽지만 위치가 바뀔 때마다 다리를 다시 만들지는 않는다(위치는 아래 효과가 보낸다)
		untrack(() => current && bridge.goto(current));
		return () => {
			unsubscribe();
			bridge.stop();
			currentBridge = null;
			mainDeck = EMPTY_DECK;
		};
	});
	$effect(() => {
		if (!nextFrame) return;
		const frame = nextFrame;
		const bridge = connectDeck(() => frame.contentWindow);
		bridge.setMode('present');
		nextBridge = bridge;
		untrack(() => {
			const target = next ?? current;
			if (target) bridge.goto(target);
		});
		return () => {
			bridge.stop();
			nextBridge = null;
		};
	});

	onMount(() => {
		if (!data.classroom) return;
		classLive = connectClass(data.classroom.id, { role: 'professor' });
		const unsubscribe = classLive.subscribe((s) => (snapshot = s));
		const clock = setInterval(() => (now = Date.now()), 15_000);
		return () => {
			alive = false;
			clearInterval(clock);
			unsubscribe();
			classLive?.stop();
			classLive = null;
		};
	});

	// 수업 종료(AC37): 확인한 뒤 회차를 끝내고 그 회차의 회차 화면으로 간다(009 AC29).
	// 끝낼 회차는 확인 창을 연 때 정한다. 그 사이 다른 탭에서 회차가 바뀌어도 다른 회차를 끝내지 않는다
	let endingSessionId = $state<number | null>(null);
	let endButton = $state<HTMLButtonElement | null>(null);
	let alive = true; // 화면을 떠난 뒤 끝난 요청이 관리 페이지로 끌고 가지 않게

	async function endClass() {
		if (!data.classroom || endingSessionId === null) return null;
		try {
			await endSession(data.classroom.id, endingSessionId);
		} catch (e) {
			return e instanceof ApiError
				? { title: e.message }
				: { title: '수업을 끝내지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
		if (alive) await goto(`/courses/${data.classroom.id}/sessions/${endingSessionId}`);
		return null;
	}

	async function cancelEnd() {
		endingSessionId = null;
		await tick();
		endButton?.focus(); // 확인 창을 연 버튼으로 초점을 돌려준다
	}

	// 수업 시작 취소(AC55, AC57): 더보기 메뉴에서 고르면 확인 창을 연다. 창과 상태는 이 화면이 갖는다.
	// 취소되면 서버가 회차를 'scheduled'로 발행해 메뉴가 사라지는데, 그래도 창은 요청의 결과를 받아야 한다.
	// 취소할 회차는 확인 창을 연 때 정한다(다른 탭에서 회차가 바뀌어도 다른 회차를 취소하지 않는다)
	let cancelingSessionId = $state<number | null>(null);
	let moreButton = $state<HTMLButtonElement | null>(null);

	async function cancelClassStart() {
		if (!data.classroom || cancelingSessionId === null) return null;
		const [classroomId, sessionId] = [data.classroom.id, cancelingSessionId];
		try {
			await cancelStart(classroomId, sessionId);
		} catch (e) {
			// 409: 그 사이 기록이 생겼다. 서버가 준 이유를 그대로 보이고 수업은 이어진다
			return e instanceof ApiError
				? { title: e.message }
				: { title: '수업 시작을 취소하지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
		// 회차 목록(레이아웃)도 새로 받아 회차 화면이 '수업 전'으로 열리게 한다
		if (alive) await goto(`/courses/${classroomId}/sessions/${sessionId}?cancelled=1`, { invalidateAll: true });
		return null;
	}

	async function dismissCancel() {
		cancelingSessionId = null;
		await tick();
		moreButton?.focus(); // 메뉴를 연 버튼으로 초점을 돌려준다
	}

	function openProjector() {
		if (data.classroom) window.open(`/courses/${data.classroom.id}/projector`, 'classroom-projector');
	}
</script>

{#snippet presenceLine()}
	{#if presence}
		<!-- 숫자만 보인다. 누가 어느 쪽인지는 보이지 않는다(AC15, C7) -->
		<p class="flex items-center gap-2 text-sm">
			<Icon name="group" />따라가는 중 {presence.follow}명 · 직접 넘겨 보는 중 {presence.browse}명{stale}
		</p>
	{/if}
{/snippet}

<svelte:head><title>{heading} · 강의 상호작용 도구</title></svelte:head>
<svelte:window onkeydown={onKey} />

{#if data.notice || !data.classroom}
	<main class="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-8">
		<ErrorNotice title={data.notice?.message ?? '찾을 수 없는 강좌입니다.'} hint="내 강좌 목록에서 다시 열어 주세요." />
		<a href="/courses" class="btn btn-outline self-start">내 강좌로 돌아가기</a>
	</main>
{:else}
	<header class="relative flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3">
		<div class="flex min-w-0 flex-col">
			<p class="text-sm text-muted-foreground">{data.classroom.name}</p>
			<h1 class="truncate text-xl font-bold">{liveState?.session.title ?? '수업 화면'}</h1>
		</div>
		<div class="flex flex-wrap items-center gap-3 text-sm">
			{#if liveState?.session.status === 'live'}
				<!-- 출석코드 상자, 출석 N / M, 연장·마감·다시 받기(003 AC2, AC4~AC7). 마감 시각이 되면 수업 상태를 다시 받는다 -->
				<AttendancePanel
					classroomId={data.classroom.id}
					sessionId={liveState.session.id}
					attendance={liveState.attendance}
					{offline}
					onStale={() => classLive?.reload()}
					onDialogChange={(open) => (attendanceDialog = open)}
				/>
			{/if}
			{#if elapsed}<span>경과 {elapsed}</span>{/if}
			{#if online !== null}<span class="flex items-center gap-1"><Icon name="group" />접속 {online}명{stale}</span>{/if}
			<InviteCopyButton classroomId={data.classroom.id} />
			{#if liveState?.session.status === 'live'}
				<!-- 채팅 읽기 전용(AC9)·프로젝터에 채팅 표시(AC20). 회차가 바뀌면 바꾸던 값과 안내를 새로 시작한다 -->
				{#key liveState.session.id}
					<ChatSwitches
						classroomId={data.classroom.id}
						sessionId={liveState.session.id}
						{chat}
						version={liveState.session.version}
						{offline}
						offlineNotice="offline-notice"
						onProblem={(p) => (switchProblem = p)}
					/>
				{/key}
			{/if}
			{#if sessionHref}
				<!-- 눈에 띄지 않는 글 링크(AC29). 누르는 곳은 44px 이상이다 -->
				<a href={sessionHref} class="inline-flex min-h-11 items-center rounded-md px-1 text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none">관리 화면으로</a>
			{/if}
			<button type="button" class="btn btn-outline" onclick={openProjector}>
				<Icon name="presentation" />프로젝터 화면 열기
			</button>
			{#if liveState?.session.status === 'live'}
				<button
					type="button"
					class="btn btn-outline text-destructive-strong"
					bind:this={endButton}
					onclick={() => (endingSessionId = liveState?.session.id ?? null)}
				>
					수업 종료
				</button>
				<MoreMenu
					classroomId={data.classroom.id}
					sessionId={liveState.session.id}
					bind:triggerRef={moreButton}
					onChoose={() => (cancelingSessionId = liveState?.session.id ?? null)}
				/>
			{/if}
		</div>
	</header>

	<main class="mx-auto flex max-w-7xl flex-col gap-4 px-6 py-6">
		{#if snapshot?.loadError && !liveState}
			<ErrorNotice title={snapshot.loadError} hint="잠시 뒤 자동으로 다시 불러옵니다." />
		{:else if !snapshot || (!liveState && !snapshot.loaded)}
			<p class="text-muted-foreground" role="status">수업을 불러오는 중…</p>
		{:else if !liveState}
			<p>진행 중인 수업이 없습니다.</p>
			<a class="btn btn-outline self-start" href="/courses/{data.classroom.id}/sessions">회차 목록으로</a>
		{:else if liveState.session.status !== 'live'}
			<p>{liveState.session.status === 'scheduled' ? '수업 시작을 취소했습니다.' : '수업이 끝났습니다.'}</p>
			<a class="btn btn-outline self-start" href="/courses/{data.classroom.id}/sessions/{liveState.session.id}">회차 화면으로</a>
		{:else}
			<!-- 자리는 늘 두고 글만 넣는다. 처음부터 있는 알림 자리여야 화면 낭독기가 바뀐 글을 읽는다 -->
			<div role="status" data-connection-notice>
				{#if offline}
					<div class="alert alert-warning">
						<Icon name="warning-circle" />
						<div class="flex flex-col gap-0.5">
							<div id="offline-notice" class="alert-title">연결이 끊겼습니다. 다시 연결하는 중…</div>
							<div class="alert-description">다시 연결되면 저장된 위치에서 이어집니다. 학생과 프로젝터는 마지막 슬라이드에 머뭅니다.</div>
						</div>
					</div>
				{/if}
			</div>
			<!-- 채팅 스위치를 바꾸지 못한 이유(T021). 위쪽 줄 안에 두면 버튼들이 밀리므로 여기에 보인다 -->
			{#if switchProblem}<ErrorNotice title={switchProblem.title} hint={switchProblem.hint} />{/if}
			{#if liveState.attendance}
				<!-- 수기 출석 요청 N과 승인·거절(003 AC18, AC19). 회차가 바뀌면 펼친 목록을 새로 시작한다 -->
				{#key liveState.session.id}
					<AttendanceRequests
						classroomId={data.classroom.id}
						sessionId={liveState.session.id}
						pending={liveState.attendance.pending ?? null}
						onStale={() => classLive?.reload()}
					/>
				{/key}
			{/if}
			<!-- 왼쪽은 슬라이드, 오른쪽은 '채팅 N / 메시지·자료 보내기' 탭 카드(002 AC13, AC31, 004 AC12, 목업 Main) -->
			<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
			<section class="flex flex-col gap-4" aria-label="슬라이드">
				{#if !deck}
					<p class="rounded-md bg-foreground p-6 text-background">
						올린 슬라이드가 없습니다. 채팅과 메시지·자료 보내기만 쓸 수 있습니다.
					</p>
					{@render presenceLine()}
				{:else if !deck.available}
					<ErrorNotice
						title="슬라이드를 열 수 없습니다. 메시지·자료 보내기는 계속 쓸 수 있습니다."
						hint="노트북의 원본으로 발표를 이어 가세요. 묶음은 관리 페이지에서 다시 올릴 수 있습니다."
					/>
					{@render presenceLine()}
				{:else}
					{#key deckKey(deck)}
						<div class="relative aspect-video w-full overflow-hidden rounded-md bg-foreground">
							<iframe bind:this={currentFrame} use:frameFocus title="현재 슬라이드" src={slideSrc(deck, data.classroom!.id, liveState.session.id)} class="peer h-full w-full border-0"></iframe>
							<!-- 키보드로 슬라이드에 들어가면 보이는 링(primary 2px + 간격 2px, C14). iframe은 :focus가 걸리지 않아 표시로 그린다 -->
							<div data-frame-ring aria-hidden="true" class="pointer-events-none absolute inset-0 z-10 hidden rounded-[inherit] peer-data-[focused]:block" style="box-shadow: inset 0 0 0 2px var(--ring), inset 0 0 0 4px var(--background)"></div>
						</div>
					{/key}
					<div class="flex flex-wrap items-center gap-3">
						<button
							type="button"
							class="btn btn-outline aria-disabled:opacity-50"
							disabled={atStart}
							aria-disabled={busy}
							aria-describedby={describe(atStart && 'at-start')}
							onclick={() => move(prev)}>이전</button
						>
						<button
							type="button"
							class="btn btn-default aria-disabled:opacity-50"
							disabled={atEnd}
							aria-disabled={busy}
							aria-describedby={describe(atEnd && 'at-end')}
							onclick={() => move(next)}>다음</button
						>
						<span class="text-sm text-muted-foreground" aria-live="polite">
							{current?.slide} / {total ?? '?'} 슬라이드{#if clicksTotal}{` · 단계 ${current?.click}/${clicksTotal}`}{/if}
						</span>
						{#if atStart}<span id="at-start" class="text-sm text-muted-foreground">첫 슬라이드입니다.</span>{/if}
						{#if atEnd}<span id="at-end" class="text-sm text-muted-foreground">마지막 슬라이드입니다.</span>{/if}
					</div>
					{@render presenceLine()}
					{#if moveError}<ErrorNotice title={moveError} />{/if}
					{#if countMismatch}
						<ErrorNotice title={countMismatch} hint="슬라이드 템플릿으로 다시 빌드해 올려 주세요." />
					{/if}
					<div class="grid gap-4 md:grid-cols-2">
						<section class="card" aria-labelledby="next-heading">
							<div class="card-header"><h2 id="next-heading" class="card-title">다음 슬라이드</h2></div>
							<div class="card-content flex flex-col gap-2">
								{#key deckKey(deck)}
									<!-- 보기용 사본이다. 화면 낭독기가 같은 슬라이드를 두 번 읽지 않게 숨긴다 -->
									<div class="aspect-video w-full overflow-hidden rounded-md bg-foreground" aria-hidden="true" inert>
										<iframe bind:this={nextFrame} title="다음 슬라이드 미리보기" src={slideSrc(deck, data.classroom!.id, liveState.session.id)} class="pointer-events-none h-full w-full border-0" tabindex="-1"></iframe>
									</div>
								{/key}
							</div>
						</section>
						<section class="card" aria-labelledby="notes-heading">
							<div class="card-header"><h2 id="notes-heading" class="card-title">발표자 노트</h2></div>
							<div class="card-content">
								{#if deckKindOf(deck) === 'pdf'}
									<p class="text-sm text-muted-foreground">PDF 슬라이드에는 발표자 노트가 없습니다.</p>
								{:else if notesError}
									<p class="text-sm text-muted-foreground">발표자 노트를 불러오지 못했습니다.</p>
								{:else if note === null}
									<p class="text-sm text-muted-foreground">노트를 불러오는 중…</p>
								{:else if note}
									<p class="whitespace-pre-line">{note}</p>
								{:else}
									<p class="text-sm text-muted-foreground">이 슬라이드에는 노트가 없습니다.</p>
								{/if}
							</div>
						</section>
					</div>
				{/if}
			</section>
			<!-- 밑줄 탭(처음은 채팅, 005에서 퀴즈가 가운데에 더해졌다). 패널은 모두 그려 둔다(bits-ui는 닫힌 패널을 hidden으로 둔다): 보내기 칸에 쓰던 글이
			     탭을 오가도 남는다. 회차가 바뀌면 탭과 두 패널(채팅 스크롤, 보내기 칸의 쓰던 글·열쇠·방금 보낸 항목)을 새로 시작한다
			     (학생 화면과 같다) -->
			<section class="card pt-2" aria-label="채팅·퀴즈·보내기">
				{#key liveState.session.id}
					<!-- 대기 N 알림: 0건에서 생길 때 한 번만 읽는다(배지 자체는 낭독하지 않는다, AC31) -->
					<div data-pending-notice role="status" class="sr-only">{waitingNotice}</div>
					<Tabs.Root bind:value={sideTab} class="card-content gap-3">
						<!-- 좁은 폭에서 탭 글자가 줄바꿈되지 않도록 글자 길이대로 나누고 작은 화면에서는 아이콘을 뺀다 -->
						<Tabs.List class="w-full">
							<Tabs.Trigger value="chat" class="flex-auto px-2 whitespace-nowrap">
								<Icon name="chat-bubble" class="size-4 max-sm:hidden" />채팅 <span class="tabular-nums">{chatCount}</span>
								{#if waitingAway > 0}
									<span data-pending-badge aria-live="off" class="badge badge-warning ml-1 gap-1 whitespace-nowrap"><Icon name="clock" class="size-3.5" />대기 <span class="tabular-nums">{waitingAway}</span></span>
								{/if}
							</Tabs.Trigger>
							<Tabs.Trigger value="quiz" class="flex-auto px-2 whitespace-nowrap"><Icon name="help-circle" class="size-4 max-sm:hidden" />퀴즈</Tabs.Trigger>
							<Tabs.Trigger value="send" class="flex-auto px-2 whitespace-nowrap"><Icon name="send" class="size-4 max-sm:hidden" />메시지·자료 보내기</Tabs.Trigger>
						</Tabs.List>
						<!-- 패널 안의 목록이 Tab으로 닿으므로 패널 자체는 Tab 정지점이 아니다(학생 화면과 같다) -->
						<Tabs.Content value="chat" tabindex={-1}>
							<ProfessorChat
								{chat}
								active={sideTab === 'chat'}
								classroomId={data.classroom.id}
								sessionId={liveState.session.id}
								{offline}
								offlineNotice="offline-notice"
								onPosted={(message, sent) => classLive?.putChat(sent, message)}
								clockSync={chatClock}
							/>
						</Tabs.Content>
						<!-- 퀴즈 패널은 버튼이 없을 수도 있어(빈 목록, 모두 마감) 패널 자체가 Tab 정지점이다 -->
						<Tabs.Content value="quiz">
							<ProfessorQuiz
								classroomId={data.classroom.id}
								sessionId={liveState.session.id}
								quiz={professorQuiz}
								{offline}
								onChanged={() => classLive?.reload()}
							/>
						</Tabs.Content>
						<!-- 보내기 칸의 첫 칸(글)이 Tab으로 닿으므로 이 패널도 Tab 정지점이 아니다 -->
						<Tabs.Content value="send" tabindex={-1}>
							<SendPanel
								classroomId={data.classroom.id}
								sessionId={liveState.session.id}
								items={liveState.items}
								{offline}
								onChanged={() => classLive?.reload()}
								embedded
							/>
						</Tabs.Content>
					</Tabs.Root>
				{/key}
			</section>
			</div>
		{/if}
	</main>
{/if}

{#if endingSessionId !== null}
	<ConfirmDialog
		title="수업을 끝낼까요?"
		description={deck?.public
			? '학생은 슬라이드와 받은 자료를 계속 볼 수 있습니다.'
			: '학생은 받은 자료를 계속 볼 수 있습니다. 슬라이드는 공개해야 볼 수 있습니다.'}
		confirmLabel="수업 종료"
		busyLabel="끝내는 중…"
		onConfirm={endClass}
		onDone={() => (endingSessionId = null)}
		onCancel={cancelEnd}
	/>
{/if}

{#if cancelingSessionId !== null}
	<ConfirmDialog
		title="수업 시작을 취소할까요?"
		description={`회차가 '수업 전'으로 돌아갑니다.${online ? ` 접속 중인 학생 ${online}명은 대기 화면으로 돌아갑니다.` : ''} 올린 자료는 그대로 남습니다.`}
		confirmLabel="수업 시작 취소"
		busyLabel="취소하는 중…"
		onConfirm={cancelClassStart}
		onDone={() => (cancelingSessionId = null)}
		onCancel={dismissCancel}
	/>
{/if}
