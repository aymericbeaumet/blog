import { bootBudget, coverReader, opensEditor } from './mode.ts';

// The page waits for this script before its first paint, so it stays small.
if (opensEditor()) {
	coverReader(true);
	// Whatever becomes of the editor, the reader returns once the budget is spent.
	setTimeout(() => coverReader(false), bootBudget - performance.now());
} else {
	// The reader's home shows its README, or its listing when the address names
	// the directory. A style rule sees that name only after the page has parsed,
	// which follows the first paint, and loses it to the skip link.
	const list = (address: string) => {
		const named = new URL(address).hash.slice(1);
		if (named !== 'reader')
			document.documentElement.classList.toggle('listing', named === 'directory=');
	};
	list(location.href);
	// Each event names its own address. The page may have moved on since.
	addEventListener('hashchange', (event) => list(event.newURL));
}
