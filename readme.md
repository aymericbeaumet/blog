# Aymeric Beaumet · Personal workspace

On desktop, the homepage opens `README.md` in a real Neovim 0.12 WebAssembly
instance. Phones and touch-first tablets open it in a lightweight HTML
directory. Add `?mode=neovim` to use the editor on a supported touch device. The
desktop split shows nvim-tree alongside the active document. Select a file with
the mouse or open Telescope with **⌘K** (**Ctrl+K** on Linux and Windows), where
moving over a result previews it and a click opens it. On a small screen, the
tree opens above the document. Click `~aymeric/` in the status line to toggle
it. Right-click an entry for its link, path and source, or a document for its
links and sections. Shift-click, Command-click or a middle click opens an entry
or a link in another tab.

Markdown is highlighted and concealed by vim-markdown. Inline images use
image.nvim with a browser display backend. To create a private file, use
`:edit notes.md`. Press `i` to write, `Esc` for Normal mode and `:w` to save in
this browser. Press Space for the native shortcut guide. Add `?mode=apache` to
the current URL, or run `:Apache`, to read the same file in static HTML. Remove
the parameter to restore the device default. Browsers without JavaScript or
WebAssembly use the Apache-style reader automatically.

Press **Ctrl+Z** in Normal mode to explore the local workspace from a guest
shell. Try `ls`, `cd notes`, and `pwd`, then type `fg` to resume the same
editor.

## Development

Mise installs the pinned Node.js and Hugo versions used by CI.

```sh
mise install --locked node hugo
npm ci
npm run dev
```

The development server listens on port 1313 and includes drafts. To verify the
production build locally, run the following commands.

```sh
npm run typecheck
npm run build
npx playwright install chromium --only-shell
npm test
```

The full suite includes stress tests. Run `npm run test:stress` after a build to
repeat them on their own. They exercise interleaved saves, browser history and
pointer input with the editor worker held busy, compare the browser grid with
Neovim’s screen, and check every published article across reader widths. The
randomized sequences use fixed seeds so failures can be replayed. The standalone
runner defaults to Chromium. With the corresponding Playwright browser
installed, use `npm run test:stress -- firefox` or
`npm run test:stress -- webkit` to repeat the same scenarios.

A push to `main` runs the build and browser tests, then deploys `public/` to
GitHub Pages. See the [workspace architecture](docs/workspace.md) for routing,
local storage, and asset caching.

## Publishing content

Edit the files in [~aymeric/](./~aymeric/). The explorer uses those same paths.
Notes and talks have `YYYY-MM-DD-slug.md` filenames, projects have `slug.md`
filenames, and original media and downloads live in `~aymeric/assets/`. Each
folder starts with an index, such as `notes/NOTES.md`, that describes its
entries in one line each. See [writing for the workspace](docs/content.md) for
front matter and links.

Each published file has its workspace path as its URL, including its date and
extension. Both generations of short article URLs redirect to it. Hugo builds
the directory and tag indexes, the Neovim catalog, RSS at `/feed.xml`, and the
sitemap. Run `npm run preview` after building to serve the static site and its
custom 404 page on port 8187.
