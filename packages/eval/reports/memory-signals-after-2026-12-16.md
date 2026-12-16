# The memory quick check in other languages (after), 2026-12-16

Each message goes through the app's `memorySignal`, the check that decides whether a turn asks the memory model about it. A message worth remembering that it misses is never remembered on its own; one it lets through for nothing costs one small model call.

## Tuning set (`memory-signals.v1`)

The messages the patterns were written from.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 4/4 (100.0%) | 0/3 (0.0%) |
| hi-Latn | 3/3 (100.0%) | 0/2 (0.0%) |
| mr | 2/2 (100.0%) | 0/1 (0.0%) |
| bn | 2/2 (100.0%) | 0/1 (0.0%) |
| ta | 2/2 (100.0%) | 0/1 (0.0%) |
| te | 2/2 (100.0%) | 0/1 (0.0%) |
| es | 3/3 (100.0%) | 0/2 (0.0%) |
| fr | 3/3 (100.0%) | 0/2 (0.0%) |
| de | 3/3 (100.0%) | 0/2 (0.0%) |
| pt | 2/2 (100.0%) | 0/1 (0.0%) |
| All | 26/26 (100.0%) | 0/16 (0.0%) |

### Wrong (0)

None.

## Held-out set (`memory-signals-held-out.v1`)

Written at the same time, before any pattern, and never used to write one: the fairer measure of messages the patterns have not seen.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 3/3 (100.0%) | 0/2 (0.0%) |
| hi-Latn | 2/2 (100.0%) | 0/1 (0.0%) |
| mr | 1/1 (100.0%) | 0/1 (0.0%) |
| bn | 1/1 (100.0%) | 0/1 (0.0%) |
| ta | 1/1 (100.0%) | 0/1 (0.0%) |
| te | 0/1 (0.0%) | 0/1 (0.0%) |
| es | 2/2 (100.0%) | 0/2 (0.0%) |
| fr | 2/2 (100.0%) | 0/1 (0.0%) |
| de | 2/2 (100.0%) | 0/2 (0.0%) |
| pt | 2/2 (100.0%) | 0/1 (0.0%) |
| All | 16/17 (94.1%) | 0/13 (0.0%) |

### Wrong (1)

- te, “నేను టీచర్‌ని.”: missed.

## Trigger words, tuning (`memory-signals-trigger-words.v1`)

Ordinary messages that use the check's words (always, from now on, note, my, I am…), written from a probe of the first patterns and used to tighten them.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi-Latn | 0/0 | 0/3 (0.0%) |
| hi | 0/0 | 0/5 (0.0%) |
| de | 0/0 | 0/4 (0.0%) |
| es | 0/0 | 1/6 (16.7%) |
| fr | 0/0 | 1/3 (33.3%) |
| pt | 0/0 | 0/1 (0.0%) |
| bn | 0/0 | 0/1 (0.0%) |
| ta | 0/0 | 0/1 (0.0%) |
| te | 0/0 | 0/1 (0.0%) |
| mr | 0/0 | 0/1 (0.0%) |
| All | 0/0 | 2/26 (7.7%) |

### Wrong (2)

- es, “Mi perro no come, ¿qué hago?”: let through (about_me).
- fr, “Je travaille sur un projet React, comment ajouter un routeur ?”: let through (about_me).

## Trigger words, held out (`memory-signals-trigger-words-held-out.v1`)

Written before the patterns were tightened and never used to tighten them: ordinary messages with the check's words, and lasting facts phrased in new ways.

| Language | Worth remembering, let through | Nothing lasting, let through anyway |
|---|---|---|
| hi | 2/2 (100.0%) | 0/2 (0.0%) |
| hi-Latn | 1/1 (100.0%) | 0/2 (0.0%) |
| mr | 1/1 (100.0%) | 0/1 (0.0%) |
| bn | 1/1 (100.0%) | 0/1 (0.0%) |
| ta | 1/1 (100.0%) | 0/1 (0.0%) |
| te | 1/1 (100.0%) | 0/1 (0.0%) |
| es | 2/2 (100.0%) | 0/2 (0.0%) |
| fr | 1/2 (50.0%) | 0/2 (0.0%) |
| de | 1/2 (50.0%) | 0/3 (0.0%) |
| pt | 2/2 (100.0%) | 0/2 (0.0%) |
| All | 13/15 (86.7%) | 0/17 (0.0%) |

### Wrong (2)

- fr, “Je suis végétalienne.”: missed.
- de, “Antworte bitte immer auf Englisch.”: missed.
