import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { preview } from './preview.mts';

const require = createRequire(import.meta.url);
const checkPublishTree = require('./check-publish-tree.cts');
const runtimeEntry = require('./runtime-entry.cts');

export async function testPublishingSecurity() {
	const fixture = await mkdtemp(join(tmpdir(), 'publishing-boundary-'));
	const root = join(fixture, 'public');
	await mkdir(root);
	const server = preview(root);
	try {
		await writeFile(join(root, '404.html'), 'missing');
		await writeFile(join(root, 'visible.txt'), 'published');
		await writeFile(join(fixture, 'private.txt'), 'outside the publishing tree');
		checkPublishTree(root);
		await symlink(join(fixture, 'private.txt'), join(root, 'linked.txt'));
		assert.throws(() => checkPublishTree(root), /regular files/);
		assert.equal(runtimeEntry('plugin/lua/theme.lua', { type: 'File' }), true);
		for (const type of ['SymbolicLink', 'Link', 'FIFO']) {
			assert.equal(runtimeEntry('plugin/lua/theme.lua', { type }), false);
		}
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const address = server.address();
		assert.ok(address && typeof address === 'object');
		const base = 'http://127.0.0.1:' + address.port;
		assert.equal(await (await fetch(base + '/visible.txt')).text(), 'published');
		assert.equal((await fetch(base + '/linked.txt')).status, 404);
		const head = await fetch(base + '/visible.txt', { method: 'HEAD' });
		assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(await head.text(), '');
		assert.equal((await fetch(base, { method: 'POST' })).status, 405);
		const [foreign] = await once(get(base, { headers: { Host: 'example.org' } }), 'response');
		assert.equal(foreign.statusCode, 403);
		foreign.resume();
	} finally {
		server.close();
		await rm(fixture, { recursive: true, force: true });
	}
}
