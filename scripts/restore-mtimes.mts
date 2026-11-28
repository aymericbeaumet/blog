import { execFileSync } from 'node:child_process';
import { utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';

// A fresh checkout stamps every file with the time of the build, and the
// directory indexes publish those times. Give each committed file the time of
// its last commit, and each folder the time of its newest entry.
export function restoreModificationTimes(root: string, cwd = process.cwd()) {
	const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
	const folders = new Map<string, number>();
	for (const file of git('ls-files', '-z', '--', root).split('\0').filter(Boolean)) {
		const seconds = Number(git('log', '-1', '--format=%ct', '--', file));
		// A file that is staged but not committed keeps the time on disk.
		if (!seconds) continue;
		utimesSync(join(cwd, file), seconds, seconds);
		const inside = (folder: string) => folder === root || folder.startsWith(root + '/');
		for (let folder = dirname(file); inside(folder); folder = dirname(folder)) {
			folders.set(folder, Math.max(folders.get(folder) ?? 0, seconds));
		}
	}
	for (const [folder, seconds] of folders) utimesSync(join(cwd, folder), seconds, seconds);
}

if (import.meta.main) restoreModificationTimes('~aymeric');
