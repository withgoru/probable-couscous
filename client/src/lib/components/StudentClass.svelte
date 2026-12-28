<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { ApiError, checkInAttendance, fetchClassSessions, type ClassSessionSummary } from '#lib/api.js';
	import AttendanceCodeStep, { type StepOutcome } from '#lib/components/AttendanceCodeStep.svelte';
	import AttendanceRequestDialog from '#lib/components/AttendanceRequestDialog.svelte';
	import { frameFocus } from '#lib/frameFocus.js';
	import { connectClass, type ClassLive, type ClassSnapshot } from '#lib/classLive.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import MaterialsPanel from '#lib/components/MaterialsPanel.svelte';
	import StudentChat from '#lib/components/StudentChat.svelte';
	import StudentQuiz from '#lib/components/StudentQuiz.svelte';
	import { isProfessorQuiz, verdict } from '#lib/quiz.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import type { LiveChat } from '#lib/chat.js';
	import ReplayView from '#lib/components/ReplayView.svelte';
	import { prefetchSlideSource } from '#lib/deckPrefetch.js';
	import { deckKey, slideSrc } from '#lib/slideSrc.js';
	import Icon from '#lib/components/Icon.svelte';
	import NicknameCard from '#lib/components/NicknameCard.svelte';
	import { connectDeck, type DeckBridge, type DeckSnapshot, type Direction, type Position } from '#lib/deckBridge.js';
	import { nextPosition, prevPosition } from '#lib/slides.js';
	import { dateTime } from '#lib/time.js';

	// 학생 수업 화면(002 AC23~AC25, AC29, AC30). 입장한 학생이 강좌 링크를 열면 보인다.
	// 진행 중인 회차가 없으면 대기 화면과 지난 회차 목록, 있으면 수업 화면이다. 수업이 시작되면 연결이 상태를 다시 받아
	// 새로 고치지 않아도 바뀐다. 발표자 노트는 받지도 보이지도 않는다(AC30).
	// 공개 묶음이면 따라가는 중에 학생이 넘기면(이전·다음, 슬라이드 밀기, ←·→) 따라가기가 풀리고 처음부터 끝까지
	// 직접 넘겨 본다. '교수 화면으로'를 눌러야 다시 따라간다(AC26, AC28). 비공개 묶음이면 따라가기만 한다(AC27).
	// 수업 중에 공개 여부가 바뀌면 바로 따른다(AC48). 자료 탭의 알림·복사는 T025.
	// 수업이 끝나면 새로 고치지 않아도 같은 회차의 다시 보기로 바뀌고(AC38), 대기 화면의 지난 회차도 다시 볼 수 있다(AC39)
	const EMPTY_DECK: DeckSnapshot = { ready: false, total: null, position: null, clicksTotal: null };
	const UNPUBLISHED = '교수님이 슬라이드를 비공개로 바꿨습니다. 교수 화면을 따라갑니다.';
	const CLOSE_GRACE_MS = 500; // 마감 시각이 지난 뒤 조금 기다려 다시 받는다(시계 차이)
	// 출석 결과 안내(003 AC12, AC14, AC16). 서버 문구와 같다
	const CHECKED_IN_SPOKEN = '출석했습니다'; // 화면에는 나오지 않고 낭독 알림으로만 읽힌다(010 AC21, AC22)
	const ALREADY = '이미 출석했습니다.';
	const CLOSED_NOTICE = '출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.';
	// 코드로 출석했는데 교수님이 결석으로 바꾼 뒤 다시 넣었다(서버는 already, absent). 스펙에 없는 문구(T008 노트, T021에서 정함)
	const MARKED_ABSENT = '교수님이 이 회차를 결석으로 처리했습니다. 교수님께 수기 출석을 요청하세요.';
	const NETWORK = '출석하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	// 수기 출석 요청(003 AC17, AC19)
	const SENT = '요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.';
	const REJECTED = '수기 출석 요청이 받아들여지지 않았습니다. 교수님께 직접 말씀해 주세요.';
	let {
		classroomId,
		title,
		nickname,
		onGone = () => {},
		onWide = () => {}
	}: {
		classroomId: number;
		title: string;
		nickname: string;
		/** 입장이 끝났다(명단에서 빠짐, 로그인 끊김, AC44). 서버가 알려 준 이유. 이유 없이 닫혔으면 null. */
		onGone?: (message: string | null) => void;
		/** 수업 화면(슬라이드가 있는 화면)인지 알린다. 페이지가 이때만 넓은 화면에서 폭 제한을 푼다(010 AC15). 배치는 CSS가 정한다. */
		onWide?: (inClass: boolean) => void;
	} = $props();

	let snapshot = $state<ClassSnapshot | null>(null);
	// 채팅 / 자료 탭(004 AC1). 처음은 채팅. 회차가 바뀌어도 학생이 고른 탭을 둔다
	let tab = $state<'chat' | 'materials'>('chat');
	let unreadMaterials = $state(0);
	// 채팅 정보가 없는 수업 상태(채팅 이전 서버)는 빈 목록으로 보인다
	const NO_CHAT: LiveChat = { mode: 'free', on_projector: false, messages: [] };
	let past = $state<ClassSessionSummary[] | null>(null);
	// 미리 볼 수 있는 회차: 공개 묶음이 있는 예정 회차(AC49). 서버가 회차 순서로 준다
	let previews = $state<ClassSessionSummary[]>([]);
	let pastFailed = $state(false);
	let pastRequest = 0; // 늦게 온 예전 응답이 새 목록을 덮지 않게 요청마다 번호를 붙인다
	let announcement = $state(''); // 화면이 바뀐 것을 화면 낭독기에 알린다(늘 있는 알림 자리)
	let lastSent = ''; // 슬라이드에 마지막으로 보낸 위치. 같으면 다시 보내지 않는다
	let frame = $state<HTMLIFrameElement | null>(null);
	let send: DeckBridge | null = null;
	let classLive: ClassLive | null = null;
	let mainDeck = $state<DeckSnapshot>(EMPTY_DECK);

	// 슬라이드가 오래 준비되지 않으면(파일을 받지 못함, 애드온 문제) 불러오는 중에 머물지 않고 열 수 없다고 알린다
	const SLOW_MS = 15_000;
	let stalled = $state(false);
	$effect(() => {
		const f = frame;
		const ready = mainDeck.ready;
		untrack(() => (stalled = false));
		if (!f || ready) return;
		const timer = setTimeout(() => (stalled = true), SLOW_MS);
		return () => clearTimeout(timer);
	});
	let mode = $state<'follow' | 'browse'>('follow');
	let mine = $state<Position | null>(null); // 직접 넘겨 보는 위치
	// 지나온 슬라이드의 단계 수. 이전 슬라이드로 돌아가면 그 슬라이드의 마지막 단계로 간다.
	// 바뀌면 이전 위치도 다시 계산하도록 반응형 Map이다. 회차나 묶음이 바뀌면 비운다
	const seenClicks = new SvelteMap<number, number>();
	let nextButton = $state<HTMLButtonElement | null>(null);
	let prevButton = $state<HTMLButtonElement | null>(null);
	let waitingHeading = $state<HTMLElement | null>(null);
	// 다시 보는 회차. 끝나서 이어 보면 보던 곳에서, 목록에서 열면 처음부터. 수업이 시작되면 비운다
	let replay = $state<{ id: number; start: 'first' | 'last'; ended: boolean; takeFocus: boolean; preview?: boolean } | null>(
		null
	);
	// 초점이 수업 화면 안에 있었는가. 수업이 끝나 그 화면이 사라지면 초점을 다시 보기 제목으로 옮긴다
	let liveBox = $state<HTMLElement | null>(null);
	let focusInLive = false;
	// 비공개로 바뀌어 직접 넘겨 보다 교수 화면으로 돌아왔다는 안내(AC48). 다시 공개되거나 회차가 바뀌면 지운다
	let unpublished = $state(false);
	let heading = $state<HTMLElement | null>(null);
	// 초점이 넘기기 버튼들에 있었는가. 비공개로 바뀌어 버튼이 사라지면 초점을 수업 제목으로 옮긴다
	let controls = $state<HTMLElement | null>(null);
	let focusInControls = false;

	const liveState = $derived(snapshot?.state?.session.status === 'live' ? snapshot.state : null);
	// 연결이 끊겨 다시 붙는 중(오류 동작 "학생 연결이 끊김", C12). 화면은 마지막 상태 그대로 둔다
	const offline = $derived(snapshot?.status === 'reconnecting');
	// 끊겼다가 다시 붙으면 알린다(끊김 안내가 사라지는 것만으로는 읽히지 않는다)
	let wasOffline = false;
	$effect(() => {
		const now = offline;
		const status = snapshot?.status;
		if (now) wasOffline = true;
		else if (wasOffline && status === 'live') {
			wasOffline = false;
			untrack(() => announce('다시 연결되었습니다.'));
		}
	});
	const deck = $derived(liveState?.deck ?? null);
	const current = $derived(liveState?.current ?? null);
	// 직접 넘겨 볼 수 있는가: 공개 묶음이고 열 수 있을 때만(AC26, AC27)
	const browsable = $derived(!!deck?.available && deck.public);
	const waiting = $derived(!!snapshot?.loaded && !liveState);
	// 화면에 보일 위치: 따라가는 중이면 교수 위치, 아니면 내가 넘긴 위치
	const shown = $derived(mode === 'follow' ? current : (mine ?? current));
	// 슬라이드가 그 위치를 그렸는가. 그리기 전에는 단계 수를 몰라 넘기지 않는다(단계를 건너뛰지 않게)
	const settled = $derived(
		!!shown && mainDeck.position?.slide === shown.slide && mainDeck.position.click === shown.click
	);
	const clicksTotal = $derived(settled ? mainDeck.clicksTotal : null);
	const total = $derived(mainDeck.total ?? deck?.slide_count ?? null);
	const next = $derived(shown ? nextPosition(shown, clicksTotal, total) : null);
	const prev = $derived(shown ? prevPosition(shown, seenClicks) : null);
	const atStart = $derived(settled && !prev);
	const atEnd = $derived(settled && !next);
	// 처음과 끝, 슬라이드가 따라오는 중에는 흐리게 한다. 진짜 disabled는 쓰지 않는다(초점을 잃지 않게)
	const canMove = $derived(browsable && settled);

	$effect(() => {
		if (mainDeck.position && mainDeck.clicksTotal !== null) seenClicks.set(mainDeck.position.slide, mainDeck.clicksTotal);
	});

	// 비공개로 바뀌면(AC48) 직접 넘겨 보던 학생은 교수 화면으로 돌아가 따라간다. 다시 공개되면 안내를 지운다.
	// 넘기기 버튼이 사라지므로, 초점이 거기 있었으면 수업 제목으로 옮긴다
	let seen: { session: number | null; browsable: boolean } | null = null;
	$effect(() => {
		const now = { session: liveState?.session.id ?? null, browsable };
		const before = seen;
		seen = now;
		// 처음 열 때나 다른 회차가 시작될 때는 바뀐 것이 아니다
		if (!before || before.session !== now.session || before.browsable === now.browsable) return;
		untrack(() => {
			if (now.browsable) {
				unpublished = false;
				return;
			}
			// 넘겨 볼 수 없게 됐다(비공개, 또는 묶음을 열 수 없음): 직접 넘겨 보던 학생은 교수 화면으로 돌아간다
			if (mode === 'browse') {
				backToProfessor();
				if (deck?.available && !deck.public) {
					unpublished = true;
					announce(UNPUBLISHED);
				}
			}
			if (focusInControls) {
				focusInControls = false;
				// 버튼이 사라져 초점을 잃었을 때만 옮긴다(다른 곳을 쓰는 중이면 빼앗지 않는다)
				tick().then(() => {
					if (!document.activeElement || document.activeElement === document.body) heading?.focus();
				});
			}
		});
	});

	// 다시 보는 회차의 묶음이 바뀌거나(올리기·지우기 → session.updated) 공개 여부가 바뀌면(deck.updated) 다시 받는다(AC41)
	let replayRefresh = $state(0);
	let replayChatRefresh = $state(0);
	function onClassEvent(event: Record<string, unknown>) {
		// 기다리는 동안 교수가 예정 회차를 공개하거나 묶음을 바꾸면 목록(미리 볼 수 있는 회차)을 다시 받는다.
		// 다시 연결되거나(ready) resync가 오면 그 사이 놓친 바뀜이 있을 수 있어 다시 받는다
		if (waiting && ['deck.updated', 'session.updated', 'ready', 'resync'].includes(event.type as string))
			loadSessions(false);
		if (!replay) return;
		// 다시 연결되거나(ready) 서버가 놓친 알림 대신 resync를 보내면 놓친 것이 있을 수 있어 다시 받는다
		if (event.type === 'ready' || event.type === 'resync') replayRefresh += 1;
		else if (event.session_id === replay.id && (event.type === 'deck.updated' || event.type === 'session.updated'))
			replayRefresh += 1;
		// 다시 보는 회차의 채팅이 바뀌면(끝나기 직전에 쓴 글이 5초 뒤 공개됨, 끝난 뒤 숨김·복원) 채팅만 다시 받는다(004 AC8)
		else if (!replay.preview && event.session_id === replay.id && (event.type === 'chat.message' || event.type === 'chat.hidden'))
			replayChatRefresh += 1;
	}

	// 입장이 끝나면(goodbye 또는 4403으로 닫힘) 한 번만 알린다. 이 화면을 연 입장 페이지가 입장 화면으로 돌아간다(AC44)
	let goneTold = false;
	$effect(() => {
		if (snapshot?.status !== 'gone' || goneTold) return;
		goneTold = true;
		const message = snapshot.goodbye?.message ?? null;
		untrack(() => onGone(message));
	});

	// 003 출석코드 단계(AC10, AC11, AC15). 출석을 받는 동안 아직 결석이고, 수기 출석을 요청해 두지 않았으면 수업 화면 대신
	// 출석코드 단계를 본다. 요청이 거절됐으면 코드를 다시 넣을 수 있다. 입장 흐름 끝(채팅 이용 안내 다음)이든 수업 화면에
	// 있다가 창이 열렸든 같은 조건이다. 출석하거나 창이 닫히면 수업 화면으로 돌아간다(결과 안내는 T021)
	const attendance = $derived(liveState?.attendance ?? null);
	// 방금 코드로 출석했다. 서버의 다음 상태(attendance.mine, 다시 받기)가 올 때까지 단계를 닫아 두어 다시 누르지 않게 한다
	let justCheckedIn = $state(false);
	// 방금 수기 출석을 요청했다. 같은 까닭으로 서버의 다음 상태가 올 때까지 단계를 닫고 보냈다는 안내를 보인다
	let justRequested = $state(false);
	$effect(() => {
		void attendance; // 새 출석 상태가 오면 서버를 따른다
		untrack(() => {
			justCheckedIn = false;
			justRequested = false;
		});
	});
	const showStep = $derived(
		!justCheckedIn &&
			!justRequested &&
			!!attendance?.window?.open &&
			attendance.status === 'absent' &&
			(attendance.request ?? 'none') !== 'pending' &&
			attendance.request !== 'approved'
	);
	let stepHeading = $state<HTMLElement | null>(null);
	// 단계가 보였는가. 수업 상태를 받기 전(null)에는 정하지 않는다
	let wasStep: boolean | null = null;
	$effect(() => {
		const now = showStep;
		const ready = !!liveState;
		const before = wasStep;
		if (!ready) return;
		wasStep = now;
		if (before === now) return;
		untrack(() => {
			if (now) {
				// 단계로 왔다. 처음 열 때(입장 흐름 끝, 새로 고침)는 제목으로 초점만, 수업 화면에서 바뀌었으면 알리기도 한다
				if (before === false) announce('출석을 받고 있습니다. 출석코드를 입력하세요.');
				attendanceNotice = null; // 새 창: 지난 결과 안내는 지운다
				// 수기 출석 요청 창이 열려 있으면 초점을 빼앗지 않는다(창을 닫을 때 정한다)
				if (!requestOpen) void tick().then(() => stepHeading?.focus());
			} else if (before === true) {
				// 단계를 떠났다(출석함, 창이 닫힘). 결석인 채 창이 닫혔으면 AC14 안내를 남긴다(이미 다른 안내가 있으면 그대로)
				if (attendance?.status === 'absent' && !attendance.window?.open && !attendanceNotice)
					attendanceNotice = { tone: 'warning', text: CLOSED_NOTICE };
				// 초점이 사라진 단계에 남지 않게 수업 제목으로 옮긴다(요청 창이 열려 있으면 창을 닫을 때)
				if (!requestOpen) void tick().then(() => heading?.focus());
			}
		});
	});

	// 창이 시간이 지나 저절로 닫히면 서버는 알리지 않는다(마감 시각은 DB에 있다). 마감 시각(서버 시각)이 되면 수업 상태를
	// 다시 받아 창이 닫혔는지 확인한다. 서버 시각과의 차이는 마지막으로 받은 수업 상태의 server_now로 맞춘다
	let clockOffset = 0;
	// 채팅의 공개 대기 안내가 쓰는 서버 시각 차이. 채팅 탭이 출석 단계로 내려갔다 올라와도 처음 잰 값을 쓴다(004 T016)
	const chatClock: { serverNow: string | null; offset: number } = { serverNow: null, offset: 0 };
	$effect(() => {
		const sent = attendance?.server_now;
		if (sent) clockOffset = Date.parse(sent) - Date.now();
	});
	$effect(() => {
		const w = attendance?.window;
		if (!w?.open) return;
		const closesAt = Date.parse(w.closes_at);
		if (Number.isNaN(closesAt)) return;
		const delay = Math.max(0, closesAt - (Date.now() + untrack(() => clockOffset))) + CLOSE_GRACE_MS;
		const timer = setTimeout(() => classLive?.reload(), delay);
		return () => clearTimeout(timer);
	});

	// 같은 누름의 열쇠. 연결이 끊겨 답을 못 받았으면 같은 코드를 다시 보낼 때 같은 열쇠를 쓴다(서버가 처음 답을 준다,
	// 이미 출석했다고 잘못 안내하지 않게). 서버가 답했거나 코드를 바꾸면 새 열쇠다
	let pressKey: { code: string; key: string } | null = null;
	function keyFor(code: string): string {
		if (pressKey?.code === code) return pressKey.key;
		const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random());
		pressKey = { code, key };
		return key;
	}

	// 단계가 사라진 뒤에도 수업 화면에 남는 결과 안내. 회차가 바뀌면 지운다
	let attendanceNotice = $state<{ tone: 'info' | 'warning'; text: string } | null>(null);
	let noticeSession: number | null = null;
	$effect(() => {
		const id = liveState?.session.id ?? null;
		if (id !== noticeSession) {
			noticeSession = id;
			untrack(() => {
				attendanceNotice = null;
				wasAttended = null; // 다른 회차의 출석 상태와 견주어 읽지 않는다
				spokenAttended = false;
			});
		}
	});
	// 안내가 지금 상태와 맞지 않게 되면 지운다(리뷰): 출석 안내 뒤 교수님이 결석으로 바꿈, 마감 안내 뒤 출석·요청함
	$effect(() => {
		const done = attended;
		const asked = attendance?.request === 'pending';
		untrack(() => {
			const n = attendanceNotice;
			if (!n) return;
			if (n.tone !== 'warning' && !done && !justCheckedIn) attendanceNotice = null;
			else if (n.tone === 'warning' && (done || asked)) attendanceNotice = null;
		});
	});
	// 출석 완료 배지(AC12, AC19): 코드 출석이나 수기 출석. 요청이 남아 있어도 출석이 먼저다(T010 노트)
	const attended = $derived(attendance?.status === 'present' || attendance?.status === 'manual');
	// 출석이 인정되면(코드 출석, 교수의 수기 승인) 낭독 알림으로 한 번 읽는다(010 AC22). 처음 불러올 때 이미 출석이면 읽지 않고,
	// 코드를 보낸 응답에서 이미 읽었으면 서버의 다음 상태가 와도 다시 읽지 않는다
	let wasAttended: boolean | null = null;
	let spokenAttended = false;
	function announceAttended() {
		spokenAttended = true;
		announce(CHECKED_IN_SPOKEN);
	}
	$effect(() => {
		const now = attendance ? attended : null; // 아직 상태를 못 받았으면 비교하지 않는다
		untrack(() => {
			if (wasAttended === false && now === true && !spokenAttended) announceAttended();
			if (now === false) spokenAttended = false;
			wasAttended = now;
		});
	});
	// 요청 상태 안내(AC17, AC19). 지금 상태에서 정한다. 출석했으면 보이지 않는다(배지가 먼저)
	const requestNotice = $derived.by(() => {
		if (attended || !attendance) return null;
		if (attendance.request === 'rejected') return { tone: 'warning' as const, text: REJECTED };
		if (attendance.request === 'pending' || justRequested) return { tone: 'info' as const, text: SENT };
		return null;
	});
	// 화면의 안내 자리 하나에 보일 것: 요청 상태가 먼저, 없으면 결과 안내
	const shownNotice = $derived(requestNotice ?? attendanceNotice);
	// 수업 화면의 수기 출석 요청 버튼(AC14, AC17): 결석이고 아직 요청하지 않았으며 단계에 있지 않을 때
	const canRequest = $derived(
		!!attendance && attendance.status === 'absent' && (attendance.request ?? 'none') === 'none' && !justRequested
	);
	let requestOpen = $state(false);
	let requestSession: number | null = null; // 요청 창을 연 회차
	let requestOpener: HTMLElement | null = null;
	// 요청할 수 없게 되면(출석함, 다른 곳에서 보냄, 수업이 끝남, 다른 회차) 열린 요청 창을 닫는다(리뷰).
	// 창을 연 버튼이 사라졌을 수 있으므로 초점은 지금 화면의 제목으로 간다
	$effect(() => {
		if (!requestOpen) return;
		const stillOk = canRequest && liveState?.session.id === requestSession;
		if (stillOk) return;
		untrack(() => {
			requestOpen = false;
			void tick().then(() => (showStep ? stepHeading : heading)?.focus());
		});
	});
	let requestButton = $state<HTMLButtonElement | null>(null);

	function openRequest(opener: HTMLElement) {
		requestOpener = opener;
		requestSession = liveState?.session.id ?? null;
		requestOpen = true;
	}

	async function requestSent() {
		requestOpen = false;
		justRequested = true;
		attendanceNotice = null;
		classLive?.reload(); // 요청 상태를 확인한다(보통은 attendance.mine이 먼저 온다)
		await tick();
		heading?.focus(); // 연 버튼이 사라진다(단계가 닫히거나 버튼이 없어짐). 수업 제목으로
	}

	async function requestClosed() {
		requestOpen = false;
		await tick();
		// 연 버튼으로 돌려준다. 그사이 화면이 바뀌어 없으면 지금 화면의 요청 버튼이나 제목으로
		(requestOpener?.isConnected ? requestOpener : (requestButton ?? (showStep ? stepHeading : heading)))?.focus();
	}

	async function checkIn(code: string): Promise<StepOutcome | null> {
		const sessionId = liveState?.session.id;
		if (sessionId == null) return null;
		const key = keyFor(code);
		try {
			const res = await checkInAttendance(classroomId, sessionId, code, key);
			pressKey = null;
			if (res.already && res.status === 'absent') return { message: MARKED_ABSENT, clear: true };
			if (res.already) attendanceNotice = { tone: 'info', text: ALREADY };
			else announceAttended(); // 성공은 보이는 안내 없이 낭독 알림만(010 AC21, AC22)
			justCheckedIn = true;
			classLive?.reload(); // 출석 상태를 확인한다(보통은 attendance.mine이 먼저 와서 수업 화면으로 바뀐다)
			return null;
		} catch (e) {
			if (!(e instanceof ApiError)) return { message: NETWORK }; // 숫자를 남겨 같은 누름으로 다시 보낸다
			pressKey = null;
			if (e.status === 409) {
				// 마감됐거나 수업이 끝났다(AC14). 안내를 남기고 화면을 지금 상태로 맞춘다
				attendanceNotice = { tone: 'warning', text: e.message };
				classLive?.reload();
				return null; // 안내는 위의 알림 자리 하나에만 둔다(두 번 보이지 않게)
			}
			if (e.status === 429) {
				const seconds = Number(e.data?.retry_after);
				return { message: e.message, clear: true, lockSeconds: Number.isFinite(seconds) ? seconds : 60 };
			}
			return { message: e.message, clear: e.status === 422 };
		}
	}

	// 005 퀴즈 카드(AC16, AC30). 화면에 보이는 퀴즈 하나. 출석코드 단계에서는 보이지 않는다(사용자 결정, T020)
	const shownQuiz = $derived(liveState?.quiz && !isProfessorQuiz(liveState.quiz) ? liveState.quiz.shown : null);
	const openQuizId = $derived(!showStep && shownQuiz?.state === 'open' ? shownQuiz.id : null);
	// 결과가 보이는 카드의 번호와 그때 읽어 줄 글(AC30, 사용자 결정): 객관식은 맞음·틀림까지. 내 답을 모르면 알 때까지 기다린다
	const resultQuizId = $derived(
		!showStep && shownQuiz?.state === 'closed' && shownQuiz.result_shown && shownQuiz.result ? shownQuiz.id : null
	);
	const resultText = $derived.by(() => {
		if (resultQuizId === null || !shownQuiz) return null;
		if (shownQuiz.kind === 'short') return '결과가 공개되었습니다.';
		const v = verdict(shownQuiz);
		if (v === null) return null;
		return `결과가 공개되었습니다. ${v === 'correct' ? '맞았습니다.' : v === 'wrong' ? '틀렸습니다.' : '답을 내지 않았습니다.'}`;
	});
	// 퀴즈 낭독. 결과가 거두어지는 것과 다음 퀴즈가 열리는 것이 한 번에 오므로 결과를 먼저 처리한다(열림 안내가 지워지지 않게).
	// 단계에 가려진 카드는 보이게 될 때 새로 나타난 것으로 읽는다. 바뀌는 순간에만 쓰고 지운다(다른 수업 상태가 와도 글을 건드리지 않는다). 화면을 열 때 이미 보이던 것은 알리지 않는다.
	// 열림은 퀴즈 번호로 한 번만(내렸다 다시 보여도 다시 읽지 않는다), 결과는 나타날 때마다 한 번
	let quizAnnouncement = $state('');
	let speech = 0;
	function say(text: string) {
		const mine = ++speech;
		quizAnnouncement = '';
		// 앞의 안내가 남아 있어도 다시 읽히게 비웠다가 쓴다
		void tick().then(() => mine === speech && (quizAnnouncement = text));
	}
	function hush() {
		speech += 1;
		quizAnnouncement = '';
	}
	let seeded = false;
	let seenOpen: number | null = null;
	let spokenOpen: number | null = null;
	let seenResult: number | null = null;
	let waitingResult = false;
	$effect(() => {
		const open = openQuizId;
		const result = resultQuizId;
		const text = resultText;
		const live = !!liveState;
		untrack(() => {
			if (!live) {
				seeded = false;
				seenOpen = spokenOpen = seenResult = null;
				waitingResult = false;
				hush();
				return;
			}
			if (!seeded) {
				seeded = true;
				seenOpen = spokenOpen = open;
				seenResult = result;
				return;
			}
			if (result !== seenResult) {
				seenResult = result;
				waitingResult = result !== null;
				if (result === null) hush();
			}
			if (open !== seenOpen) {
				seenOpen = open;
				if (open === null) hush();
				else if (open !== spokenOpen) {
					spokenOpen = open;
					say('퀴즈가 열렸습니다.');
				}
			}
			if (waitingResult && text !== null) {
				waitingResult = false;
				say(text);
			}
		});
	});
	// 초점이 있던 카드가 사라지거나 다른 퀴즈로 바뀌면 초점을 수업 제목으로 옮긴다
	let quizBox = $state<HTMLElement | null>(null);
	$effect.pre(() => {
		void shownQuiz?.id;
		untrack(() => {
			if (!quizBox?.contains(document.activeElement)) return;
			void tick().then(() => {
				if (!document.activeElement || document.activeElement === document.body) heading?.focus();
			});
		});
	});

	/** 늘 있는 알림 자리에 쓴다. 같은 글이 다시 와도 바뀐 것으로 읽히게 비웠다가 쓴다. */
	function announce(text: string) {
		announcement = '';
		tick().then(() => (announcement = text));
	}

	function leftControls() {
		const box = controls;
		queueMicrotask(() => (focusInControls = !!box?.contains(document.activeElement)));
	}

	// 묶음이 바뀌면 예전 묶음의 단계 수를 버린다
	let deckId: number | null = null;
	$effect(() => {
		const id = deck?.id ?? null;
		if (id === deckId) return;
		deckId = id;
		untrack(() => seenClicks.clear());
	});

	// 다른 회차의 수업이 시작되면 따라가는 중에서 다시 시작한다
	let sessionId: number | null = null;
	$effect(() => {
		const id = liveState?.session.id ?? null;
		if (id === sessionId) return;
		const ended = sessionId;
		sessionId = id;
		untrack(() => {
			// 보던 수업이 끝났다: 같은 회차를 보던 곳에서 이어 본다(AC38). 새 수업이 시작되면 그쪽이 먼저다
			// 끝난 회차 목록에 없으면 시작이 취소된 것이다(AC56). 다시 볼 회차가 없으니 대기 화면으로 간다
			const known = snapshot?.endedSessionIds;
			const cancelled = id === null && ended !== null && !!known && !known.includes(ended);
			replay = id === null && ended !== null && !cancelled ? { id: ended, start: 'last', ended: true, takeFocus: focusInLive } : null;
			if (cancelled) {
				announce('지금 진행 중인 수업이 없습니다.');
				if (focusInLive) void tick().then(() => waitingHeading?.focus()); // 화면이 사라진다. 대기 화면 제목으로 옮긴다
			}
			focusInLive = false;
			if (replay) announce('수업이 끝났습니다.'); // 늘 있는 알림 자리라 화면 낭독기가 읽는다
			if (mode === 'browse') backToProfessor();
			seenClicks.clear();
			unpublished = false;
			focusInControls = false; // 화면이 사라질 때는 focusout이 오지 않는다
		});
	});

	/** 학생이 넘기려 했다. 공개 묶음의 처음·끝 안이면 따라가기를 풀고 한 단계 움직인다. 아니면 아무것도 하지 않는다. */
	function turn(direction: Direction) {
		if (!canMove) return;
		const target = direction === 'next' ? next : prev;
		if (!target) return; // 묶음의 처음·끝 밖: 움직이지 않고 따라가기도 그대로(AC26)
		if (mode === 'follow') setMode('browse');
		mine = target;
	}

	async function backToProfessor(moveFocus = false) {
		mine = null;
		setMode('follow');
		if (!moveFocus) return;
		await tick();
		(nextButton ?? prevButton)?.focus(); // 누른 버튼이 사라진다. 초점을 넘기기 버튼으로 옮긴다
	}

	function leftLive(event: FocusEvent) {
		const to = event.relatedTarget as Node | null;
		if (to && liveBox?.contains(to)) return;
		// 화면이 사라져 초점을 잃은 것이면 기억해 둔다. 학생이 다른 곳을 눌러 나간 것이면 잊는다
		const box = liveBox;
		queueMicrotask(() => {
			if (box?.isConnected) focusInLive = false;
		});
	}

	async function closeReplay() {
		replay = null;
		if (waiting) loadSessions(false); // 보는 동안 지워지거나 바뀐 회차가 목록에 남지 않게
		await tick();
		waitingHeading?.focus(); // 누른 버튼이 사라진다. 대기 화면의 제목으로 초점을 옮긴다
	}

	function setMode(next: 'follow' | 'browse') {
		mode = next;
		send?.setMode(next);
		classLive?.setMode(next); // 교수 화면의 현황(AC15)
	}

	function typing(target: EventTarget | null): boolean {
		const el = target as HTMLElement | null;
		return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
	}

	function onKey(event: KeyboardEvent) {
		// 다른 요소가 이미 처리한 키(가로 스크롤, 탭 목록 등)는 넘기지 않는다
		if (!liveState || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target))
			return;
		if (event.key === 'ArrowRight') turn('next');
		else if (event.key === 'ArrowLeft') turn('prev');
	}

	// 보일 위치로 간다: 따라가는 중이면 교수 위치(AC25, AC29), 직접 넘겨 보는 중이면 내 위치(교수가 넘겨도 그대로).
	// 위치가 그대로면(자료가 오는 등) 다시 보내지 않는다
	$effect(() => {
		const key = shown ? JSON.stringify(shown) : ''; // 먼저 읽어야 바뀔 때 다시 돈다
		if (!send || !shown || key === lastSent) return;
		lastSent = key;
		send.goto(shown);
	});

	// 대기에서 수업으로 바뀌면 알린다(AC23). 처음 열 때 이미 수업 중이면 알리지 않는다
	let wasWaiting = false;
	$effect(() => {
		if (waiting) wasWaiting = true;
		else if (liveState && wasWaiting) {
			wasWaiting = false;
			announce('수업이 시작되었습니다.');
		}
	});

	// 슬라이드 iframe이 생기면 다리를 잇는다
	$effect(() => {
		if (!frame) return;
		const win = frame;
		// 슬라이드 안에서 넘기려 한 것(밀기, ←·→)도 넘기기다(AC26)
		const bridge = connectDeck(() => win.contentWindow, { onIntent: (direction) => turn(direction) });
		const unsubscribe = bridge.subscribe((s) => (mainDeck = s));
		send = bridge;
		untrack(() => {
			bridge.setMode(mode);
			if (shown) bridge.goto(shown);
			lastSent = shown ? JSON.stringify(shown) : '';
		});
		return () => {
			unsubscribe();
			send = null;
			lastSent = '';
			mainDeck = EMPTY_DECK;
			bridge.stop();
		};
	});

	// 대기 화면이 될 때마다 회차 목록을 받는다(수업이 끝나 돌아와도 새 목록)
	$effect(() => {
		if (!waiting) return;
		untrack(() => loadSessions(true));
	});

	// 공개 묶음·공개 PDF 미리 받기(T038, 011 T020): 기다리는 동안 다음 수업의 공개 자료를 화면 변화 없이 받아 둔다.
	const prefetched = new Set<string>();
	$effect(() => {
		const target = waiting ? previews[0] : null;
		const d = target?.deck ?? null;
		if (!target || !d) return;
		const key = deckKey(d);
		if (prefetched.has(key)) return;
		prefetched.add(key);
		// 받지 못했으면(잠깐 끊김 등) 목록을 다시 받을 때 다시 해 본다
		void prefetchSlideSource({ classroomId, sessionId: target.id, deck: d }).then((ok) => {
			if (!ok) prefetched.delete(key);
		});
	});

	/** 회차 목록을 받는다. 처음이면 비우고, 다시 받을 때는 보던 목록을 그대로 둔다(깜빡이지 않게). */
	function loadSessions(fresh: boolean) {
		const request = ++pastRequest;
		if (fresh) {
			past = null;
			previews = [];
			pastFailed = false;
		}
		fetchClassSessions(classroomId)
			.then((list) => {
				if (request !== pastRequest) return;
				past = list.items.filter((s) => s.status === 'ended');
				previews = list.items.filter((s) => s.status === 'scheduled' && !!s.deck?.public && s.deck.available);
				pastFailed = false;
			})
			.catch(() => {
				// 보던 목록이 있으면 그대로 두고, 아직 아무것도 없으면 실패를 알린다(불러오는 중에 머물지 않게)
				if (request === pastRequest && past === null) pastFailed = true;
			});
	}

	// 넓은 화면(lg, 1024px 이상, app.css가 Tailwind 기본값을 그대로 쓴다)인지. 배치는 CSS가 정하고, 이 값은 채팅 목록이
	// 높이를 채울지(fill)만 정한다. 같은 요소의 클래스만 바뀌므로 창 크기를 바꿔도 입력 글이 유지된다(AC19)
	let wide = $state(false);
	onMount(() => {
		if (typeof matchMedia !== 'function') return;
		const query = matchMedia('(min-width: 1024px)');
		const update = () => (wide = query.matches);
		update();
		query.addEventListener('change', update);
		return () => query.removeEventListener('change', update);
	});

	// 수업 화면인지(대기·출석코드 단계·다시 보기가 아닌지) 페이지에 알린다
	const inClass = $derived(!!liveState && !showStep);
	$effect(() => {
		const value = inClass;
		untrack(() => onWide(value));
		return () => untrack(() => onWide(false));
	});

	onMount(() => {
		const live = connectClass(classroomId, { role: 'student', onEvent: onClassEvent });
		classLive = live;
		const unsubscribe = live.subscribe((s) => (snapshot = s));
		return () => {
			unsubscribe();
			live.stop();
			classLive = null;
		};
	});
