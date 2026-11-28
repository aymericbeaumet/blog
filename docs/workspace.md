# Workspace architecture

## Rendering and navigation

[~aymeric/](../~aymeric/) is the source for both the published site and the
Neovim filesystem. Hugo mounts the Markdown for its HTML reader and emits a
catalog containing the same file paths and bytes, the public URLs, and the size
and URL of each original in `assets/`. Physical directory URLs open the
corresponding folder in nvim-tree. Legacy tag URLs open generated Markdown
mounted read-only outside the home directory.

A visit that lands on the homepage from elsewhere moves to `/README.md` before
any other script runs, and the page it leaves paints nothing. A link within the
site, a reload, history, and an address naming a directory or a file keep `/`.
Without JavaScript, `/` shows `README.md` itself. The editor selects `README.md`
at either address. Deep links open their corresponding buffers. Switching
between published files updates the real URL, underlying HTML, document title,
share tags and canonical link. Browser Back and Forward reopen existing buffers
without waiting for an HTML fetch. The browser keeps a session cache of visited
HTML pages and skips the login sequence on history traversal. Private files use
URL fragments. Notes and talks use `YYYY-MM-DD-slug.md` within their respective
directories and appear newest first. Each of `notes/`, `projects/` and `talks/`
starts with an index named after it, such as `notes/NOTES.md`. It lists every
entry with one line of description, and the home page links it. Their public
URLs include the directory, date and extension. Former short URLs with and
without hyphens redirect to those addresses. Markdown pages ship as HTML
directory indexes so static hosts serve the correct content type. A host can
append a slash on a direct visit. The browser restores the file URL when
JavaScript is available. Missing URLs in the editor open the closest published
folder, or the homepage if no parent exists. The workspace migrates saved copies
from the former filenames on startup. The explorer and file finder hide the tags
directory and index files. Direct links to legacy tag pages still open the
corresponding buffers.

The Apache-style reader uses ordinary HTML indexes of the same workspace paths,
with parent links, file sizes, modification times and the public-domain Apache
directory icons. Published files and image previews have the same address in
both modes. The homepage opens `README.md` in the reader as well. The listing of
the home is the same page at `/#directory=`, where parent links and `:Directory`
lead, and a style rule shows it without JavaScript. Add `?mode=apache` to read
the static version, or use `:Apache` in Neovim. Removing the mode parameter
restores the default on capable browsers. No browser preference is saved.
`:Directory` opens the containing folder.

Devices whose primary pointer is coarse and cannot hover default to the reader
in either orientation. Save-Data and 2G connections also default to HTML. The
page chooses the mode before requesting the workbench, workspace catalog,
terminal font or WebAssembly. Having chosen Neovim, it requests them together. A
worker downloads and compiles the runtime while the workbench and catalog load.
On a supported browser, `?mode=neovim` opens the editor. Private workspace file
bookmarks also request it because they have no published HTML. The reader works
without JavaScript, when a required browser API is missing, or if the worker
fails.

A script in the head, `assets/js/first-paint.ts`, makes that choice before the
first paint, which waits for it. A page that opens Neovim starts on the
terminal's color with its reader hidden, so the HTML does not flash ahead of the
login or the editor. The editor or the reader then takes over. Only a parsed
document can tell that a bookmarked file is private, so on a device that
defaults to the reader such a bookmark still paints the reader first. Under the
page's Content Security Policy, a browser requests nothing ahead of a script
that it waits for. The style sheet and the entry module therefore come before
that script in the head, and all three load together. In the reader, the script
also notes when the address names the home's listing. A browser applies a
fragment only once the page has parsed, which follows the first paint, and the
skip link replaces it.

The local CRT transcript types and submits `$ ssh guest@aymericbeaumet.com`. The
same SSH command handles an interactive login. Both the opening prompt and the
last-login message get a short pause sampled from the same interval. The typist
uses Tab to complete commands, hostnames and paths. The SSH handshake begins on
Enter and takes about half a second. On first arrival it also waits for the
WebAssembly worker to draw the requested buffer. The simulated Neovim launch
takes about 200 ms. Both durations vary, with SSH averaging 2.5 times as long.
The terminal's first surface and the transcript share a 2.85-second budget from
navigation. If the worker needs longer, the reader returns and visitors can read
the HTML while it finishes opening the editor. Keystrokes and the modem
handshake use synthesized audio when the browser permits playback. Escape opens
the reader. Reduced-motion preferences and browser history traversal bypass the
transcript and keep the terminal's color until the editor draws.

