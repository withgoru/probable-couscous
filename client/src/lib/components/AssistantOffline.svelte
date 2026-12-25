<script lang="ts">
	import { useAssistantRoom } from '#lib/assistantRoom.js';
	import Icon from './Icon.svelte';

	// 조교 화면 위쪽의 연결 끊김 안내(교수 수업 화면과 같은 자리·같은 문구). 자리는 늘 두고 글만 넣는다:
	// 처음부터 있는 알림 자리여야 화면 낭독기가 바뀐 글을 읽는다. 끊긴 동안 화면은 마지막 상태를 그대로 보인다(C12).
	const room = useAssistantRoom();
	const offline = $derived(room.snapshot?.status === 'reconnecting');
</script>

<div role="status" data-connection-notice>
	{#if offline}
		<div class="alert alert-warning">
			<Icon name="warning-circle" />
			<div class="flex flex-col gap-0.5">
				<div id="offline-notice" class="alert-title">연결이 끊겼습니다. 다시 연결하는 중…</div>
				<div class="alert-description">다시 연결되면 저장된 상태에서 이어집니다.</div>
			</div>
		</div>
	{/if}
</div>
