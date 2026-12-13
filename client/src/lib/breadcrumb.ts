/** 이동 경로의 강좌 칸에 쓰는 글(009 AC1): 분반 이름이 있으면 `이름 · 분반`. */
export function courseCrumbLabel(course: { name: string; section_name: string | null }): string {
	const section = course.section_name?.trim();
	return section ? `${course.name} · ${section}` : course.name;
}
