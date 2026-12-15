# Page weight, 2026-12-16

What each page of the static export makes the browser download on its first visit, read from the built HTML (`node apps/web/scripts/page-weight.ts apps/web/out`): its scripts (`async`, and those it preloads), its style sheets and the fonts it preloads, and how much they weigh gzipped at level 6. Cloudflare serves them with Brotli or gzip, so the gzipped column is close to what travels; the fonts are already compressed (WOFF2) and count as they are. Code that a page loads later, such as the PDF reader, the document workers, the code sandbox or, since this change, the code highlighter, isn't counted. CI fails a build that goes over its budget: 330 KB of scripts and 500 KB in all, gzipped (the chat page 410 and 580).

Before this change, the chat page loaded 1,380 KB of scripts (419 KB gzipped, 574 KB in all). The code highlighter (rehype-highlight and its languages, 54 KB gzipped) now loads only when a finished answer holds a code block, so the chat page starts with 1,211 KB (371 KB gzipped, 527 KB in all).

| Page | Files | HTML | Scripts | Styles | Fonts | Gzipped in all (scripts) |
| --- | --- | --- | --- | --- | --- | --- |
| `/404` | 15 | 15 KB | 784 KB | 77 KB | 0 KB | 253 KB (235 KB) |
| `/_not-found` | 15 | 15 KB | 784 KB | 77 KB | 0 KB | 253 KB (235 KB) |
| `/admin` | 22 | 17 KB | 958 KB | 77 KB | 138 KB | 449 KB (293 KB) |
| `/auth/callback` | 18 | 21 KB | 796 KB | 77 KB | 138 KB | 397 KB (240 KB) |
| `/chat` | 23 | 17 KB | 1211 KB | 77 KB | 138 KB | 527 KB (371 KB) |
| `/` | 21 | 28 KB | 936 KB | 77 KB | 138 KB | 443 KB (285 KB) |
| `/knowledge` | 23 | 17 KB | 971 KB | 77 KB | 138 KB | 453 KB (297 KB) |
| `/memory` | 22 | 17 KB | 955 KB | 77 KB | 138 KB | 448 KB (292 KB) |
| `/onboarding` | 18 | 21 KB | 814 KB | 77 KB | 138 KB | 402 KB (246 KB) |
| `/privacy` | 17 | 30 KB | 793 KB | 77 KB | 138 KB | 397 KB (239 KB) |
| `/sandbox/` | 1 | 0 KB | 0 KB | 0 KB | 0 KB | 0 KB (0 KB) |
| `/settings` | 23 | 17 KB | 983 KB | 77 KB | 138 KB | 457 KB (302 KB) |
| `/sign-in` | 18 | 20 KB | 803 KB | 77 KB | 138 KB | 399 KB (243 KB) |
| `/terms` | 17 | 30 KB | 793 KB | 77 KB | 138 KB | 397 KB (239 KB) |
| `/usage` | 22 | 17 KB | 951 KB | 77 KB | 138 KB | 447 KB (291 KB) |
