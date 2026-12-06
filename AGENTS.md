# Blog development

- Keep directory indexes and articles navigable as plain HTML without
  JavaScript. The head script moves a landing visit on `/` to `/README.md`
  before any other logic. The home address opens `README.md` in both modes, so
  link a parent folder from the reader with `directory-url.html`, which names
  the home’s listing. Default to HTML on touch-first devices. Resolve the mode
  before the first paint, in `assets/js/first-paint.ts`, and honor explicit mode
  links. A page that opens Neovim never paints its reader first, so check a new
  arrival path frame by frame as `scripts/test-boot.mts` does. A fragment takes
  effect after the first paint. When one selects a view, hold that choice in the
  same script, as the home’s listing does. Then request the editor assets
  together from `assets/js/prestart.ts`, and import editor modules with
  `importModule` so the page’s digests apply. Preserve published permalinks,
  feed URLs, source aliases and attachments.
- Keep the active editor full viewport and its status line focused on file
  information. Verify editor controls with real mouse clicks and touchscreen
  taps at phone widths. Check keyboard changes against macOS Option characters,
  composed text and the browser’s Copy command. Leave Markdown folding disabled.
  Keep article metadata in one stable header while scrolling. Bound scrolling by
  rendered screen rows and preserve the complete Markdown source for editing.
- Paint a newly opened document, its header, its figures and the explorer in one
  frame. Change the windows around the text inside `compose` from
  `src/nvim/markdown.lua`, register rows that arrive later with `before_paint`,
  and record the frames of a new navigation path as `scripts/test-frames.mts`
  does. By default, center the rendered Markdown column on the full page,
  independent of the explorer and the right outline; once the visitor resizes
  the explorer, fall back to centering the prose between the divider and the
  first column of outline links (or the viewport edge). Keep the outline (with
  its top-of-page link above the first heading) in place through Insert mode.
  After dragging the divider, check that the rendered title and first paragraph
  start in the same column at both width limits. Neovim can flush `grid_resize`
  before sending replacement rows. Keep the previous frame at its original cell
  size until those rows are ready to paint. Set Markdown window options when a
  document enters a window, since warmed buffers were read in a temporary one.
- Most visitors use a mouse. In a picker, moving the pointer selects and one
  press opens. Drop the rest of a double click, which would reach whatever that
  press opened or uncovered. Neovim takes keys ahead of a request it has yet to
  answer, so hold a key until the pointer request before it has returned.
  Telescope selects again after each scoring pass and scores twice as it opens,
  so test a pointer that moves or presses before the results settle. Give every
  address that the editor sets a page that a forced reload can open.
- The WASI build cannot list a runtime directory or run startup plugins. Load
  runtime files by exact name, and pack only what Neovim can load. It times its
  own waits by counting the worker’s 1 ms sleeps, so lengthen a sleep only after
  input has been quiet for longer than any such wait.
- Use Hugo’s rendered word count and reading estimate for published Markdown.
  Check rendered Markdown links against the static article, including links
  inside emphasis.
- Keep the published home identical to `./~aymeric/` on disk. Store all original
  media under its `assets/` directory. Verify navigation from the explorer,
  native Neovim commands and browser history.
- Use `README.md` for the home page, `notes/YYYY-MM-DD-slug.md` and
  `talks/YYYY-MM-DD-slug.md` for dated content, and `projects/slug.md` for
  projects. List every entry of a folder in its index, such as `notes/NOTES.md`,
  with one line of description. Use lowercase kebab-case for source slugs.
  Publish each file at the exact path below `~aymeric/`, including its extension
  and date. Open physical directory URLs in nvim-tree. Preserve the former short
  and compact URLs as aliases derived from filenames. Leave alias lists out of
  front matter.
- Name every published content asset `~aymeric/assets/<slug>--<filename>.<ext>`.
  Use the owner’s undated, hyphenated source slug and a descriptive lowercase
  kebab-case filename. Link it from the owner’s Markdown where it belongs. See
  [writing for the workspace](docs/content.md) for examples.
- Author browser code, workers and Node scripts in TypeScript. Run
  `npm run typecheck`, `npm run build` and `npm test` for changes to rendering,
  browser controls or the editor runtime. The browser tests exercise the built
  site. For races between a browser gesture and worker input, hold and release
  the real RPC messages with `withBacklog` from `scripts/worker-backlog.mts`.
- Keep dependencies and editor assets self-hosted. See
  [the workspace architecture](docs/workspace.md) for storage and delivery.
- Use the Node and Hugo versions in `mise.toml` and the committed npm lockfile.
  Prefix commands with `mise exec --` in a shell that does not activate mise.
  Verify dependency changes with a clean install, `npm audit`, archive integrity
  checks and the real editor suite. Preserve the trust boundaries in
  [security and deployment](docs/security.md).
