<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { ApiError, requestAttendance } from '#lib/api.js';
	import Icon from './Icon.svelte';

	// 학생 수기 출석 요청 대화상자(003 AC17, T022). 출석코드 단계와 수업 화면에서 연다.
	// 사유는 앞뒤 공백을 뺀 1~200자다(서버와 같은 규칙). 보내면 화면이 AC17 안내를 보이고, 같은 회차에 다시 보낼 수 없다.
	type Props = {
		classroomId: number;
		sessionId: number;
		/** 보냈다. 화면이 안내를 보이고 수업 상태를 따른다. */
		onSent: () => void;
		/** 보내지 않고 닫았다. */
		onClose: () => void;
		/** 이미 보냈거나 이미 출석했거나 수업이 끝났다(409). 수업 상태를 다시 받는다. */
		onStale: () => void;
	};
	let { classroomId, sessionId, onSent, onClose, onStale }: Props = $props();

	const MAX = 200;
	const BAD_REASON = '사유를 1~200자로 적어 주세요.';
	const NETWORK = '요청을 보내지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';

	let reason = $state('');
	let error = $state<string | null>(null);
	let busy = $state(false);
	let reasonInput = $state<HTMLTextAreaElement | null>(null);
	const left = $derived(MAX - reason.trim().length);
	// 칸 길이를 막지 않는다(붙여 넣은 앞뒤 공백 때문에 마지막 글자가 몰래 잘리지 않게). 넘치면 넘친 만큼 보이고 보내지 않는다

	async function submit(event: Event) {
		event.preventDefault();
		if (busy) return;
		const text = reason.trim();
		if (text.length < 1 || text.length > MAX) {
			error = BAD_REASON;
			reasonInput?.focus();
			return;
		}
		busy = true;
		error = null;
		try {
			await requestAttendance(classroomId, sessionId, text);
			onSent();
		} catch (e) {
			if (e instanceof ApiError) {
				error = e.message;
				if (e.status === 409) onStale(); // 상태가 달랐다: 화면을 지금 상태로 맞춘다
			} else {
				error = NETWORK; // 쓴 사유는 그대로 둔다
			}
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root
	open={true}
	onOpenChange={(open) => {
		if (!open && !busy) onClose();
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-50 bg-foreground/50" />
		<Dialog.Content
			class="dialog fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto"
			onOpenAutoFocus={(e) => {
				e.preventDefault();
				reasonInput?.focus();
			}}
			onCloseAutoFocus={(e) => e.preventDefault()}
			onEscapeKeydown={(e) => {
				if (busy) e.preventDefault(); // 보내는 동안에는 닫지 않는다(닫힌 창에 결과가 오지 않게)
			}}
			onInteractOutside={(e) => {
				if (busy) e.preventDefault();
			}}
		>
			<form class="flex flex-col gap-4" onsubmit={submit} novalidate>
				<div class="flex flex-col gap-2">
					<Dialog.Title class="text-lg font-semibold">수기 출석 요청</Dialog.Title>
					<Dialog.Description class="text-sm text-muted-foreground">
						출석코드를 넣지 못한 까닭을 적어 보내면 교수님이 확인하고 출석 처리합니다. 한 회차에 한 번 보낼 수 있습니다.
					</Dialog.Description>
				</div>
				<div class="flex flex-col gap-2">
					<label for="attendance-reason" class="label">사유</label>
					<textarea
						id="attendance-reason"
						class="input min-h-24 py-2"
						placeholder="예: 휴대폰 배터리가 없었습니다"
						bind:this={reasonInput}
						bind:value={reason}
						oninput={() => (error = null)}
						aria-invalid={error === BAD_REASON ? 'true' : undefined}
						aria-describedby={['attendance-reason-left', error ? 'attendance-reason-error' : null]
							.filter(Boolean)
							.join(' ')}
					></textarea>
					<p id="attendance-reason-left" class="text-right text-sm {left < 0 ? 'text-destructive-strong' : 'text-muted-foreground'}">
						{left < 0 ? `${-left}자 넘었습니다` : `${left}자 남음`}
					</p>
				</div>
				<!-- 자리는 늘 두고 글만 넣는다 -->
				<div role="alert">
					{#if error}
						<p id="attendance-reason-error" class="flex items-start gap-1.5 text-sm font-medium text-destructive-strong">
							<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{error}
						</p>
					{/if}
				</div>
				<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
					<Dialog.Close type="button" class="btn btn-outline" disabled={busy}>취소</Dialog.Close>
					<button type="submit" class="btn btn-default aria-disabled:opacity-50" aria-disabled={busy}>
						{busy ? '보내는 중…' : '요청 보내기'}
					</button>
				</div>
			</form>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
