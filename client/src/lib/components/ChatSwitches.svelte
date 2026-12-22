<script lang="ts">
	import { ApiError, saveChatSettings } from '#lib/api.js';
	import type { ChatMode, LiveChat } from '#lib/chat.js';
	import Icon, { type IconName } from './Icon.svelte';

	// 교수 수업 화면 위쪽 줄의 채팅 조작(004 T021, 007 T011): 채팅 모드 3단(자유·승인제·읽기 전용, 007 AC1)과
	// 프로젝터에 채팅 표시(AC20, 처음 꺼짐). 누르면 확인 없이 바로 바꿔 보이고 그 값만 서버로 보낸다. 실패하면 원래 값으로
	// 되돌리고 이유를 알린다(C12). 이유는 부모가 위쪽 줄 밖(끊김 안내 아래)에 보인다(onProblem). 위쪽 줄 안에 두면 버튼들이 밀린다(리뷰).
	// 다른 화면에서 바뀌면(chat.settings, classLive가 chat과 회차 version에 반영) 따른다. 회차가 바뀌면 부모가 새로 그린다({#key}).
	// 모드 선택은 라디오 그룹이다: 아이콘·글·색으로 구분하고(자유=정보색, 승인제·읽기 전용=경고색) 선택된 항목에는 체크가 더 붙는다(AC31).
	// 화살표 키는 초점만 옮기고 누르거나 Space·Enter를 해야 고른다. 지나가는 것만으로 모드가 바뀌면 승인제를 스쳐 갈 때
	// 공개 대기 글이 승인 대기로 바뀌기 때문이다. 키 입력은 위로 올리지 않아 슬라이드 넘김과 겹치지 않는다.
	// 프로젝터 스위치 모양은 DeckSection과 같다: 글자를 눌러도 바뀌고, 누를 수 있는 줄의 높이가 44px 이상이다(C14).
	let {
		classroomId,
		sessionId,
		chat,
		version,
		offline = false,
		offlineNotice,
		onProblem = () => {}
	}: {
		classroomId: number;
		sessionId: number;
		chat: LiveChat;
		/** 받은 수업 상태의 회차 version. 바뀜 알림(chat.settings)마다 오른다 */
		version: number;
		/** 연결이 끊겼다. 바꾸지 않는다 */
		offline?: boolean;
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 조작이 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
		/** 바꾸지 못한 이유. 다시 누르거나 회차가 바뀌면 null */
		onProblem?: (problem: { title: string; hint?: string } | null) => void;
	} = $props();
	const uid = $props.id();

	type Field = 'mode' | 'on_projector';
	const MODES: { value: ChatMode; label: string; icon: IconName; tone: string; on: string }[] = [
		{ value: 'free', label: '자유', icon: 'chat-bubble', tone: 'info', on: 'border-info bg-info-tint text-info-text' },
		{ value: 'approval', label: '승인제', icon: 'shield-check', tone: 'warning', on: 'border-warning bg-warning-tint text-warning-text' },
		{ value: 'read_only', label: '읽기 전용', icon: 'lock', tone: 'warning', on: 'border-warning bg-warning-tint text-warning-text' }
	];
	const FAILED: Record<Field, string> = { mode: '채팅 모드를 바꾸지 못했습니다.', on_projector: '프로젝터 표시를 바꾸지 못했습니다.' };

	// 바꿔 보인 값. 서버가 저장하고 돌려준 회차 version(`saved`)까지 받은 수업 상태가 따라오면 지운다.
	// 그래서 저장한 뒤 알림이 오기 전에도 바꾼 값이 보이고, 알림 전에 다시 눌러도 옛 알림에 흔들리지 않으며(리뷰),
	// 그 뒤 다른 화면이 바꾼 값(더 큰 version)은 덮지 않는다. 같은 값이라 서버가 알리지 않아도 version이 이미 따라와 있다
	let wantedMode = $state<{ value: ChatMode; saved?: number } | undefined>();
	let wantedProjector = $state<{ value: boolean; saved?: number } | undefined>();
	let busy = $state<Partial<Record<Field, true>>>({});

	$effect.pre(() => {
		if (wantedMode?.saved !== undefined && version >= wantedMode.saved) wantedMode = undefined;
		if (wantedProjector?.saved !== undefined && version >= wantedProjector.saved) wantedProjector = undefined;
	});
	const currentMode = $derived(wantedMode?.value ?? chat.mode);
	const projectorOn = $derived(wantedProjector?.value ?? chat.on_projector);
	$effect(() => () => onProblem(null)); // 회차가 바뀌어 새로 그리면 지난 안내를 지운다

	/** 값 하나를 바꿔 보이고 그 값만 보낸다. `get`·`set`은 그 값의 바꿔 보인 상태다 */
	async function save<T extends ChatMode | boolean>(
		field: Field,
		value: T,
		get: () => { value: T; saved?: number } | undefined,
		set: (next: { value: T; saved?: number } | undefined) => void
	) {
		if (busy[field] || offline) return;
		busy[field] = true;
		onProblem(null);
		set({ value });
		try {
			const result = await saveChatSettings(classroomId, sessionId, { [field]: value });
			if (get()?.value === value) set({ value, saved: result.version });
		} catch (e) {
			set(undefined);
			onProblem(
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: FAILED[field], hint: '네트워크 연결을 확인하고 다시 눌러 주세요.' }
			);
		} finally {
			delete busy[field];
		}
	}
	const choose = (value: ChatMode) =>
		value !== currentMode && save('mode', value, () => wantedMode, (next) => (wantedMode = next));
	const toggleProjector = () =>
		save('on_projector', !projectorOn, () => wantedProjector, (next) => (wantedProjector = next));

	// 화살표는 초점만 옮긴다(끝에서 처음으로). 선택된 항목만 Tab 정지점이다(roving tabindex)
	let group = $state<HTMLElement | null>(null);
	function onKeydown(event: KeyboardEvent) {
		const keys: Record<string, (at: number, last: number) => number> = {
			ArrowRight: (at, last) => (at >= last ? 0 : at + 1),
			ArrowDown: (at, last) => (at >= last ? 0 : at + 1),
			ArrowLeft: (at, last) => (at <= 0 ? last : at - 1),
			ArrowUp: (at, last) => (at <= 0 ? last : at - 1),
			Home: () => 0,
			End: (_, last) => last
		};
		const move = keys[event.key];
		if (!move || !group) return;
		const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
		const at = radios.indexOf(event.target as HTMLElement);
		if (at < 0) return;
		event.preventDefault();
		event.stopPropagation();
		radios[move(at, radios.length - 1)].focus();
	}
	const modeBlocked = $derived(!!busy.mode || offline);
