<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { ApiError, answerQuiz } from '#lib/api.js';
	import { chatLength } from '#lib/chat.js';
	import { shortChoices, verdict as verdictOf, type MyAnswer, type ShownQuiz } from '#lib/quiz.js';
	import Icon from './Icon.svelte';
	import PublicQuizResult from './PublicQuizResult.svelte';

	// 학생 수업 화면의 퀴즈 카드(005 T020, AC16, AC17). 밑줄 탭 위에 놓인다. 퀴즈마다 새로 그린다(부모가 퀴즈 번호로 키를 둔다).
	// 낸 답의 진실은 서버에서 받은 `quiz.mine` 하나다. 이 컴포넌트는 고르는 중인 답(draft)만 들고 있다.
	// 응답 수와 분포는 없다(AC20). 마감하면 입력이 막히고 내 최종 답이 보인다(AC18, T021). 교수가 결과를 보이면 고르기와 버튼을 거두고
	// 정답과 보호한 결과(`PublicQuizResult`), 내 답과 맞음·틀림이 보인다(AC19). 내 답을 아직 모르면(`mine` undefined) 그 줄들은 그리지 않는다
	let {
		classroomId,
		sessionId,
		quiz,
		offline = false,
		offlineNotice,
		onAnswered = () => {},
		onStale = () => {}
	}: {
		classroomId: number;
		sessionId: number;
		quiz: ShownQuiz;
		offline?: boolean;
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 답 내기가 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
		/** 서버가 받은 내 최종 답. 부모가 수업 상태에 넣는다(`classLive.setMine`) */
		onAnswered?: (quizId: number, mine: MyAnswer) => void;
		/** 서버가 거절했다(마감 등). 부모가 수업 상태를 다시 받는다 */
		onStale?: () => void;
	} = $props();
	const uid = $props.id();

	const MAX = 100; // 단답 글자 수(코드 포인트). 서버와 같이 NFC·앞뒤 공백 제거 뒤에 센다
	const SENT = '답을 냈습니다. 마감 전까지 바꿀 수 있습니다.';
	const CLOSED = '퀴즈가 마감되었습니다.';
	const EMPTY = '답을 고르거나 써 주세요.';
	const LONG = `답은 1~${MAX}자로 써 주세요.`;
	const NOT_SENT = '답을 보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';

	const tidy = (value: string) => value.normalize('NFC').trim();
	const closed = $derived(quiz.state !== 'open');
	const resultView = $derived(closed && quiz.result_shown && !!quiz.result);
	const verdict = $derived(verdictOf(quiz));
	const mine = $derived(quiz.mine ?? null);
	const mineLabel = $derived(
		quiz.kind === 'short' ? (mine?.text ?? '') : (quiz.choices.find((c) => c.id === mine?.choice_id)?.label ?? '')
	);
	const twoColumns = $derived(shortChoices(quiz.choices.map((c) => c.label)));

	let picked = $state<number | null>(untrack(() => quiz.mine?.choice_id ?? null));
	let text = $state(untrack(() => quiz.mine?.text ?? ''));
	// 학생이 고르거나 고쳤는가. 아니면 다시 받은 내 답(다시 연결, 다른 기기)을 따른다
	let touched = $state(false);
	$effect.pre(() => {
		const choice = mine?.choice_id ?? null;
		const written = mine?.text ?? '';
		if (touched) return;
		picked = choice;
		text = written;
	});

	const changed = $derived(
		!!mine && (quiz.kind === 'choice' ? picked !== mine.choice_id : tidy(text) !== mine.text)
	);
	const left = $derived(MAX - chatLength(text));

	let error = $state('');
	let blank = $state(false); // 같은 안내도 다시 읽히게 상태 줄을 한 번 비운다
	const status = $derived(blank ? '' : closed ? CLOSED : mine ? SENT : '');
	const blocked = $derived(offline || closed);
	// 답을 보냈는데 서버가 받았는지 모르는 때가 있었다
	let unsure = false;
	let title = $state<HTMLElement | null>(null);
	let card = $state<HTMLElement | null>(null);
	let choices = $state<HTMLFieldSetElement | null>(null);
	// 마감되는 순간. DOM이 바뀌기 전이라 초점이 어디 있었는지 알 수 있다
	let wasClosed = untrack(() => closed);
	$effect.pre(() => {
		const now = closed;
		const before = wasClosed;
		wasClosed = now;
		if (!now || before) return;
		untrack(() => {
			touched = false; // 내지 않은 고름은 거둔다. 낸 답만 남는다
			// "다시 눌러 주세요" 같은 안내는 맞지 않는다. 서버의 마감 안내는 남긴다
			if ([NOT_SENT, EMPTY, LONG].includes(error)) error = '';
			if (unsure) {
				unsure = false;
				onStale(); // 서버가 받았을 수 있다. 최종 답을 다시 받는다
			}
			// 선택지가 막히면 초점이 본문으로 빠져 화살표 키가 슬라이드를 넘긴다. 카드 제목으로 옮긴다
			if (choices?.contains(document.activeElement)) void tick().then(() => title?.focus());
		});
	});

	// 결과가 나타나면 고르기와 버튼이 사라진다. 초점이 거기 있었으면 카드 제목으로 옮긴다
	let wasResult = untrack(() => resultView);
	$effect.pre(() => {
		const now = resultView;
		const before = wasResult;
		wasResult = now;
		if (!now || before) return;
		untrack(() => {
			if (card?.contains(document.activeElement)) void tick().then(() => title?.focus());
		});
	});

	// 같은 답을 연결 문제로 다시 보낼 때만 같은 누름 번호를 쓴다. 서버는 같은 번호에 처음 답을 돌려준다
	let clientKey = '';
	function newKey(): string {
		// crypto.randomUUID는 보안 연결에서만 있다. getRandomValues는 어디서나 된다(ChatInput과 같다)
		const bytes = crypto.getRandomValues(new Uint8Array(16));
		return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	}

	function edited() {
		touched = true;
		clientKey = '';
		error = '';
	}

	async function showError(message: string) {
		error = '';
		await tick();
		error = message;
	}

	// 한글 조합을 마치는 Enter로 글이 반쯤 보내지지 않게 한다
	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
	}

	let sending = false;
	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending || blocked) return;
		let answer: { choice_id: number } | { text: string };
		if (quiz.kind === 'choice') {
			if (picked === null) return showError(EMPTY);
			answer = { choice_id: picked };
		} else {
			const length = chatLength(text);
			if (length < 1) return showError(EMPTY);
			if (length > MAX) return showError(LONG);
			answer = { text };
		}
		const quizId = quiz.id;
		const draft = { picked, text };
		// 같은 번호로 다시 보내면 서버는 그 누름의 처음 답을 준다. 그 뒤 다른 기기에서 바꿨을 수 있다
		const again = clientKey !== '';
		clientKey ||= newKey();
		sending = true;
		let accepted: MyAnswer;
		try {
			accepted = await answerQuiz(classroomId, sessionId, quizId, { ...answer, client_key: clientKey });
		} catch (e) {
			// 연결이 끊겼거나 프록시가 5xx로 답했으면 서버가 답을 기록했는지 모른다. 같은 번호로 다시 보내게 둔다(오류 표)
			if (!(e instanceof ApiError) || e.status >= 500) {
				if (closed) return onStale(); // 다시 누를 수 없다. 서버의 최종 답을 받는다
				unsure = true;
				return await showError(NOT_SENT);
			}
			unsure = false;
			clientKey = '';
			await showError(e.message);
			onStale();
			return;
		} finally {
			sending = false;
		}
		clientKey = '';
		unsure = false;
		error = '';
		blank = !closed; // 마감 안내는 이미 읽혔다
		// 보내는 사이에 답을 고쳤으면 고친 것을 둔다
		if (picked === draft.picked && text === draft.text) touched = false;
		onAnswered(quizId, accepted);
		if (again) onStale();
		await tick();
		blank = false;
	}
