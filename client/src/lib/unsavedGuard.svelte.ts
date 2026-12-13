import { beforeNavigate, goto } from '$app/navigation';

/**
 * 저장하지 않은 입력 보호(009 오류와 예외). 폼 컴포넌트가 초기화 때 한 번 부른다(`beforeNavigate`는 컴포넌트 초기화 중에만 걸 수 있다).
 *
 * - `dirty()`가 참이면 앱 안의 이동(링크, 탭, 뒤로 가기)을 멈추고 `pending`을 켠다. 화면은 `UnsavedDialog`로
 *   "입력한 내용이 사라집니다. 나갈까요?"를 묻는다. 머무르면 `stay()`, 나가면 `leave()`가 막아 둔 주소로 이동한다.
 * - 창을 닫거나 다른 사이트로 가는 이동은 우리가 확인 창을 띄울 수 없어서 `cancel()`로 브라우저의 기본 확인에 맡긴다.
 * - 저장해서 `dirty()`가 거짓이 되면 묻지 않는다. 판정은 이동을 시도하는 순간에 한다.
 */
export function unsavedGuard(dirty: () => boolean) {
	let pending = $state(false);
	let target: string | null = null;
	let bypass = false; // 나가기를 고른 뒤의 이동은 다시 막지 않는다

	beforeNavigate((navigation) => {
		if (bypass || !dirty()) return;
		navigation.cancel();
		if (navigation.willUnload || !navigation.to) return; // 브라우저의 기본 확인
		const { pathname, search, hash } = navigation.to.url;
		target = pathname + search + hash;
		pending = true;
	});

	return {
		get pending() {
			return pending;
		},
		/** 머무른다. 다음 이동 시도에서 다시 묻는다. */
		stay() {
			pending = false;
			target = null;
		},
		/** 막아 둔 주소로 이동한다. 이동이 실패하면 오류를 그대로 던지고 다시 물을 수 있게 되돌린다. */
		async leave() {
			const to = target;
			if (!to) {
				pending = false;
				return;
			}
			bypass = true;
			try {
				await goto(to);
			} catch (e) {
				bypass = false;
				throw e;
			} finally {
				pending = false;
				target = null;
			}
		}
	};
}

export type UnsavedGuard = ReturnType<typeof unsavedGuard>;
