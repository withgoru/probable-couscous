<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { connectClass, type ClassLive, type ClassSnapshot } from '#lib/classLive.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import ProjectorChat from '#lib/components/ProjectorChat.svelte';
	import ProjectorCodeBanner from '#lib/components/ProjectorCodeBanner.svelte';
	import ProjectorQuiz from '#lib/components/ProjectorQuiz.svelte';
	import { isProfessorQuiz } from '#lib/quiz.js';
	import { INITIAL_SIDEBAR, nextSidebar, sidebarInput, toggleSidebar, type SidebarState } from '#lib/projectorSidebar.js';
	import Icon from '#lib/components/Icon.svelte';
	import { connectDeck } from '#lib/deckBridge.js';
	import { deckKey, slideSrc } from '#lib/slideSrc.js';
	import type { PageProps } from './$types';

	// 프로젝터 화면(002 AC19~AC22, 010). 학생 모두가 보는 화면이라 슬라이드만 16:9로 화면 가득 보인다.
	// 교수의 위치를 따라오기만 하고 직접 넘길 수 없다. 메뉴바는 레이아웃이 그리지 않는다.
	// - 슬라이드 왼쪽 위에는 아무것도 얹지 않는다(슬라이드의 중요한 정보가 있다, screens.md).
	// - 출석을 받는 동안 출석코드는 슬라이드 오른쪽 위에 얹히는 배너다(010 AC2~AC4). 슬라이드 크기는 그대로다.
	// - 오른쪽 사이드바(400px)는 기본으로 닫혀 있다(AC1). 퀴즈 카드(005)나 채팅 표시(004)가 있을 때 규칙(`projectorSidebar`)이
	//   정한 대로 열리고 닫힌다. 폭만 바꾸고 DOM에서 지우지 않는다(슬라이드 iframe이 다시 불러와지지 않는다, AC12).
	//   닫혀 있는 동안은 `inert`와 `aria-hidden`이고, 움직임 줄이기에서는 전환이 없다(AC13).
	// 채팅을 켜고 끄는 조작은 교수 화면에만 있다(004 AC22).
	// - 사이드바 숨기기·보이기(S 키와 오른쪽 아래 버튼, AC9~AC11)는 이 창의 메모리 상태만 바꾼다. 서버 요청도 슬라이드 이동도 없다(AC12).
	let { data }: PageProps = $props();

	let snapshot = $state<ClassSnapshot | null>(null);
	let frame = $state<HTMLIFrameElement | null>(null);
	let fullscreen = $state(false);
	let fullscreenError = $state(false);
	// 전체 화면 버튼은 마우스를 멈추면 숨는다. 브라우저의 F11로 전체 화면을 켜면 이 화면은 그것을 알 수 없어서,
	// 숨기지 않으면 버튼이 학생 모두가 보는 슬라이드 구석에 계속 남는다
	let idle = $state(false);
	let buttonFocused = $state(false);
	let toggleFocused = $state(false);
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	let hadClass = $state(false); // 이 화면이 수업을 보이고 있었다(끝나면 "수업이 끝났습니다.")
	let lastLiveId = $state<number | null>(null); // 마지막으로 보인 진행 중 회차. 사라졌을 때 끝났는지 취소됐는지 가른다
	let classLive: ClassLive | null = null;
	let sidebarState = $state<SidebarState>(INITIAL_SIDEBAR);
	let goto: ((p: { slide: number; click: number }) => void) | null = null;
	const IDLE_MS = 3_000;

	const liveState = $derived(snapshot?.state ?? null);
	const deck = $derived(liveState?.deck ?? null);
	const current = $derived(liveState?.current ?? null);
	const offline = $derived(snapshot?.status === 'reconnecting');
	const heading = $derived(liveState ? `${liveState.session.title} · 프로젝터` : '프로젝터');
	const ended = $derived(liveState ? liveState.session.status !== 'live' : hadClass); // 끝났거나 취소돼 슬라이드를 내린다
	// 시작이 취소됐다(AC56): 예정으로 돌아갔거나, 보던 회차가 끝난 회차 목록에 없다. 목록을 모르면 끝난 것으로 본다
	const cancelled = $derived.by(() => {
		if (liveState) return liveState.session.status === 'scheduled';
		const known = snapshot?.endedSessionIds;
		return hadClass && lastLiveId !== null && !!known && !known.includes(lastLiveId);
	});
	const showButton = $derived(!fullscreen && (!idle || buttonFocused));
	// 사이드바 내용이 있을 때만 숨기기·보이기 조작이 있다(AC10). 전체 화면 중에도 쓸 수 있다
	const hasSidebarContent = $derived(sidebarState.last.quiz !== null || sidebarState.last.chat);
	const showToggle = $derived(hasSidebarContent && (!idle || toggleFocused));
	const chat = $derived(liveState?.chat?.on_projector ? liveState.chat : null);
	const shownQuiz = $derived(liveState?.quiz && !isProfessorQuiz(liveState.quiz) ? liveState.quiz.shown : null);
	// 사이드바의 이름: 채팅만 있으면 이름이 없다(004와 같다. 안의 채팅 구역 이름과 겹치지 않게). 퀴즈가 있으면 "퀴즈" 또는 "퀴즈와 채팅"
	const sidebarLabel = $derived(shownQuiz ? (chat ? '퀴즈와 채팅' : '퀴즈') : undefined);
	const sidebarOpen = $derived(sidebarState.visible && !ended);
	// 출석 창이 열려 있으면 배너가 끊김을 알린다(같은 표시를 두 번 두지 않는다). 창이 없을 때만 구석에 알린다
	const bannerShown = $derived(!!liveState && !ended && liveState.attendance?.window?.open === true);

	// 수업 상태가 바뀔 때마다 규칙에 넣는다. 처음 불러온 상태와 재연결도 같은 길이다(AC14)
	$effect(() => {
		const input = sidebarInput(ended ? null : liveState);
		if (!shownQuiz) input.quiz = null; // 프로젝터에 올 수 없는 모양(교수용)의 퀴즈는 내용이 아니다
		sidebarState = nextSidebar(untrack(() => sidebarState), input);
	});

	$effect(() => {
		if (liveState?.session.status === 'live') {
			hadClass = true;
			lastLiveId = liveState.session.id;
		}
	});

	// 버튼이 사라지면 blur가 오지 않을 수 있어 초점 표시를 직접 푼다
	$effect(() => {
		if (!hasSidebarContent) toggleFocused = false;
	});

	function wake() {
		idle = false;
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = setTimeout(() => (idle = true), IDLE_MS);
	}

	// 교수의 위치(슬라이드와 단계)를 그대로 따라간다(AC20)
	$effect(() => {
		if (current) goto?.(current);
	});

	// iframe이 생기면 다리를 잇는다. 넘기려 한 방향(deck:intent)은 받지 않는다
	$effect(() => {
		if (!frame) return;
		const win = frame;
		const bridge = connectDeck(() => win.contentWindow);
		bridge.setMode('present');
		goto = (p) => bridge.goto(p);
		untrack(() => current && bridge.goto(current));
		return () => {
			goto = null;
			bridge.stop();
		};
	});

	async function toggleFullscreen() {
		fullscreenError = false;
		try {
			if (document.fullscreenElement) await document.exitFullscreen();
			else await document.documentElement.requestFullscreen();
		} catch {
			fullscreenError = true; // 막혔거나 이 브라우저에 없다
		}
	}

	function toggleSidebarNow() {
		sidebarState = toggleSidebar(sidebarState);
	}

	function onKey(event: KeyboardEvent) {
		wake(); // 키보드로 다니는 사람에게도 버튼을 보인다
		// 넘기기 키는 받지 않는다. F만 전체 화면을 켜고 끈다(AC19). Ctrl+F(찾기)와 길게 누름은 받지 않는다
		const isF = event.key === 'f' || event.key === 'F';
		const isS = event.key === 's' || event.key === 'S';
		if (!isF && !isS) return;
		if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
		if (isS) {
			// 입력 칸에서는 글자 입력이다(AC25). 내용이 없으면 아무 일도 하지 않는다(AC10)
			const t = event.target as HTMLElement | null;
			if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
			if (!hasSidebarContent) return;
			event.preventDefault();
			toggleSidebarNow();
			return;
		}
		event.preventDefault();
		void toggleFullscreen();
	}

	onMount(() => {
		if (!data.classroom) return;
		const live = connectClass(data.classroom.id, { role: 'projector' });
		classLive = live;
		const unsubscribe = live.subscribe((s) => (snapshot = s));
		const onChange = () => (fullscreen = !!document.fullscreenElement);
		document.addEventListener('fullscreenchange', onChange);
		wake();
		return () => {
			if (idleTimer) clearTimeout(idleTimer);
			document.removeEventListener('fullscreenchange', onChange);
			unsubscribe();
			live.stop();
			classLive = null;
		};
	});
