<script lang="ts">
	import { ApiError, saveChatSettings } from '#lib/api.js';
	import type { LiveChat } from '#lib/chat.js';

	// 교수 수업 화면 위쪽 줄의 채팅 스위치 둘(004 T021): 채팅 읽기 전용(AC9), 프로젝터에 채팅 표시(AC20, 처음 꺼짐).
	// 누르면 확인 없이 바로 바꿔 보이고 그 값만 서버로 보낸다. 실패하면 원래 값으로 되돌리고 이유를 알린다(C12).
	// 이유는 부모가 위쪽 줄 밖(끊김 안내 아래)에 보인다(onProblem). 위쪽 줄 안에 두면 버튼들이 밀린다(리뷰).
	// 다른 화면에서 바뀌면(chat.settings, classLive가 chat과 회차 version에 반영) 따른다. 회차가 바뀌면 부모가 새로 그린다({#key}).
	// 스위치 모양은 DeckSection과 같다: 글자를 눌러도 바뀌고, 누를 수 있는 줄의 높이가 44px 이상이다(C14).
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
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 스위치가 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
		/** 바꾸지 못한 이유. 다시 누르거나 회차가 바뀌면 null */
		onProblem?: (problem: { title: string; hint?: string } | null) => void;
	} = $props();
	const uid = $props.id();

	type Field = 'read_only' | 'on_projector';
	const SWITCHES: { field: Field; label: string; failed: string }[] = [
		{ field: 'read_only', label: '채팅 읽기 전용', failed: '읽기 전용을 바꾸지 못했습니다.' },
		{ field: 'on_projector', label: '프로젝터에 채팅 표시', failed: '프로젝터 표시를 바꾸지 못했습니다.' }
	];

	// 바꿔 보인 값. 서버가 저장하고 돌려준 회차 version(`saved`)까지 받은 수업 상태가 따라오면 지운다.
	// 그래서 저장한 뒤 알림이 오기 전에도 바꾼 값이 보이고, 알림 전에 다시 눌러도 옛 알림에 흔들리지 않으며(리뷰),
	// 그 뒤 다른 화면이 바꾼 값(더 큰 version)은 덮지 않는다. 같은 값이라 서버가 알리지 않아도 version이 이미 따라와 있다
	let wanted = $state<Partial<Record<Field, { value: boolean; saved?: number }>>>({});
	let busy = $state<Partial<Record<Field, true>>>({});

	$effect.pre(() => {
		for (const { field } of SWITCHES) {
			const saved = wanted[field]?.saved;
			if (saved !== undefined && version >= saved) delete wanted[field];
		}
	});
	const checked = (field: Field) => wanted[field]?.value ?? chat[field];
	$effect(() => () => onProblem(null)); // 회차가 바뀌어 새로 그리면 지난 안내를 지운다

	async function toggle(field: Field, failed: string) {
		if (busy[field] || offline) return;
		const value = !checked(field);
		busy[field] = true;
		onProblem(null);
		wanted[field] = { value };
		try {
			const result = await saveChatSettings(classroomId, sessionId, { [field]: value });
			if (wanted[field]?.value === value) wanted[field] = { value, saved: result.version };
		} catch (e) {
			delete wanted[field];
			onProblem(
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: failed, hint: '네트워크 연결을 확인하고 다시 눌러 주세요.' }
			);
		} finally {
			delete busy[field];
		}
	}
</script>

{#each SWITCHES as { field, label, failed } (field)}
	{@const blocked = !!busy[field] || offline}
	<label class="flex min-h-11 items-center gap-2 text-sm font-medium {blocked ? 'cursor-not-allowed' : 'cursor-pointer'}">
		<span id="{uid}-{field}">{label}</span>
		<button
			type="button"
			role="switch"
			class="switch aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
			aria-checked={checked(field)}
			aria-labelledby="{uid}-{field}"
			aria-disabled={blocked || undefined}
			aria-describedby={offline ? offlineNotice : undefined}
			onclick={() => toggle(field, failed)}><span class="switch-thumb"></span></button
		>
	</label>
{/each}
