# Writing for the workspace

The published filesystem lives in [~aymeric/](../~aymeric/). Its root
`README.md` is the homepage. Put notes in `notes/YYYY-MM-DD-slug.md`, talks in
`talks/YYYY-MM-DD-slug.md`, and projects in `projects/slug.md`. The editor uses
the checked-in Markdown, including its front matter.

Each of these folders starts with an index named after it in capitals:
`notes/NOTES.md`, `projects/PROJECTS.md` and `talks/TALKS.md`. Like `README.md`,
an index has no front matter and opens with its title as a heading. List every
entry of the folder in it, the most recent first, as a reference link followed
by one line that says what the reader will find. In `NOTES.md` and `TALKS.md`,
prefix each link with the entry’s date in the form `YYYY-MM-DD · `. The tests
fail when an index misses an entry. An index is not an article: it has no date,
reading time, feed item or short URL, and it leads its folder in the explorer,
the file finder and the directory listing.

When adding or removing a topic, update `tags/TAGS.md`. It lists the topic names
alphabetically and links to their published `/tags/<slug>/` addresses. Each
topic’s list of articles comes from front matter.

Set the title and publication date in front matter. Give each article a
`description` that tells readers what they will learn or find, using facts from
the article. The search metadata and RSS summary use it. For a collection index,
write that description in its opening paragraph. Each document’s public URL is
its path under `~aymeric/`, including the extension. For example,
`notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md` lives at
`/notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md`. A visit that
lands on the homepage moves to `/README.md`. Links within the site keep `/`,
which shows the same file. Nested folders get directory pages automatically. For
example, `projects/example/notes.md` appears in the listing at
`/projects/example/`.

Both readers show each tag as it is written in front matter. The containing
section determines how the date is formatted. Notes and talks show the full
month, day and year. A project shows the years between `date` and `until`, or
“Since” its first year. For a recording, set `timeToWatch` in minutes to show
its duration in the header. The editor status line includes Hugo’s reading
estimate for the published article body.

The build derives short URLs from filenames. For example, both
`/faster-git-clones-with-sparse-checkouts/` and
`/fastergitcloneswithsparsecheckouts/` redirect to the dated file above. These
addresses also preserve source shortcuts and page-bundle downloads. The feed
keeps each original article’s hyphenated URL as its item identifier. When
filenames share a short URL, a real directory has priority, followed by the
earliest dated document. Undated documents come last, with equal dates ordered
by the full source path. Every document keeps its own canonical path. The home
and both reading modes point search engines to the same hosted document. Its
canonical URL ends in `.md/`, which the static host serves directly, while the
editor displays the workspace path ending in `.md`. The sitemap lists authored
pages, topic pages, and their illustrations. Utility directory listings can be
crawled to find links. Authored pages use an explicit `lastmod` or their source
file’s modification time, restored from Git on deploy.

Bookmarks under the former `/posts/` directory redirect to `/notes/`, including
dated and undated article names. Redirects carry the selected mode and heading
fragment. The editor migrates saved browser edits when it opens. Subscribers
continue to use `/feed.xml`.

Each Markdown document is published as an HTML directory index so static hosts
can serve it with the correct content type. A browser without JavaScript may
display a trailing slash after `.md`.

Write each prose paragraph on one source line, including paragraphs inside lists
and blockquotes. Neovim wraps the rendered text to the available width, up to 80
cells. Preserve intentional line breaks in code. Use reference links for URLs in
running prose, for example `[Beside]` with `[Beside]: https://beside.com` at the
end of the file. Long inline destinations can affect Neovim’s native word
wrapping even when vim-markdown conceals them.

Keep images and downloads in `~aymeric/assets/<slug>--<filename>.<ext>`. Use the
owning document’s undated source slug, preserving its hyphens, and a descriptive
lowercase filename. For example, the talk
`talks/2018-09-27-resilience-why-how-what.md` uses `[slides.pdf]` in its
attachment list and defines the path at the end of the file with
`[slides.pdf]: ../assets/resilience-why-how-what--slides.pdf`.

Embed a standalone illustration on its own line and give it descriptive alt
text. Both readers center the image, cap it at 75% of the text width and show
the alt text as an italic caption. Open each project with a screenshot whose alt
text says what it shows. Clicking a project illustration opens the front
matter’s `website` in a new tab, falling back to the `github` repository. Other
illustrations link to the original image. Hugo keeps the original and generates
a WebP preview for images it can transform. SVG and ICO previews use the
original asset. Unsupported media appears as a link to the original file. The
homepage and listings are text-only.

Write articles in Markdown. Raw HTML is omitted from the static reader, and
external links support HTTP, HTTPS and email. The originals under `assets/` are
served directly from the site's origin, so review them before publishing. Treat
standalone HTML and SVG with scripts as site code. Publish a raster image or an
external link for artwork supplied by an untrusted source.