</script>

<!-- 슬라이드 넘김 키(수업 화면)는 role=radiogroup·radio 안에서 무시된다. 여기서도 올리지 않는다 -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_interactive_supports_focus -->
<div
	bind:this={group}
	role="radiogroup"
	aria-label="채팅 모드"
	aria-describedby={offline ? offlineNotice : undefined}
	class="flex flex-wrap gap-1"
	onkeydown={onKeydown}
>
	{#each MODES as { value, label, icon, on } (value)}
		{@const selected = currentMode === value}
		<button
			type="button"
			role="radio"
			data-mode={value}
			aria-checked={selected}
			aria-disabled={modeBlocked || undefined}
			aria-describedby={offline ? offlineNotice : undefined}
			tabindex={selected ? 0 : -1}
			class="inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background {modeBlocked
				? 'cursor-not-allowed opacity-60'
				: 'cursor-pointer'} {selected ? on : 'border-input bg-background text-foreground hover:bg-muted'}"
			onclick={() => choose(value)}
		>
			<Icon name={icon} class="size-4" />{label}{#if selected}<Icon name="check" class="size-4" />{/if}
		</button>
	{/each}
</div>

{#each [{ field: 'on_projector' as const, label: '프로젝터에 채팅 표시' }] as { field, label } (field)}
	{@const blocked = !!busy[field] || offline}
	<label class="flex min-h-11 items-center gap-2 text-sm font-medium {blocked ? 'cursor-not-allowed' : 'cursor-pointer'}">
		<span id="{uid}-{field}">{label}</span>
		<button
			type="button"
			role="switch"
			class="switch aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
			aria-checked={projectorOn}
			aria-labelledby="{uid}-{field}"
			aria-disabled={blocked || undefined}
			aria-describedby={offline ? offlineNotice : undefined}
			onclick={toggleProjector}><span class="switch-thumb"></span></button
		>
	</label>
{/each}
