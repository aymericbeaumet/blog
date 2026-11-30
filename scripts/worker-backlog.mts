import type { Page } from 'playwright';

// Hold real RPC input until the browser has delivered the entire gesture.
// This reproduces a busy worker without sleeps or a production test hook.
export async function withBacklog(page: Page, gesture: () => Promise<void>) {
	const handle = await page.evaluateHandle(() => {
		const worker: Worker = Reflect.get(window, 'markdownWorker');
		const post = worker.postMessage.bind(worker);
		const queued: (() => void)[] = [];
		worker.postMessage = (message, options) => {
			if (message.type === 'stdin') queued.push(() => post(message, options));
			else post(message, options);
		};
		return () => {
			worker.postMessage = post;
			for (const dispatch of queued) dispatch();
			return queued.length;
		};
	});
	let count: number;
	try {
		await gesture();
	} finally {
		try {
			count = await handle.evaluate((release) => release());
		} finally {
			await handle.dispose();
		}
	}
	return count;
}
