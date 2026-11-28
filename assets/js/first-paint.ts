import { bootBudget, coverReader, opensEditor } from './mode.ts';

// The page waits for this script before its first paint, so it stays small.
if (opensEditor()) {
	coverReader(true);
	// Whatever becomes of the editor, the reader returns once the budget is spent.
	setTimeout(() => coverReader(false), bootBudget - performance.now());
}
