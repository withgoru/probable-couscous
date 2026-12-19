<script lang="ts">
	import { AlertDialog } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';

	// 되돌리기 어려운 동작의 확인 창. 열리면 포커스는 '취소'에 둔다(Enter를 잘못 눌러도 실행되지 않게).
	// onConfirm이 문제를 돌려주면 창 안에 보이고 창은 그대로 둔다. null이면 성공이라 onDone을 부른다.
	type Problem = { title: string; hint?: string };
	let {
		title,
		description,
		confirmLabel,
		busyLabel,
		onConfirm,
		onDone,
		onCancel,
		tone = 'destructive',
		children
	}: {
		title: string;
		description: string;
		confirmLabel: string;
		busyLabel: string;
		onConfirm: () => Promise<Problem | null>;
		onDone: () => void;
		onCancel: () => void;
		/** 확인 버튼 모양. 지우기처럼 되돌릴 수 없는 일은 destructive, 그 밖의 확인은 default. */
		tone?: 'destructive' | 'default';
		/** 설명 아래에 더할 내용(확인 전에 보여 줄 값). */
		children?: Snippet;
	} = $props();

	let pending = $state(false);
	let problem = $state<Problem | null>(null);
	let cancelButton = $state<HTMLButtonElement | null>(null);

	async function confirm() {
		if (pending) return;
		pending = true;
		problem = null;
		try {
			problem = await onConfirm();
		} finally {
			pending = false;
		}
		if (!problem) onDone();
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
			class="dialog fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto -translate-x-1/2 -translate-y-1/2"
			onOpenAutoFocus={(e) => {
				e.preventDefault();
				cancelButton?.focus();
			}}
			onCloseAutoFocus={(e) => e.preventDefault()}
			onEscapeKeydown={(e) => {
				// 요청 중에는 Esc로도 닫지 않는다. 닫히면 실패 안내가 갈 곳이 없고 부른 쪽은 창이 열린 줄 안다(005 T018 리뷰)
				if (pending) e.preventDefault();
			}}
		>
			<div class="flex flex-col gap-2">
				<AlertDialog.Title class="text-lg font-semibold">{title}</AlertDialog.Title>
			</div>
			<!-- 설명 아래에 더한 내용도 창을 열 때 함께 읽히게 설명 안에 둔다 -->
			<AlertDialog.Description class="-mt-2 flex flex-col gap-3 text-sm">
				<p class="text-muted-foreground">{description}</p>
				{@render children?.()}
			</AlertDialog.Description>
			{#if problem}<ErrorNotice title={problem.title} hint={problem.hint} />{/if}
			<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
				<AlertDialog.Cancel bind:ref={cancelButton} class="btn btn-outline" disabled={pending}>취소</AlertDialog.Cancel>
				<AlertDialog.Action class={`btn btn-${tone}`} disabled={pending} onclick={confirm}>
					{pending ? busyLabel : confirmLabel}
				</AlertDialog.Action>
			</div>
		</AlertDialog.Content>
	</AlertDialog.Portal>
</AlertDialog.Root>
