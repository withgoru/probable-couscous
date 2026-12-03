/**
 * 요소를 `document.body` 끝으로 옮긴다. 숨긴 탭 패널(`hidden`) 안에 있어도 보여야 하는 화면 아래 알림에 쓴다
 * (002 AC33 "교수님이 자료를 보냈습니다."는 채팅 탭을 보는 중에도 보여야 한다, 004 T015). 컴포넌트가 사라지면 함께 지운다.
 */
export function portal(node: HTMLElement) {
	document.body.appendChild(node);
	return {
		destroy() {
			node.remove();
		}
	};
}
