---
title: "Unfold: interactive map with a medieval vibe"
description: "Explore a Tolkien-inspired map built from real geographic data. Unfold uses GeoJSON, GeoHash, and a custom index to choose features at each zoom level."
category: project
tags: [javascript, geojson, openlayers]
date: 2022-01-01
github: aymericbeaumet/unfold
website: https://unfold.aymericbeaumet.com
---

![Western Europe drawn by Unfold as a Tolkien-like map](../assets/unfold--western-europe.png)

I wanted to create a Tolkien-like map with real-world data. The data comes from [geonames.org] and [geojson.xyz].

The goal was also to experiment with [GeoHash] and [GeoJSON]. I had to develop a custom feature index that supports multiple zoom level to always show the most relevant data.

[Source code](https://github.com/aymericbeaumet/unfold)

[Website](https://unfold.aymericbeaumet.com)

[geonames.org]: https://download.geonames.org
[geojson.xyz]: http://geojson.xyz
[GeoHash]: https://en.wikipedia.org/wiki/Geohash
[GeoJSON]: https://geojson.org
