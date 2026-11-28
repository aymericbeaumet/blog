import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const types = {
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css',
	'.js': 'text/javascript',
	'.json': 'application/json',
	'.xml': 'application/xml',
	'.woff2': 'font/woff2',
	'.webp': 'image/webp',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.gif': 'image/gif',
	'.svg': 'image/svg+xml',
	'.ico': 'image/x-icon',
	'.gz': 'application/gzip',
	'.pdf': 'application/pdf',
	'.webmanifest': 'application/manifest+json',
};

// Exercise static-host directory redirects and the published GitHub Pages 404.
export function preview(root = resolve('public')) {
	let documentRoot: string;
	async function publicPath(path: string) {
		documentRoot ??= await realpath(root);
		const target = await realpath(path);
		if (target !== documentRoot && !target.startsWith(documentRoot + sep))
			throw new Error('Outside preview root');
		return target;
	}
	return createServer(async (request, response) => {
		response.setHeader('X-Content-Type-Options', 'nosniff');
		if (!['GET', 'HEAD'].includes(request.method)) {
			response.writeHead(405, { Allow: 'GET, HEAD' }).end();
			return;
		}
		if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || '')) {
			response.writeHead(403).end();
			return;
		}
		let status = 200;
		let file: string;
		try {
			const url = new URL(request.url, 'http://localhost');
			if (url.origin !== 'http://localhost' || url.pathname.startsWith('//')) throw new Error();
			file = await publicPath(resolve(root, '.' + decodeURIComponent(url.pathname)));
			if ((await stat(file)).isDirectory()) {
				if (!url.pathname.endsWith('/')) {
					response.writeHead(301, { Location: url.pathname + '/' + url.search }).end();
					return;
				}
				file = await publicPath(join(file, 'index.html'));
			}
			if (!(await stat(file)).isFile()) throw new Error();
		} catch {
			status = 404;
			try {
				file = await publicPath(join(root, '404.html'));
			} catch {
				response.writeHead(404).end();
				return;
			}
		}
		response.writeHead(status, {
			'Content-Type': types[extname(file)] || 'application/octet-stream',
		});
		if (request.method === 'HEAD') response.end();
		else
			createReadStream(file)
				.on('error', () => response.end())
				.pipe(response);
	});
}

if (import.meta.main) {
	const port = Number(process.argv[2] || 8187);
	preview().listen(port, '127.0.0.1', () => console.log('Preview at http://127.0.0.1:' + port));
}
