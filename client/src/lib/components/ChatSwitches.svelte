<script lang="ts">
	import { ApiError, saveChatSettings } from '#lib/api.js';
	import type { LiveChat } from '#lib/chat.js';
	import ErrorNotice from './ErrorNotice.svelte';

	// 교수 수업 화면 위쪽 줄의 채팅 스위치 둘(004 T021): 채팅 읽기 전용(AC9), 프로젝터에 채팅 표시(AC20, 처음 꺼짐).
	// 누르면 확인 없이 바로 바꿔 보이고 그 값만 서버로 보낸다. 실패하면 원래 값으로 되돌리고 이유를 보인다(C12).
	// 다른 화면에서 바뀌면(chat.settings, classLive가 chat에 반영) 따른다. 회차가 바뀌면 부모가 새로 그린다({#key}).
	// 스위치 모양은 DeckSection과 같다: 글자를 눌러도 바뀌고, 누를 수 있는 줄의 높이가 44px 이상이다(C14).
	let {
		classroomId,
		sessionId,
		chat,
		offline = false,
		offlineNotice
	}: {
		classroomId: number;
		sessionId: number;
		chat: LiveChat;
		/** 연결이 끊겼다. 바꾸지 않는다 */
		offline?: boolean;
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 스위치가 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
	} = $props();
	const uid = $props.id();

	type Field = 'read_only' | 'on_projector';
	const SWITCHES: { field: Field; label: string; failed: string }[] = [
		{ field: 'read_only', label: '채팅 읽기 전용', failed: '읽기 전용을 바꾸지 못했습니다.' },
		{ field: 'on_projector', label: '프로젝터에 채팅 표시', failed: '프로젝터 표시를 바꾸지 못했습니다.' }
	];

	// 바꿔 보인 값. 그 설정의 서버 값(chat)이 누를 때와 달라지면 지운다: 바뀜 알림이 왔거나 다른 화면이 바꿨다.
	// 그래서 저장한 뒤 알림이 오기 전에도 바꾼 값이 보이고, 그사이 다른 화면이 바꾼 값을 덮지 않는다.
	// 새 글이 와서 chat이 새로 와도 이 설정 값이 같으면 그대로 둔다
	let wanted = $state<Partial<Record<Field, { value: boolean; base: boolean }>>>({});
	let busy = $state<Partial<Record<Field, true>>>({});
	let problem = $state<{ title: string; hint?: string } | null>(null);

	$effect.pre(() => {
		for (const { field } of SWITCHES) {
			const want = wanted[field];
			if (want && chat[field] !== want.base) delete wanted[field];
		}
	});
	const checked = (field: Field) => wanted[field]?.value ?? chat[field];

	async function toggle(field: Field, failed: string) {
		if (busy[field] || offline) return;
		const base = chat[field];
		const value = !checked(field);
		busy[field] = true;
		problem = null;
		wanted[field] = { value, base };
		try {
			await saveChatSettings(classroomId, sessionId, { [field]: value });
		} catch (e) {
			delete wanted[field];
			problem =
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: failed, hint: '네트워크 연결을 확인하고 다시 눌러 주세요.' };
		} finally {
			delete busy[field];
		}
	}
</script>

{#each SWITCHES as { field, label, failed } (field)}
	<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
		<span id="{uid}-{field}">{label}</span>
		<button
			type="button"
			role="switch"
			class="switch aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
			aria-checked={checked(field)}
			aria-labelledby="{uid}-{field}"
			aria-disabled={busy[field] || offline || undefined}
			aria-describedby={offline ? offlineNotice : undefined}
			onclick={() => toggle(field, failed)}><span class="switch-thumb"></span></button
		>
	</label>
{/each}
{#if problem}
	<div class="basis-full">
		<ErrorNotice title={problem.title} hint={problem.hint} />
	</div>
{/if}
