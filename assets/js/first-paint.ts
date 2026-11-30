import { bootBudget, coverReader, landingDestination, opensEditor, paintChrome } from './mode.ts';

// The page waits for this script before its first paint, so it stays small.
const destination = landingDestination();
if (destination) {
	// Nothing else runs on this page. It shows the surface that the next one opens on.
	document.documentElement.classList.add('leaving');
	if (opensEditor()) coverReader(true);
	location.replace(destination);
} else if (opensEditor()) {
	coverReader(true);
	// Whatever becomes of the editor, the reader returns once the budget is spent.
	setTimeout(() => coverReader(false), bootBudget - performance.now());
} else {
	// The reader's home shows its README, or its listing when the address names
	// the directory. A style rule sees that name only after the page has parsed,
	// which follows the first paint, and loses it to the skip link.
	const list = (address: string) => {
		const named = new URL(address).hash.slice(1);
		if (named !== 'reader') {
			document.documentElement.classList.toggle(
				'listing',
				location.pathname === '/' && named === 'directory=',
			);
			paintChrome();
		}
	};
	list(location.href);
	// Each event names its own address. The page may have moved on since.
	addEventListener('hashchange', (event) => list(event.newURL));
}