</script>

<section bind:this={card} data-quiz-card aria-labelledby="{uid}-title" class="flex flex-col gap-2 rounded-lg border border-border p-3">
	<h2 bind:this={title} id="{uid}-title" tabindex="-1" class="flex items-center gap-1.5 text-sm font-semibold outline-none">
		<Icon name="help-circle" class="size-4" />퀴즈
	</h2>
	{#snippet myAnswer()}
		<!-- 내 최종 답(AC18, AC19). 아직 모르면(undefined) 아무것도 그리지 않는다. 답을 내지 않았다고 잘못 알리지 않게 -->
		{#if quiz.mine === null}
			<p data-quiz-none class="text-sm">답을 내지 않았습니다.</p>
		{/if}
	{/snippet}
	{#if resultView}
		<p class="font-medium break-words">{quiz.prompt}</p>
		<PublicQuizResult {quiz} />
		{#if mine}
			<p data-quiz-mine class="flex items-start gap-1.5 text-sm">
				<Icon name="user" class="mt-0.5 size-4 shrink-0" />
				<span class="min-w-0 break-words"><span class="font-medium">내 답:</span> {mineLabel}</span>
			</p>
		{/if}
		{@render myAnswer()}
		{#if verdict === 'correct' || verdict === 'wrong'}
			<p
				data-quiz-verdict
				class="flex items-center gap-1 text-sm font-semibold {verdict === 'correct' ? 'text-success-text' : 'text-destructive-strong'}"
			>
				<Icon name={verdict === 'correct' ? 'check' : 'xmark'} class="size-4" />{verdict === 'correct' ? '맞았습니다' : '틀렸습니다'}
			</p>
		{/if}
		<!-- 결과가 나타나는 순간의 낭독은 수업 화면의 알림 자리가 한다. 여기는 글만 보인다(글이 든 채 새로 생긴 알림 자리가 겹쳐 읽히지 않게) -->
		<p data-quiz-status class="flex items-center gap-1 text-sm font-medium"><Icon name="lock" class="size-4 shrink-0" />{status}</p>
	{:else}
	<form class="flex flex-col gap-2" novalidate onsubmit={submit}>
		{#if quiz.kind === 'choice'}
			<fieldset bind:this={choices} class="min-w-0" disabled={closed} aria-describedby="{uid}-error">
				<legend class="mb-2 font-medium break-words">{quiz.prompt}</legend>
				<!-- 선택지가 모두 짧으면 두 칸(T013): 390×844에서 답 내기가 한 화면에 보인다 -->
				<div data-quiz-choices class="grid gap-2 {twoColumns ? 'grid-cols-2' : 'grid-cols-1'}">
					{#each quiz.choices as choice (choice.id)}
						<label
							class="flex min-h-11 min-w-0 items-center gap-2 rounded-md border border-input px-2 py-1 has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background"
						>
							<input
								type="radio"
								name="{uid}-choice"
								value={choice.id}
								checked={picked === choice.id}
								onchange={() => {
									picked = choice.id;
									edited();
								}}
								class="size-5 shrink-0 accent-primary outline-none"
							/>
							<span class="min-w-0 flex-1 break-words">{choice.label}</span>
							{#if mine?.choice_id === choice.id}
								<span class="flex shrink-0 items-center gap-0.5 text-xs font-medium">
									<Icon name="check" class="size-4" />내 답
								</span>
							{/if}
						</label>
					{/each}
				</div>
			</fieldset>
		{:else}
			<label for="{uid}-text" class="font-medium break-words">{quiz.prompt}</label>
			<input
				id="{uid}-text"
				type="text"
				bind:value={text}
				oninput={edited}
				onkeydown={onKeydown}
				readonly={closed}
				autocomplete="off"
				aria-invalid={left < 0 ? 'true' : undefined}
				aria-describedby="{uid}-count {uid}-error"
				class="h-11 min-w-0 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none read-only:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive-strong"
			/>
			<p
				id="{uid}-count"
				data-quiz-count
				class="self-end text-xs tabular-nums {left < 0 ? 'font-medium text-destructive-strong' : 'text-muted-foreground'}"
			>
				{left < 0 ? `${-left}자 넘음` : `${left}자 남음`}
			</p>
			{#if mine?.text}
				<p data-quiz-mine class="flex items-start gap-1.5 text-sm">
					<Icon name="user" class="mt-0.5 size-4 shrink-0" />
					<span class="min-w-0 break-words"><span class="font-medium">내 답:</span> {mine.text}</span>
				</p>
			{/if}
		{/if}
		<!-- 상태 줄과 오류는 늘 있는 알림 자리다. 비어 있으면 화면 흐름을 차지하지 않는다 -->
		{#if closed}{@render myAnswer()}{/if}
		<p role="status" data-quiz-status class={status ? 'flex items-center gap-1 text-sm font-medium' : 'sr-only'}>
			{#if status}<Icon name={closed ? 'lock' : 'check'} class="size-4 shrink-0" />{/if}{status}
		</p>
		<p id="{uid}-error" role="alert" class={error ? 'text-sm font-medium text-destructive-strong' : 'sr-only'}>{error}</p>
		<button
			type="submit"
			class="btn btn-default h-11 w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
			aria-disabled={blocked ? 'true' : 'false'}
			aria-describedby={offline ? offlineNotice : undefined}
		>
			{changed ? '답 바꾸기' : '답 내기'}
		</button>
	</form>
	{/if}
</section>
