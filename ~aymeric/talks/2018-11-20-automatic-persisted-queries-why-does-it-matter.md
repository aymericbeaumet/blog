---
title: "Automatic Persisted Queries: why does it matter?"
description: "Slides on GraphQL Automatic Persisted Queries and how sending an identifier for a cached query can reduce the bandwidth clients use."
category: talk
tags: [graphql, performance, caching]
date: 2018-11-20
---

[GraphQL] is not to be presented anymore. One main drawback though in comparison to REST is the upstream bandwidth cost can become significant as the number of queries increases.

[Automatic Persisted Queries] aims at addressing this problem by allowing to cache the queries server-side. They can then be queried again through a unique identifier sent by the backend.

Unfortunately this talk was not recorded, but you can find the slides below.

## Attachments

- [slides.pdf]

[GraphQL]: https://graphql.org/
[Automatic Persisted Queries]: https://www.apollographql.com/docs/apollo-server/performance/apq/
[slides.pdf]: ../assets/automatic-persisted-queries-why-does-it-matter--slides.pdf