## Editor and files

The login, shell and editor use the same responsive monospace metrics. In Normal
mode, Ctrl+Z (or `:suspend`) hands the terminal to a TypeScript shell. `jobs`
lists the stopped editor and `fg` restores that instance with its cursor,
windows and unsaved buffers intact. Use `pwd`, `cd`, `ls` and `cat` to browse
the workspace, Tab to complete a path and the arrow keys for command history.
`nvim PATH` opens a file or directory. After `:qa`, the shell can start a fresh
editor using saved files. `vim`, `neovim` and `v` also open the editor. Run
`help` for one line per command, or `help COMMAND` for a single entry. `env`
prints the guest environment, including the current and previous directories.
Shell variables such as `$HOME` and `$PWD` work in arguments.

A foreground command owns the terminal until it exits or suspends. From the
guest prompt, `exit` or Ctrl+D on an empty line disconnects SSH and closes the
editor job. Written files survive logout. The local `$` prompt accepts
`ssh guest@aymericbeaumet.com` to reconnect in place. It prints the last-login
line and returns a guest prompt in the workspace home. Run `nvim README.md` to
open the editor. At the outer prompt, `exit` or Ctrl+D leaves the exit message
on screen for five seconds. The transcript then dissolves into the Matrix over
about three seconds. Its characters turn green and fall from where they stood
while the rain and the darker background fade in, followed by the sign-off
message. The Matrix screen stays open until the visitor chooses **Start a new
session** with a click or Enter. Reduced-motion users get the final screen
immediately with a still background. Both shells support `history` and Up/Down
recall, including restoring a partially typed command. Each keeps its own recent
commands in the tab’s session storage across reconnects and reloads.

The outer shell starts in an empty, writable `/`. Its files and working
directory stay in memory while SSH runs and are available again after logout.
The guest starts in `/home/aymeric` and shares its filesystem with Neovim. In
either shell, use `mkdir -p notes`, `echo hello > notes/today.md` and
`echo more >> notes/today.md` to create and append to a file. Use `cat` to read
it and `touch` to create an empty file. Reloading clears the outer filesystem.

`src/nvim/` connects the browser's keyboard, pointer, and line grid to Neovim
using MessagePack-RPC. Grid highlights and pointer targets follow the cell
columns supplied by Neovim, including rows with wide or box-drawing glyphs. A
dedicated worker runs the Asyncify WASI build. Its event loop sleeps a
millisecond at a time, and it counts those sleeps to time its own waits, such as
the second a message stays on screen. A longer sleep therefore stretches them.
Once input has been quiet for fifteen seconds, the worker lengthens each sleep
to 50 ms, or to a second while the page is hidden. Input ends a sleep at once.
Its virtual home is `/home/aymeric`. It contains the published files and each
visitor’s saved edits. Click the `~aymeric/` path in the native status line to
toggle the file tree. The tree starts with assets collapsed. It opens beside the
document on desktop and above it on phones, with keyboard focus in the text. A
band marks the open file across its whole row, with its name in the accent
color. The explorer’s cursor line is a second band, so neither stops where a
name ends. nvim-tree colors names at Neovim’s user priority, which the open
file’s color has to exceed. The grid fills the viewport as it resizes. Markdown
is centered beside the tree and wraps at 80 cells when space allows. In Normal
mode a click or tap follows the link under the pointer, even if the text reflows
before release. Dragging across a link selects text. The block cursor stays
hidden while reading or scrolling. Clicking or tapping into the text or using
the keyboard reveals it. Insert mode and command prompts keep a visible caret.
Plain `j` and `k` move by wrapped screen line. Counted and operator motions
retain Vim semantics. Wheel scrolling in Normal, Visual and Select modes applies
each batch of rows as one counted Neovim motion. Selections keep their anchor,
and custom wheel mappings still receive native mouse input. Reading and editing
use an unnumbered gutter. The status line reserves a fixed width for the mode so
the file path stays in place while selecting or editing. It also shows the file
type and how far the document has scrolled. It reads 0% at the top and 100% when
the end is visible, including files that fit on one screen. Scrolling stops when
the last rendered row reaches the bottom of the reading window. Neovim draws a
one-cell-wide scrollbar in a non-focusable floating window and measures wrapped
paragraphs and inline images in screen rows. A transparent browser control
provides drag, touch and keyboard access and exposes scroll progress to
assistive technology. Standalone images show their source format. Markdown opens
with folding disabled. The title, dates, content type, reading time, talk
duration and tags appear together above a subtle horizontal rule. Every Markdown
document has this header. Its title comes from the front matter, else from the
heading that opens the file, else from the file name. A project shows the years
it spans, as in “Since 2021” or “2013–2014”. A native Neovim split holds the
header from the first screen through the end. Scrolling over the header moves
the article vertically and keeps the title and tags in place, including during a
visual selection. The reading view leaves one blank row below the rule and one
after the last paragraph. Section headings scroll with their text. Insert mode
exposes the original Markdown for editing. Reading hides whole source rows: the
ones behind the header, the line of a figure and the link definitions. The
cursor steps over them, so each key press shows it on a visible row. A wrapped
list item continues below its own text. Opening another document, from the
explorer, a link or a directory listing, shows its text, header, explorer and
margins in the same frame, so the text never moves after it appears. The next
article takes over the header split, and `compose` in `src/nvim/markdown.lua`
withholds the header’s own redraws until the windows around the text are final.

