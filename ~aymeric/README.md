# Aymeric Beaumet

I’m a French software engineer based in Paris and a co-founder of [Beside]. I build developer tools in Go and Rust and spend most of my day in Neovim and tmux.

## Explore

In Neovim, click a filename to open it, or right-click it for more actions. Press Space for shortcuts, or ⌘K (Ctrl+K on Linux and Windows) to find a file by name.

- [Notes](notes/NOTES.md)
- [Projects](projects/PROJECTS.md)
- [Talks](talks/TALKS.md)
- [Tags](tags/TAGS.md)
- [Subscribe via RSS](/feed.xml)
- [Browse the source on GitHub]

My [dotfiles] hold the configuration I use on macOS and Linux. I also built [Gors] to explore how a Go compiler works, and [Squeeze] to extract data on the command line.

## Get in touch

- [Email](mailto:hi@aymericbeaumet.com)
- [GitHub]
- [LinkedIn]
- Follow me on [X](https://x.com/aymericbeaumet)

## Under the hood

This website doesn’t just look like Neovim: it actually runs _in_ [Neovim]. On desktop, your browser boots a real Neovim 0.12 WebAssembly build inside a Web Worker over an in-memory WASI filesystem, with `nvim-tree`, Telescope, `vim-markdown`, `mini.clue`, and `image.nvim` driving the interface through Neovim’s native `ext_linegrid` protocol.

Because it is a real editor, you can use it like one: press `i` to edit any file, `:w` to save changes in your browser, `:edit notes.md` to open a scratchpad, `Ctrl+Z` to drop into the guest shell (`fg` brings you back), or `:Apache` (and `?mode=apache`) to switch to the classic HTML reader built with [Hugo]. Everything is self-hosted, works offline, and falls back to plain HTML on touch devices and browsers without JavaScript.

[Beside]: https://beside.com
[dotfiles]: projects/dotfiles.md
[Gors]: projects/gors.md
[Squeeze]: projects/squeeze.md
[Neovim]: https://neovim.io
[Hugo]: https://gohugo.io
[Browse the source on GitHub]: https://github.com/aymericbeaumet/blog/tree/main/~aymeric
[GitHub]: https://github.com/aymericbeaumet
[LinkedIn]: https://www.linkedin.com/in/aymericbeaumet
