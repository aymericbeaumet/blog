import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, firefox, webkit, type Browser } from 'playwright';
import { preview } from './preview.mts';
import { testGridStress } from './test-grid-stress.mts';
import { testNavigationStress } from './test-navigation-stress.mts';
import { testPointerStress } from './test-pointer-stress.mts';
import { testReaderStress } from './test-reader-stress.mts';
import { testStorageStress } from './test-storage-stress.mts';

export async function testStress(browser: Browser, base: string) {
	await testStorageStress();
	await testReaderStress(browser, base);
	await testGridStress(browser, base);
	await testNavigationStress(browser, base);
	await testPointerStress(browser, base);
}

if (import.meta.main) {
	const browserName = process.argv[2] ?? 'chromium';
	const engine = [chromium, firefox, webkit].find((engine) => engine.name() === browserName);
	assert.ok(engine, 'Choose chromium, firefox or webkit.');
	const server = preview();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	let browser: Browser;
	try {
		const address = server.address();
		assert.ok(address && typeof address === 'object');
		browser = await engine.launch();
		await testStress(browser, 'http://127.0.0.1:' + address.port);
	} finally {
		await browser?.close();
		server.close();
	}
}
