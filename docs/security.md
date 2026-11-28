# Security and deployment

The production site serves public files. The interactive editor and guest shell
run in the visitor’s browser. Written edits belong to the origin’s local
storage. Anyone with access to that browser profile, or trusted code served by
the same origin, can read them. The shell exposes a small guest environment and
built-in commands. SSH login and logout simulate a terminal connection.

## Browser and workspace

Production documents carry an early Content Security Policy restricting scripts,
styles, fonts, images, workers and fetches to the site. Forms, embedded frames,
objects and base URL changes are disabled. Framed visits get the public HTML
reader. The editor, private files and shell require a top-level visit.

Hugo renders published Markdown with raw HTML disabled. Neovim loads bundled Lua
modules from trusted paths. Workspace paths and links cross an explicit
validation boundary when the browser dispatches native file or directory
operations. The browser reads published pages from the same origin and checks
the WASM binary, the runtime archive, and the editor and shell modules against
the digests in the built page. A module is imported only after its verified
preload succeeds. Browsers without module preloading import it unchecked, and no
browser can pin a worker script. The production service worker checks
fingerprinted responses before caching.

## Build and release

The deployment uses pinned tool versions, archive checksums, an npm lockfile,
and GitHub Actions pinned to commit SHAs. The build has read-only repository
access and runs without persisted checkout credentials. Only the deployment job
can publish the completed Pages artifact. CI installs npm dependencies with
lifecycle scripts disabled and runs the project’s explicit build steps. Archive
and artifact validation excludes symlinks from published output. Each job has a
time limit.

To repeat the dependency checks, use `mise install`, `npm ci --ignore-scripts`,
`npm audit` and `npm audit signatures`. Run `npm run typecheck`, `npm run build`
and `npm test` to verify the published site and actual editor. The npm advisory
database covers npm packages. Check the upstreams separately when changing
Neovim, plugins, tool binaries or Actions.

## Hosting boundary

GitHub Pages serves the original attachments directly. Review them as trusted
site content, especially active formats such as SVG or HTML. A page’s policy
does not protect a separately navigated attachment or set response headers on a
worker. Framing restrictions for the entire origin (`frame-ancestors`) require
an HTTP response header. The repository controls its generated pages, while
GitHub controls the public host’s response headers and HTTPS enforcement.
[CSP delivery](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors)
and
[Pages HTTPS settings](https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https).