</script>

<svelte:head><title>{heading} · 강의 상호작용 도구</title></svelte:head>
<svelte:window onkeydown={onKey} onmousemove={wake} />

{#if data.notice || !data.classroom}
	<main class="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-8">
		<ErrorNotice title={data.notice?.message ?? '찾을 수 없는 강좌입니다.'} hint="내 강좌 목록에서 다시 열어 주세요." />
		<a href="/courses" class="btn btn-outline self-start">내 강좌로 돌아가기</a>
	</main>
{:else}
	<!-- 어두운 면 위에 16:9 상자를 남은 자리에 맞춰 놓는다(남는 곳은 검은 띠). 출석을 받거나 채팅을 보이는 동안 오른쪽에 사이드바 -->
	<main class="relative flex h-dvh w-full overflow-hidden bg-foreground text-background">
		<div data-stage class="relative flex min-w-0 flex-1 items-center justify-center [container-type:size]">
			<!-- 화면 낭독기용 제목. 슬라이드 위에 아무것도 얹지 않도록 보이지 않게 둔다 -->
			<h1 class="sr-only">{liveState?.session.title ?? '프로젝터'} · 프로젝터 화면</h1>
			{#if snapshot?.loadError && !liveState}
				<div class="text-foreground"><ErrorNotice title={snapshot.loadError} hint="잠시 뒤 자동으로 다시 불러옵니다." /></div>
			{:else if !snapshot || (!liveState && !snapshot.loaded)}
				<p role="status">수업을 불러오는 중…</p>
			{:else if !liveState || ended}
				<!-- 프로젝터는 진행 중인 회차를 따라가므로 수업이 끝나면 회차가 사라진다. 보던 수업이었으면 끝났다고 알린다 -->
				<p>{cancelled ? '수업 시작이 취소되었습니다. 이 창을 닫아도 됩니다.' : ended ? '수업이 끝났습니다.' : '진행 중인 수업이 없습니다.'}</p>
			{:else if !deck}
				<p class="px-8 text-center text-5xl font-bold" aria-hidden="true">{liveState.session.title}</p>
			{:else if !deck.available}
				<p>슬라이드를 열 수 없습니다.</p>
			{:else}
				{#key deckKey(deck)}
					<div class="aspect-video w-[min(100cqw,calc(100cqh*16/9))]">
						<iframe
							bind:this={frame}
							title="슬라이드"
							src={slideSrc(deck, data.classroom!.id, liveState.session.id)}
							tabindex="-1"
							class="pointer-events-none h-full w-full border-0"
						></iframe>
					</div>
				{/key}
			{/if}

			<!-- 출석코드 배너 자리: 슬라이드와 같은 크기의 16:9 상자를 겹쳐 둔다(배너가 상자 바깥 검은 띠가 아니라 슬라이드 위 오른쪽 위에 얹힌다).
			     배너는 이 상자 안에 따로 있어 슬라이드를 다시 그리지 않고, 슬라이드 크기도 바꾸지 않는다 -->
			{#if liveState && !ended && data.classroom}
				<div class="pointer-events-none absolute inset-0 flex items-center justify-center">
					<div class="pointer-events-none relative aspect-video w-[min(100cqw,calc(100cqh*16/9))] [container-type:size]">
						<ProjectorCodeBanner
							classroomId={data.classroom.id}
							sessionId={liveState.session.id}
							attendanceWindow={liveState.attendance?.window ?? null}
							{offline}
							onClosed={() => classLive?.reload()}
						/>
					</div>
				</div>
			{/if}

			<!-- 슬라이드 자리(stage)의 오른쪽 아래 구석: 전체 화면 버튼(전체 화면이면 숨김)과, 끊겼을 때만 작은 표시(AC21).
			     사이드바 위에 두지 않는다(채팅 아래 안내를 가리지 않게, T022 리뷰) -->
			<div data-corner="bottom-right" class="absolute right-3 bottom-3 flex items-center gap-2 text-sm">
				<div role="status" data-connection-notice>
					<!-- 출석 배너가 있으면 배너가 끊김을 보인다(학생 모두가 보는 화면에 같은 표시를 두 번 두지 않는다) -->
					{#if offline && !bannerShown}
						<span class="flex items-center gap-1 rounded bg-background/90 px-2 py-1 text-foreground">
							<Icon name="warning-circle" class="size-4" />연결 끊김
						</span>
					{/if}
				</div>
				{#if fullscreenError}
					<p class="rounded bg-background/90 px-2 py-1 text-foreground">
						전체 화면을 켤 수 없습니다. 브라우저의 전체 화면(F11)을 써 주세요.
					</p>
				{/if}
				{#if showToggle}
					<button
						type="button"
						class="btn btn-outline gap-2 bg-background/90 text-foreground"
						aria-expanded={sidebarOpen}
						aria-controls="projector-sidebar"
						onclick={toggleSidebarNow}
						onfocus={() => (toggleFocused = true)}
						onblur={() => (toggleFocused = false)}
					>
						<Icon name={sidebarOpen ? 'eye-closed' : 'eye'} class="size-5" />
						{sidebarOpen ? '사이드바 숨기기' : '사이드바 보이기'}
					</button>
				{/if}
				{#if showButton}
					<button
						type="button"
						class="btn btn-outline bg-background/90 text-foreground"
						onclick={toggleFullscreen}
						onfocus={() => (buttonFocused = true)}
						onblur={() => (buttonFocused = false)}
					>
						전체 화면
					</button>
				{/if}
			</div>
		</div>
		{#if data.classroom}
			<aside
				id="projector-sidebar"
				data-projector-sidebar
				aria-label={sidebarLabel}
				aria-hidden={sidebarOpen ? undefined : 'true'}
				{...sidebarOpen ? {} : { inert: true }}
				class="flex flex-none flex-col overflow-hidden motion-safe:transition-[width] motion-safe:duration-200 {sidebarOpen
					? 'w-[400px] border-l border-white/10'
					: 'w-0'}"
			>
				<!-- 안쪽 상자는 폭이 늘 400px라 바깥 폭이 변해도 내용이 다시 흐르지 않는다 -->
				<div class="flex h-full w-[400px] flex-none flex-col gap-4 p-6">
					{#if !ended}
						{#if shownQuiz}<ProjectorQuiz quiz={shownQuiz} />{/if}
						{#if chat}
							<!-- 퀴즈 카드가 높이를 차지하고 남는 자리가 채팅 제목 정도밖에 없으면 채팅은 가늘게 남지 않고 사라진다(T013: 720p).
							     남는 자리의 높이를 재는 상자가 채팅과 별개로 자리를 지킨다 -->
							<div data-chat-room class="flex min-h-0 flex-1 flex-col [container-type:size]">
								<ProjectorChat {chat} />
							</div>
						{/if}
					{/if}
				</div>
			</aside>
		{/if}

	</main>
{/if}
