<script lang="ts" module>
	/** 보관 후 6개월이 지나 다시 열 수 없을 때의 안내(AC53). 카드와 배너가 함께 쓴다. */
	export const EXPIRED = '보관 후 6개월이 지나 다시 열 수 없습니다.';
</script>

<script lang="ts">
	import { ApiError, unarchiveClassroom, type Classroom } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';

	// 보관된 강좌를 다시 여는 확인 창(001 AC52). 배너와 강좌 목록이 함께 쓴다.
	// onCancel의 refused는 서버가 거절한 뒤 닫혔다는 뜻이다. 목록이 낡았을 수 있어 부른 쪽이 다시 불러온다.
	let {
		classroom,
		onDone,
		onCancel
	}: { classroom: Classroom; onDone: () => void; onCancel: (refused: boolean) => void } = $props();

	const CONFIRM = '다시 열면 학생이 같은 초대 링크로 다시 입장할 수 있습니다. 로그인 유지는 되살아나지 않아 학생은 이메일 인증부터 다시 합니다.';
	const NETWORK = { title: '강좌를 다시 열지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };

	let refused = false;

	async function reopen() {
		try {
			await unarchiveClassroom(classroom.id);
			return null;
		} catch (err) {
			if (err instanceof ApiError) {
				refused = true;
				return { title: err.message, hint: '다시 열 수 없으면 새 학기로 복제해 쓸 수 있습니다.' };
			}
			return NETWORK;
		}
	}
</script>

<ConfirmDialog
	title="강좌를 다시 열까요?"
	description={CONFIRM}
	confirmLabel="다시 열기"
	busyLabel="다시 여는 중…"
	tone="default"
	onConfirm={reopen}
	{onDone}
	onCancel={() => onCancel(refused)}
/>
