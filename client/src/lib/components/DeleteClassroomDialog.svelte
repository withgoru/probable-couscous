<script lang="ts">
	import { AlertDialog } from 'bits-ui';
	import { ApiError, deleteClassroom, type Classroom } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';

	// 강좌 삭제 확인(001 AC61). 되돌릴 수 없어서 확인 창이 열리면 포커스는 '취소'에 두고, 강좌 이름을 그대로 입력해야 '삭제'가 켜진다.
	let {
		classroom,
		onDeleted,
		onCancel
	}: {
		classroom: Classroom;
		onDeleted: () => void | Promise<void>;
		onCancel: () => void;
	} = $props();

	// 회차는 쓰지 않는다: 지워도 회차 이름과 보낸 항목은 숨겨진 채 남는다(사용자 결정 2026-12-16)
	const NOTICE =
		'이 강좌를 삭제합니다. 수강생 명단(이메일, 학번, 이름), 입장 요청, 올린 슬라이드, 출석, 채팅, 퀴즈, 앱에 있는 공개 기록이 지워지고 되돌릴 수 없습니다. 이전에 저장소에 올린 자료는 지워지지 않고 남습니다.';
	let typed = $state('');
	let pending = $state(false);
	let cancelButton = $state<HTMLButtonElement | null>(null);
	let problem = $state<{ title: string; hint: string } | null>(null);
	const matches = $derived(typed.trim() === classroom.name);
	const mismatch = $derived(typed.trim() !== '' && !matches);

	async function confirm() {
		if (pending || !matches) return;
		pending = true;
		problem = null;
		try {
			await deleteClassroom(classroom.id, typed.trim());
			await onDeleted();
		} catch (err) {
			problem =
				err instanceof ApiError
					? { title: err.message, hint: '내용을 확인하고 다시 시도해 주세요.' }
					: { title: '강좌를 삭제하지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		} finally {
			pending = false;
		}
	}
</script>

<AlertDialog.Root
	open={true}
	onOpenChange={(open) => {
		if (!open && !pending) onCancel();
	}}
>
	<AlertDialog.Portal>
		<AlertDialog.Overlay class="fixed inset-0 z-50 bg-foreground/50" />
		<AlertDialog.Content
			class="dialog fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2"
			onOpenAutoFocus={(e) => {
				e.preventDefault();
				cancelButton?.focus();
			}}
			onCloseAutoFocus={(e) => e.preventDefault()}
			onEscapeKeydown={(e) => {
				if (pending) e.preventDefault();
			}}
		>
			<div class="flex flex-col gap-2">
				<AlertDialog.Title class="text-lg font-semibold">강좌를 삭제할까요?</AlertDialog.Title>
				<AlertDialog.Description class="text-sm text-muted-foreground">{NOTICE}</AlertDialog.Description>
			</div>
			<div class="flex flex-col gap-1.5">
				<label for="delete-name" class="label">강좌 이름</label>
				<input
					id="delete-name"
					class="input"
					type="text"
					autocomplete="off"
					bind:value={typed}
					disabled={pending}
					aria-invalid={mismatch ? 'true' : undefined}
					aria-describedby={mismatch ? 'delete-name-help' : undefined}
					onkeydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							void confirm();
						}
					}}
				/>
				{#if mismatch}
					<p id="delete-name-help" class="text-sm text-destructive-strong [overflow-wrap:anywhere]">
						입력한 이름이 강좌 이름과 다릅니다. 강좌 이름을 그대로 입력해 주세요: {classroom.name}
					</p>
				{/if}
			</div>
			{#if problem}<ErrorNotice title={problem.title} hint={problem.hint} />{/if}
			<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
				<AlertDialog.Cancel bind:ref={cancelButton} class="btn btn-outline" disabled={pending}>취소</AlertDialog.Cancel>
				<AlertDialog.Action class="btn btn-destructive" disabled={pending || !matches} onclick={(e) => { e.preventDefault(); void confirm(); }}>
					{pending ? '삭제하는 중…' : '삭제'}
				</AlertDialog.Action>
			</div>
		</AlertDialog.Content>
	</AlertDialog.Portal>
</AlertDialog.Root>
