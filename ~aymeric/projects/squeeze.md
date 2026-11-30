---
title: "Squeeze: rich data extraction"
description: "Squeeze is a Rust command-line tool for extracting URLs and code annotations such as TODOs from text, with integrations for Neovim and tmux."
category: project
tags: [rust, data, parser, cli]
date: 2020-01-01
github: aymericbeaumet/squeeze
---

![Squeeze extracting codetags and HTTP URLs from a few lines of text](../assets/squeeze--codetags-and-urls.png)

I've always been frustrated at my ability to extract data when I was working from the terminal. Extracting URLs, codetags (`// TODO:`, etc) is something that I often do, and it is always resulting in me struggling to get `grep` to do what I need.

This project aims at solving this frustration, and allows to extract data from arbitrary sources. It is easily interoperable with other unix tools. I use it the nvim and tmux integrations on a daily basis.

Check the [readme] to see the possibilities offered by the tool.

[Source code](https://github.com/aymericbeaumet/squeeze)

[readme]: https://github.com/aymericbeaumet/squeeze
