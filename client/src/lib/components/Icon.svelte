<script lang="ts" module>
	// Iconoir regular(선 두께 1.5). 쓰는 아이콘만 가져와서 번들에 넣는다. 색은 currentColor
	import chatBubble from 'iconoir/icons/regular/chat-bubble.svg?raw';
	import check from 'iconoir/icons/regular/check.svg?raw';
	import clock from 'iconoir/icons/regular/clock.svg?raw';
	import copy from 'iconoir/icons/regular/copy.svg?raw';
	import download from 'iconoir/icons/regular/download.svg?raw';
	import eyeClosed from 'iconoir/icons/regular/eye-closed.svg?raw';
	import eye from 'iconoir/icons/regular/eye.svg?raw';
	import github from 'iconoir/icons/regular/github.svg?raw';
	import gitBranch from 'iconoir/icons/regular/git-branch.svg?raw';
	import group from 'iconoir/icons/regular/group.svg?raw';
	import helpCircle from 'iconoir/icons/regular/help-circle.svg?raw';
	import infoCircle from 'iconoir/icons/regular/info-circle.svg?raw';
	import key from 'iconoir/icons/regular/key.svg?raw';
	import link from 'iconoir/icons/regular/link.svg?raw';
	import lock from 'iconoir/icons/regular/lock.svg?raw';
	import logOut from 'iconoir/icons/regular/log-out.svg?raw';
	import mail from 'iconoir/icons/regular/mail.svg?raw';
	import page from 'iconoir/icons/regular/page.svg?raw';
	import navArrowLeft from 'iconoir/icons/regular/nav-arrow-left.svg?raw';
	import navArrowDown from 'iconoir/icons/regular/nav-arrow-down.svg?raw';
	import navArrowUp from 'iconoir/icons/regular/nav-arrow-up.svg?raw';
	import play from 'iconoir/icons/regular/play.svg?raw';
	import plus from 'iconoir/icons/regular/plus.svg?raw';
	import presentation from 'iconoir/icons/regular/presentation.svg?raw';
	import refresh from 'iconoir/icons/regular/refresh.svg?raw';
	import send from 'iconoir/icons/regular/send.svg?raw';
	import shieldCheck from 'iconoir/icons/regular/shield-check.svg?raw';
	import star from 'iconoir/icons/regular/star.svg?raw';
	import undo from 'iconoir/icons/regular/undo.svg?raw';
	import user from 'iconoir/icons/regular/user.svg?raw';
	import warningCircle from 'iconoir/icons/regular/warning-circle.svg?raw';
	import xmark from 'iconoir/icons/regular/xmark.svg?raw';

	const ICONS = {
		'chat-bubble': chatBubble,
		check,
		clock,
		copy,
		download,
		'eye-closed': eyeClosed,
		eye,
		github,
		'git-branch': gitBranch,
		group,
		'help-circle': helpCircle,
		'info-circle': infoCircle,
		key,
		link,
		lock,
		'log-out': logOut,
		mail,
		'nav-arrow-down': navArrowDown,
		'nav-arrow-left': navArrowLeft,
		'nav-arrow-up': navArrowUp,
		page,
		play,
		plus,
		presentation,
		refresh,
		send,
		'shield-check': shieldCheck,
		star,
		undo,
		user,
		'warning-circle': warningCircle,
		xmark
	} as const;

	export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
	let { name, class: className = 'size-5' }: { name: IconName; class?: string } = $props();
</script>

<!-- 장식용이다. 의미는 옆의 글자가 전달한다(C14) -->
<span class="inline-flex shrink-0 items-center justify-center [&>svg]:size-full {className}" aria-hidden="true">
	{@html ICONS[name]}
</span>
