<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, postChat } from '#lib/api.js';
	import { CHAT_MAX, chatLength, type ChatMessage } from '#lib/chat.js';
	import Icon from './Icon.svelte';

	// 채팅 입력 줄(004). 학생(T016)과 교수(T020) 화면이 같이 쓴다. 길이 규칙(AC3)은 둘이 같고(1~200자),
	// 보내기 간격(AC4)·읽기 전용(AC9)은 서버가 학생에게만 적용한다. 그 거절 안내는 서버 문구 그대로 보인다.
	// 보낸 글은 응답으로 받은 그대로 onPosted로 넘긴다. 목록에 넣는 일은 classLive.putChat이 한다(T014).
	// 보내지 못하면 글을 남기고 이유를 보인다(C12).
	let {
		classroomId,
		sessionId,
		readOnly = false,
		offline = false,
		describedBy,
		onPosted = () => {},
		onRefused
	}: {
		classroomId?: number;
		sessionId?: number;
		/** 쓸 수 없다(학생의 읽기 전용). 입력 칸을 읽기만 하게 둔다 */
		readOnly?: boolean;
		/** 연결이 끊겼다. 보내지 않는다(글은 남는다) */
		offline?: boolean;
		/** 입력과 보내기가 막힌 이유(읽기 전용·연결 끊김 안내)의 id들. 화면 낭독기가 이어 읽는다 */
		describedBy?: string;
		/** 보낸 글(응답)과 보낸 회차. 회차는 누를 때 잡는다(응답이 회차가 바뀐 뒤에 와도 보낸 회차의 목록에 넣게) */
		onPosted?: (message: ChatMessage, sessionId: number) => void;
		/** 서버의 거절(4xx)을 부모가 따로 다루면 true를 돌려준다. 그러면 입력 줄 아래에 안내를 보이지 않는다 */
		onRefused?: (error: ApiError) => boolean;
	} = $props();
	const uid = $props.id();

	const RANGE = `글은 1~${CHAT_MAX}자로 써 주세요.`;
	const NOT_SENT = '글을 보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';

	let text = $state('');
	let error = $state('');
	let invalid = $state(false);
	let sending = false;
	const blocked = $derived(readOnly || offline);
	const length = $derived(chatLength(text));
	const left = $derived(CHAT_MAX - length);
	const describe = (own: string) => [own, describedBy].filter(Boolean).join(' ') || undefined;

	// 같은 글을 연결 문제로 다시 보낼 때만 같은 누름 번호를 쓴다. 서버가 처음 글을 돌려주므로 두 번 기록되지 않는다.
	// 글을 고치거나, 보냈거나, 서버가 답했으면 새 번호다(고친 글을 같은 번호로 보내면 예전 글이 돌아온다)
	let clientKey = '';
	function newKey(): string {
		// crypto.randomUUID는 보안 연결에서만 있다. getRandomValues는 어디서나 된다(SendPanel과 같다)
		const bytes = crypto.getRandomValues(new Uint8Array(16));
		return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	}

	// 같은 안내가 다시 나도 알림 자리가 바뀌어야 다시 읽힌다. 한 번 비우고 채운다(리뷰)
	async function showError(message: string) {
		error = '';
		await tick();
		error = message;
	}

	function onInput() {
		clientKey = '';
		error = '';
		invalid = false;
	}
	// 한글 조합을 마치는 Enter로 글이 반쯤 보내지지 않게 한다
	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending || blocked || classroomId === undefined || sessionId === undefined) return;
		if (length < 1 || length > CHAT_MAX) {
			invalid = true;
			await showError(RANGE);
			return;
		}
		const body = text;
		const sentSession = sessionId;
		clientKey ||= newKey();
		sending = true;
		let message: ChatMessage;
		try {
			message = await postChat(classroomId, sentSession, { body, client_key: clientKey });
			clientKey = '';
			if (text === body) text = '';
			error = '';
		} catch (e) {
			// 연결이 끊겼거나 프록시가 5xx로 답했으면 서버가 글을 기록했는지 모른다. 같은 번호로 다시 보내게 둔다(오류 표)
			if (!(e instanceof ApiError) || e.status >= 500) {
				await showError(NOT_SENT);
				return;
			}
			clientKey = '';
			if (onRefused?.(e)) {
				error = '';
			} else {
				invalid = e.status === 422;
				await showError(e.message);
			}
			return;
		} finally {
			sending = false;
		}
		// 보낸 뒤의 일(목록에 넣기)은 try 밖이다. 여기서 난 오류가 "보내지 못했습니다"로 보이지 않게(리뷰)
		onPosted(message, sentSession);
	}
</script>

<form onsubmit={submit} class="flex flex-col gap-1.5" novalidate>
	<div class="flex gap-2">
		<label for="{uid}-input" class="sr-only">채팅 입력</label>
		<input
			id="{uid}-input"
			type="text"
			bind:value={text}
			oninput={onInput}
			onkeydown={onKeydown}
			readonly={readOnly}
			autocomplete="off"
			enterkeyhint="send"
			aria-invalid={invalid || left < 0 ? 'true' : undefined}
			aria-describedby={describe(`${uid}-count ${uid}-error`)}
			class="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none read-only:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive-strong"
		/>
		<button
			type="submit"
			aria-disabled={blocked ? 'true' : 'false'}
			aria-describedby={describe('')}
			class="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
		>
			<Icon name="send" class="size-4" />
			보내기
		</button>
	</div>
	<div class="flex items-start justify-between gap-3 text-xs">
		<p id="{uid}-error" data-chat-error role="alert" class="font-medium text-destructive-strong">{error}</p>
		<!-- 쓴 글자 수/최대(사용자 결정 2026-12-03). 넘치면 파괴색. "12/200"은 낭독이 어색해 말로 된 글을 따로 둔다 -->
		<p id="{uid}-count" data-count class="shrink-0 tabular-nums {left < 0 ? 'font-medium text-destructive-strong' : 'text-muted-foreground'}">
			<span aria-hidden="true">{length}/{CHAT_MAX}</span><span class="sr-only">{CHAT_MAX}자 중 {length}자</span>
		</p>
	</div>
</form>