Click a tag such as `#browserify` in an article header, or enter the same query
in the file finder with Cmd+K (Ctrl+K on Linux and Windows). Telescope matches
the tag in Markdown front matter and highlights the matching tag in the preview
header. Append a space and part of a filename to narrow the results, or remove
the tag to search all files. Quote tags with spaces, as in
`#"performance tuning"`. `:FindTag browserify` opens the same query.

Telescope lists filenames on the left in the order of the explorer and previews
the selected file on the right, under its path, with the document’s header,
figures, Markdown and code highlighting. Type to narrow the matches. Moving the
pointer over a result selects it, as the arrow keys do, and shows its preview.
Click or tap a result or the preview to open it, or press Enter. A picker acts
on one press and drops the rest of a double click, which would otherwise reach
the list that the first press opened or the page that it uncovered. The wheel
scrolls the pane under the pointer with one counted command per frame and stops
at its last row. A press on the picker’s frame keeps it open and a press outside
closes it. Telescope scores a prompt twice as it opens and selects its first
result each time. A pointer that moves before then names the row to select
instead, a press waits for the scores, and scoring the same prompt again keeps
the selection.

Tab and Shift+Tab complete native commands such as `:set`. Shift+Escape moves
keyboard focus from the editor to the page’s skip link. On macOS, Option
composes characters as it does in other applications, so layouts that need it
for brackets, braces or the pipe can type them. Option with an arrow or another
named key remains an Alt chord. Dead keys and input methods insert their text
when they commit it.

Use `yy` to copy a whole line, or select text in Visual mode and press `y` to
copy just the selection. Both write plain text to the system clipboard. The
browser’s Copy command, ⌘C, does the same for a Visual or Select mode selection,
as does Ctrl+Shift+C on Linux and Windows. Named registers stay local to Neovim,
and `p` pastes from the editor register even when the browser blocks clipboard
access.

A plain explorer click opens documents and supported images in place. PDF slides
and archives open in another tab. A mail link opens the mail application
directly. Shift-click, Command-click (Ctrl-click on Windows and Linux) or a
middle click opens a separate tab, for an explorer entry as for a link in a
document. Right-click an entry to open it, copy its path or link, or view a
published source on GitHub. Right-click a document for the link under the
pointer, the selection, the file finder, the sections of the page, the explorer,
browser history, the source on GitHub and the Apache view. `:Sections` and
Space, s list the headings of the current document and jump to the chosen one,
which a published page keeps in its address. A click on the first row of the
explorer folds every folder, and the next one unfolds them. Run `:Reader` to
read the published HTML.

