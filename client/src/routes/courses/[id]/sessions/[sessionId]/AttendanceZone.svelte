<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import AttendanceTable from '#lib/components/AttendanceTable.svelte';

	// 출석 현황 구역(003). 구역 제목은 표 카드의 제목(h2 "출석 현황")이 맡는다.
	let { classroomId, session }: { classroomId: number; session: ClassSession } = $props();
</script>

<AttendanceTable {classroomId} sessionId={session.id} status={session.status} />
