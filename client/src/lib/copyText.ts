// 글을 클립보드에 넣는 공용 함수. 초대 링크 카드와 수업 화면의 복사 버튼이 함께 쓴다

/**
 * 클립보드에 쓴다. writeText는 이 호출 안에서 바로 부른다(앞에 await를 두지 않는다).
 * 누른 동작과 이어져 있어야 브라우저가 허용하기 때문이다. 못 쓰면 false.
 */
export function copyText(text: string): Promise<boolean> {
	try {
		const write = navigator.clipboard?.writeText(text);
		if (!write) return Promise.resolve(false);
		return write.then(
			() => true,
			() => false
		);
	} catch {
		return Promise.resolve(false);
	}
}

/** 복사하지 못했을 때의 대체 수단: 입력 칸의 글을 모두 선택해 직접 복사하게 한다. */
export function selectText(input: HTMLInputElement | null | undefined): void {
	input?.select();
}
