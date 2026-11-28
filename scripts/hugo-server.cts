// Rebuild Lua startup files into the WASI archive while Hugo serves its normal live preview.
const { watch } = require('node:fs');
const { spawn } = require('node:child_process');
const packRuntime = require('./pack-runtime.cts');

const hugo = spawn('hugo', ['server', ...process.argv.slice(2)], { stdio: 'inherit' });
let rebuild = Promise.resolve();
let timer: ReturnType<typeof setTimeout>;
const watcher = watch('src/nvim', (_, name) => {
	if (!name?.endsWith('.lua')) return;
	clearTimeout(timer);
	timer = setTimeout(() => {
		rebuild = rebuild
			.then(packRuntime)
			.catch((error) => console.error('Runtime build failed:', error));
	}, 80);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => hugo.kill(signal));
hugo.on('exit', (code, signal) => {
	clearTimeout(timer);
	watcher.close();
	process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
});