</script>

<svelte:window onkeydown={onKey} />

<!-- 연결 끊김 안내: 위쪽에, 늘 있는 알림 자리라 화면 낭독기에도 읽힌다 -->
<!-- 비어 있을 때는 화면 흐름을 차지하지 않는다(자리는 늘 있어야 바뀔 때 읽힌다) -->
<div role="status" data-connection class={offline ? '' : 'sr-only'}>
	{#if offline}
		<p id="class-offline" class="alert alert-warning"><Icon name="warning-circle" />연결이 끊겼습니다. 다시 연결하는 중…</p>
	{/if}
</div>
<p role="status" data-class-status class="sr-only">{announcement}</p>
<p role="status" data-quiz-announce class="sr-only">{quizAnnouncement}</p>

<!-- 출석 결과 안내: 늘 있는 알림 자리. 출석코드 단계가 사라진 뒤 수업 화면 위에 남는다(AC12, AC14, AC16) -->
<div role="status" data-attendance-notice data-request-status class={shownNotice ? '' : 'sr-only'}>
	{#if shownNotice}
		<p
			class="alert {shownNotice.tone === 'warning' ? 'alert-warning' : 'alert-info'}"
		>
			<Icon name={shownNotice.tone === 'warning' ? 'warning-circle' : 'info-circle'} />
			{shownNotice.text}
		</p>
	{/if}
</div>

{#if liveState && showStep}
	{#key liveState.session.id}
		<AttendanceCodeStep
			classroom={title}
			session={liveState.session.title}
			onSubmit={checkIn}
			onRequest={canRequest ? openRequest : undefined}
			bind:heading={stepHeading}
		/>
	{/key}
{:else if liveState}
	<!-- 같은 마크업을 CSS로만 배치한다(010 AC15~AC20, plan "학생 넓은 화면"). 1024px(lg) 이상이면 두 열:
	     왼쪽 묶음(슬라이드, 따라가기 줄)과 오른쪽 묶음(수업 정보, 수기 출석 요청, 퀴즈 카드, 탭). 좁은 화면에서는 묶음이 풀려
	     (contents) 한 줄로 쌓이고, 조각마다 max-lg:order로 순서를 둔다: 슬라이드, 수업 정보, 따라가기 줄, 요청, 퀴즈, 탭.
	     수업 정보는 초점이 닿는 곳이 아니라서 DOM 순서와 달라도 초점 순서는 보이는 순서와 같다(AC20).
	     두 배치를 따로 그리지 않아 창 크기를 바꿔도 슬라이드 iframe과 채팅 입력이 그대로다(AC19) -->
	<div
		class="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-6"
		bind:this={liveBox}
		onfocusin={() => (focusInLive = true)}
		onfocusout={leftLive}
	>
		<div data-student-left class="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-3">
		<!-- 슬라이드(화면 폭, 16:9). 왼쪽 위에 아무것도 얹지 않는다. 넓은 화면에서는 열 폭과 창 높이(따라가기 줄과 여백 제외) 중 작은 쪽 -->
		{#if !deck}
			<p data-student-part="slide" class="rounded-md bg-foreground p-4 text-background max-lg:order-1">이번 수업은 슬라이드 없이 진행합니다. 자료를 확인하세요.</p>
		{:else if !deck.available}
			<p data-student-part="slide" class="rounded-md bg-foreground p-4 text-background max-lg:order-1">슬라이드를 열 수 없습니다. 자료는 계속 볼 수 있습니다.</p>
		{:else}
			{#key deckKey(deck)}
				<!-- 화면 폭 전체(AC24): 좁은 화면에서는 입장 화면의 옆 여백을 넘어선다 -->
				<div
					data-student-part="slide"
					class="relative -mx-6 aspect-video overflow-hidden bg-foreground max-lg:order-1 lg:mx-0 lg:w-[min(100%,calc((100dvh-8rem)*16/9))]"
				>
					<iframe bind:this={frame} use:frameFocus title="수업 슬라이드" src={slideSrc(deck, classroomId, liveState.session.id)} class="peer h-full w-full border-0"></iframe>
					<!-- 키보드로 슬라이드에 들어가면 보이는 링(primary 2px + 간격 2px, C14). iframe은 :focus가 걸리지 않아 표시로 그린다 -->
					<div data-frame-ring aria-hidden="true" class="pointer-events-none absolute inset-0 z-10 hidden rounded-[inherit] peer-data-[focused]:block" style="box-shadow: inset 0 0 0 2px var(--ring), inset 0 0 0 4px var(--background)"></div>
					{#if !mainDeck.ready}
						<!-- 느린 휴대폰: 슬라이드를 받는 동안. 그 사이에도 자료는 쓸 수 있다(오류 동작 "학생 휴대폰이 느림").
						     슬라이드 위를 가려 글자가 겹치지 않게 한다. 끝내 준비되지 않으면 열 수 없다고 알린다 -->
						<p class="absolute inset-0 flex items-center justify-center bg-foreground p-4 text-center text-sm text-background">
							{stalled ? '슬라이드를 열 수 없습니다. 자료는 계속 볼 수 있습니다.' : '슬라이드를 불러오는 중…'}
						</p>
					{/if}
				</div>
			{/key}
		{/if}

		<!-- 따라가기 줄(AC24, AC26~AC28). 상태 글은 바뀔 때 화면 낭독기에도 읽힌다 -->
		<div data-student-part="follow" class="flex flex-col gap-2 max-lg:order-3">
			<p role="status" class="flex items-center gap-2 text-sm font-medium">
				<Icon name="presentation" class="size-4" />
				{#if mode === 'browse'}
					직접 넘겨 보는 중 · 교수 화면은 {current?.slide}번 슬라이드입니다.
				{:else if deck?.available && !deck.public}
					교수 화면 따라가는 중 · 교수님이 슬라이드를 공개하면 직접 넘겨 볼 수 있습니다.
				{:else}
					교수 화면 따라가는 중
				{/if}
			</p>
			{#if unpublished}<p class="text-sm">{UNPUBLISHED}</p>{/if}
			{#if browsable}
				<div
					class="flex flex-wrap items-center gap-2"
					bind:this={controls}
					onfocusin={() => (focusInControls = true)}
					onfocusout={leftControls}
				>
					<!-- 흐림은 처음·끝에서만 보인다. 슬라이드가 따라오는 잠깐은 누른 것만 받지 않는다(깜빡이지 않게) -->
					<button
						type="button"
						class="btn btn-outline {atStart ? 'opacity-50' : ''}"
						bind:this={prevButton}
						aria-disabled={!canMove || atStart}
						onclick={() => turn('prev')}>이전</button
					>
					<button
						type="button"
						class="btn btn-outline {atEnd ? 'opacity-50' : ''}"
						bind:this={nextButton}
						aria-disabled={!canMove || atEnd}
						onclick={() => turn('next')}>다음</button
					>
					{#if mode === 'browse'}
						<button type="button" class="btn btn-default" onclick={() => backToProfessor(true)}>교수 화면으로</button>
					{/if}
				</div>
			{/if}
		</div>
		</div>
		<div data-student-right class="contents lg:flex lg:h-[max(32rem,calc(100dvh-2rem))] lg:min-h-0 lg:min-w-0 lg:flex-col lg:gap-4">
		<!-- 수업 정보 줄 -->
		<div data-student-part="info" class="flex flex-col gap-0.5 max-lg:order-2">
			<h1 bind:this={heading} tabindex="-1" class="text-lg leading-tight font-bold break-all outline-none">{title}</h1>
			<p class="flex flex-wrap items-center gap-2 text-sm">
				{liveState.session.title}
				{#if attended}
					<span data-attendance-badge class="badge badge-success"><Icon name="check" />출석 완료</span>
				{/if}
			</p>
			<p class="flex items-center gap-1 text-sm">
				<Icon name="user" class="size-4" /><span class="text-muted-foreground">내 닉네임</span>
				<span class="font-medium">{nickname}</span>
			</p>
		</div>
		{#if canRequest}
			<!-- 코드를 넣지 못했을 때(마감 뒤 포함, AC14) 수기 출석을 요청한다(AC17) -->
			<button
				type="button"
				data-student-part="request"
				class="btn btn-outline self-start max-lg:order-4"
				bind:this={requestButton}
				onclick={(e) => openRequest(e.currentTarget)}
			>
				수기 출석 요청
			</button>
		{/if}

		<!-- 퀴즈 카드(005 AC16): 밑줄 탭 위. 퀴즈마다 새로 그린다 -->
		{#if shownQuiz}
			<div data-student-part="quiz" bind:this={quizBox} class="max-lg:order-5">
				{#key shownQuiz.id}
					<StudentQuiz
						{classroomId}
						sessionId={liveState.session.id}
						quiz={shownQuiz}
						{offline}
						offlineNotice="class-offline"
						onAnswered={(quizId, answer) => classLive?.setMine(quizId, answer)}
						onStale={() => classLive?.reload()}
					/>
				{/key}
			</div>
		{/if}

		<!-- 밑줄 탭 채팅 / 자료(004 AC1, 처음은 채팅). 두 패널 모두 그려 둔다(bits-ui는 닫힌 패널을 hidden으로 둔다):
		     닫힌 자료 탭도 새 자료를 세고 알린다(002 AC33). 회차가 바뀌면 새로 시작한다(새 회차의 항목을 '새 자료'로 세지 않게) -->
		{#key liveState.session.id}
			<Tabs.Root bind:value={tab} data-student-part="tabs" class="gap-3 max-lg:order-6 lg:min-h-64 lg:flex-1">
				<Tabs.List class="w-full">
					<Tabs.Trigger value="chat" class="flex-1"><Icon name="chat-bubble" class="size-4" />채팅</Tabs.Trigger>
					<Tabs.Trigger value="materials" class="flex-1">
						<Icon name="page" class="size-4" />자료
						{#if unreadMaterials > 0}<span class="badge badge-info">새 자료 {unreadMaterials}</span>{/if}
					</Tabs.Trigger>
				</Tabs.List>
				<!-- 채팅 패널 안의 목록이 Tab으로 닿으므로 패널 자체는 Tab 정지점이 아니다(같은 곳에 두 번 멈추지 않게, 리뷰) -->
				<Tabs.Content value="chat" tabindex={-1} class="lg:min-h-0 lg:flex-1">
					{@const chatSession = liveState.session.id}
					<StudentChat
						chat={liveState.chat ?? NO_CHAT}
						active={tab === 'chat'}
						{classroomId}
						sessionId={chatSession}
						{offline}
						offlineNotice="class-offline"
						onPosted={(message, sent) => classLive?.putChat(sent, message)}
						onRefused={() => classLive?.reload()}
						onLoadOlder={(beforeMerge) => classLive?.loadOlder(beforeMerge) ?? Promise.resolve('none')}
						clockSync={chatClock}
						fill={wide}
					/>
				</Tabs.Content>
				<Tabs.Content value="materials" class="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
					<MaterialsPanel items={liveState.items} shown={tab === 'materials'} bind:unread={unreadMaterials} />
				</Tabs.Content>
			</Tabs.Root>
		{/key}
		</div>
	</div>
{:else if replay}
	{#key replay.id}
		<ReplayView
			{classroomId}
			sessionId={replay.id}
			start={replay.start}
			ended={replay.ended}
			takeFocus={replay.takeFocus}
			refresh={replayRefresh}
			chatRefresh={replayChatRefresh}
			preview={replay.preview}
			onAnnounce={announce}
			onBack={closeReplay}
		/>
	{/key}
{:else}
	<!-- 입장 완료와 대기(AC23, 001 AC28) -->
	<div class="flex flex-col gap-1">
		<span class="flex items-center gap-1.5 text-sm font-medium text-success-text">
			<Icon name="check" class="size-4" />입장했습니다
		</span>
		<h1 bind:this={waitingHeading} tabindex="-1" class="text-2xl leading-tight font-bold break-all outline-none">{title}</h1>
	</div>
	<NicknameCard {nickname} />
	{#if snapshot?.loadError && !snapshot.loaded}
		<ErrorNotice title={snapshot.loadError} hint="잠시 뒤 자동으로 다시 불러옵니다." />
	{:else if !waiting}
		<p class="text-sm text-muted-foreground">수업을 불러오는 중…</p>
	{:else}
		<p>지금 진행 중인 수업이 없습니다. 수업이 시작되면 이 화면이 바뀝니다.</p>
		{#if previews.length > 0}
			<!-- 미리 볼 수 있는 회차(AC49): 공개 묶음이 있는 예정 회차. 없으면 이 목록은 보이지 않는다 -->
			<section class="flex flex-col gap-2" aria-labelledby="preview-heading">
				<h2 id="preview-heading" class="text-base font-semibold">미리 볼 수 있는 회차</h2>
				<ul class="flex flex-col gap-2" aria-labelledby="preview-heading">
					{#each previews as s (s.id)}
						<li class="flex items-center justify-between gap-2 rounded-md border border-border p-3 text-sm">
							<span class="font-medium">{s.title}</span>
							<button
								type="button"
								class="btn btn-outline shrink-0"
								aria-label="{s.title} 미리 보기"
								onclick={() => (replay = { id: s.id, start: 'first', ended: false, takeFocus: true, preview: true })}
								>미리 보기</button
							>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		<section class="flex flex-col gap-2" aria-labelledby="past-heading">
			<h2 id="past-heading" class="text-base font-semibold">지난 회차</h2>
			{#if pastFailed}
				<p class="text-sm text-muted-foreground">지난 회차를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.</p>
			{:else if past === null}
				<p class="text-sm text-muted-foreground">목록을 불러오는 중…</p>
			{:else if past.length === 0}
				<p class="text-sm text-muted-foreground">아직 끝난 회차가 없습니다.</p>
			{:else}
				<ul class="flex flex-col gap-2" aria-labelledby="past-heading">
					{#each past as s (s.id)}
						<li class="flex items-center justify-between gap-2 rounded-md border border-border p-3 text-sm">
							<span class="flex flex-col">
								<span class="font-medium">{s.title}</span>
								{#if s.ended_at}<span class="text-muted-foreground">{dateTime(s.ended_at)}</span>{/if}
							</span>
							<button
								type="button"
								class="btn btn-outline shrink-0"
								aria-label="{s.title} 다시 보기"
								onclick={() => (replay = { id: s.id, start: 'first', ended: false, takeFocus: true })}>다시 보기</button
							>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
{/if}

{#if requestOpen && liveState}
	<AttendanceRequestDialog
		{classroomId}
		sessionId={liveState.session.id}
		onSent={requestSent}
		onClose={requestClosed}
		onStale={() => classLive?.reload()}
	/>
{/if}