Drag the vertical divider to resize the desktop explorer, or the horizontal
divider above a phone-sized document. Neovim keeps the chosen split size when
the tree is reopened during that session.

An image buffer is addressed on its folder’s page, as
`/assets/#file=assets/<filename>`. That page answers any reload, including one
that bypasses the cache and the service worker, so Cmd+R and Cmd+Shift+R bring
the editor back on every address it sets. The Apache reader previews the picture
at the same address. Once the service worker controls the site, opening the
original’s `/assets/<filename>` URL as a document also opens the editor, which
then moves to the folder’s address. Image embeds, downloads with `?raw=1`, and
cold direct visits without a controlling worker receive the original file.

A successful write stores the changed text under a per-file key in the site's
local storage. Clearing the site's browser data removes the private workspace.
If browser storage is unavailable, the editor reports that the save applies only
to the current session. The site sends no file edits to a server.

## Plugins

nvim-tree reads the mounted filesystem through a WASI directory adapter.
Telescope uses an in-memory finder, so file search runs inside Neovim without
launching external programs. vim-markdown supplies Markdown syntax and conceal.
Other files and `:help` use the runtime’s syntax files. The WASI build cannot
list a runtime directory, so workspace Lua loads each syntax file by name. The
runtime’s startup, filetype and indent plugins never run for the same reason.
The first Markdown frame renders before Neovim sources syntax for fenced
examples. It scans for new languages again as the visitor edits. Fences support
Go, Rust, C, C++, C#, Java, Kotlin, Swift, Python, Ruby, JavaScript, TypeScript,
JSX/TSX, PHP, R, Dart, PowerShell, Bash/sh, Zsh, Lua, Vimscript, SQL, HTML, XML,
CSS, JSON, YAML, TOML, INI, Dockerfiles, Makefiles and diffs. Labels are
case-insensitive and accept common aliases such as `golang`, `rs`, `py`, `js`,
`ts` and `yml`. Other labels retain the Markdown code style. The language table
in `scripts/pack-runtime.cts` supplies both the archive and the plugin’s label
map. Reference definitions are hidden while reading and available in Insert
mode. Pressing Space loads mini.clue and shows shortcuts for file search, the
sections of the document, the explorer, browser history, guest shell and Apache
reader. Workspace Lua configures native colors, wrapping, mouse interactions,
mobile splits and link navigation.

The image.nvim integration uses Hugo’s image dimensions for layout and WebP
previews for display, twice the pixels of a figure for dense screens. A figure
sits in the middle of the text column above its centered caption. It spans up to
the text width, 14 rows and 45% of the window. An image opened on its own fills
the window above its name. Neither grows past the pixels of its preview. Its
rows are laid out before the frame that first shows the document, so the text
below never moves. The browser draws the visible portions in Neovim’s line grid,
including the portions left visible beneath Telescope and those inside a
Telescope preview. Original files stay available for native reads from the
worker on demand. The plugin commits and archive checksums live in
`scripts/nvim-plugins.json`. A clean build downloads and verifies the sources
and includes their licenses. Visitors receive all plugins from the blog origin.

## Static delivery

`npm run build` prepares two self-hosted IBM Plex Mono fonts, compresses the
Neovim binary, and packages the runtime files needed for Markdown, core editing
and selected help topics. The archive leaves out what this build cannot load:
startup, filetype and indent plugins, menus, autoload scripts other than the
clipboard provider, plugin manuals and Telescope’s demonstration data. Hugo
fingerprints these assets and the browser modules. All are served from the
site's origin.

GitHub Pages controls the HTTP response headers. The production service worker
caches fingerprinted assets on first use, reuses them by content hash and
removes obsolete entries after a deployment. Page HTML uses normal browser
navigation and caching. The guest shell loads once the editor is ready, so the
first Ctrl+Z needs no network. The page’s theme color is the reader’s white, and
the terminal’s dark background while the login, editor or shell covers it. The
deployment gives each published file the time of its last commit, which the
directory indexes show as its modification time. The runtime works on a static
host without custom cross-origin isolation headers. Licenses ship in
`/licenses/`.
