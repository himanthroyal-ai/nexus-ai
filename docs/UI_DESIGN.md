# NEXUS AI — UI Design Direction

> Status: **Phase 0 draft — awaiting approval.**
> Visual reference: the user-supplied Dribbble shot "LucidAI – Glassmorphism AI Chat Model Dashboard" (LAIN UI/UX). We adopt its **layout language** — charcoal surfaces, a single vivid accent, unboxed assistant answers, outlined user pills, a dense sidebar with a usage meter — but NEXUS AI has its **own name, logo, copy and component set**. We do not reuse that shot's branding or assets. The bezel/device frame in the shot is presentation styling; the real app is full-bleed.

## 1. Principles

1. **Calm, dense, fast.** It's a tool used for hours: low-chroma surfaces, one accent, tight but readable spacing.
2. **The accent means "act" or "live".** Yellow is reserved for the primary action, the send button, the active streaming indicator and usage meters — never decoration.
3. **Trust is visible.** Every answer can show where it came from (sources, memory, tools, model, verification) without cluttering the text.
4. **Nothing fake.** A button exists only if its feature works. No "Add to Slack", no "Get Pro" (there is no paid tier); unbuilt features stay hidden behind feature flags.

## 2. Design tokens

### Color (dark theme — default)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0A0A0B` | App background |
| `--surface-1` | `#111113` | Sidebar, chat canvas |
| `--surface-2` | `#18181B` | Composer, user message pill, cards |
| `--surface-3` | `#202024` | Hover, active nav item |
| `--border` | `rgb(255 255 255 / 0.08)` | Hairlines |
| `--border-strong` | `rgb(255 255 255 / 0.14)` | Focused inputs, pills |
| `--text` | `#EDEDEF` | Primary text |
| `--text-muted` | `#A1A1AA` | Secondary text (≈7:1 on surface-1) |
| `--text-subtle` | `#8B8B94` | Metadata, timestamps (≥4.5:1) |
| `--accent` | `#FFD60A` | Primary buttons, send, meters |
| `--accent-hover` | `#FFE14D` | |
| `--on-accent` | `#111111` | Text/icons on accent fill |
| `--success` / `--warning` / `--danger` / `--info` | `#34D399` / `#FB923C` / `#F87171` / `#60A5FA` | Status only |

**Light theme:** `--bg #F7F7F5`, surfaces `#FFFFFF` / `#F1F1EF` / `#E8E8E5`, text `#18181B` / `#52525B` / `#6B6B73`. The accent stays `#FFD60A` **as a fill with dark text**; accent-coloured *text or icons* switch to `--accent-text #935A06` because yellow text on white fails contrast. That amber is dark enough for 4.5:1 on every light surface and on the yellow tints behind chips and toggles (Phase 6: `#A16207` fell to 4.2:1 on a tinted button).

### Type, shape, motion

- **Fonts:** Geist Sans (UI) and Geist Mono (code), both OFL-licensed and self-hosted via `next/font`.
- **Scale:** 12 (meta) · 13 (sidebar, chips) · 14 (UI) · 15/1.65 (message body) · 20/28 (headings).
- **Radius:** 8 (controls) · 12 (pills, cards) · 16 (panels, composer).
- **Glass:** reserved for floating layers (model menu, command palette, popovers): `surface-2 @ 72%` + `backdrop-blur(16px)` + `--border` + 1px top inner highlight. The main panels stay opaque for readability and performance.
- **Motion:** 150–200 ms ease-out for hovers and panels; streaming text is appended without layout jumps; `prefers-reduced-motion` disables non-essential animation.

## 3. Layout

```
┌──────────────┬─────────────────────────────────────────────────────────────┐
│ ◆ NEXUS   ⇤  │  Auto ▾                       ● Healthy  Docs  Feedback (◐)▾│  ← top bar 52px
│ ┌──────────┐ ├─────────────────────────────────────────────────────────────┤
│ │Personal ⇕│ │                                                             │
│ └──────────┘ │        ◆  assistant answer, unboxed, markdown…              │
│ [+ New chat] │           [1] source  [2] source   ✓ 3/3 citations verified │
│ ⌕ Search  ⌘K │           ⎘ ↻ ‹2/3› 👍 👎   Gemini · 1.4s                     │
│ ▦ Knowledge  │                                   ┌────────────────────────┐│
│ ◎ Memory     │                                   │ user message pill      ││
│ PINNED     + │                                   └────────────────────────┘│
│  • Thesis…   │        ◆  ▸ Working: searched web (4) · read 2 pages · ✓    │
│ RECENT     + │                                                             │
│  Today       │  ┌────────────────────────────────────────────────────────┐ │
│   • Draft…   │  │ +  Ask anything                                 🎙  (➤) │ │
│  Yesterday   │  │ ───────────────────────────────────────────────────────│ │
│   • Debug…   │  │ 📎 report.pdf ×   [Web] [Docs ▾] [Memory]      Auto ▾   │ │
│ ──────────── │  └────────────────────────────────────────────────────────┘ │
│ Today 12/50 ▬│                                                             │
│ (◐) Name   ⚙ │                                                             │
└──────────────┴─────────────────────────────────────────────────────────────┘
  264px (collapses to 64px rail)          chat column max 760px, centered
```

## 4. Reference → NEXUS mapping

| Element in the reference | NEXUS AI equivalent | Backed by (phase) |
|---|---|---|
| Workspace switcher ("Gene Space · Work") | **Project switcher** (Personal / named projects) | Projects table (2), UI (9) |
| Yellow "New Project" | Yellow **New chat** (new project lives in the switcher) | Conversations (3) |
| Dashboards / Search Chats / Integrations | **Search** (⌘K palette), **Knowledge**, **Memory** — Usage lives in the avatar menu | Search RPC (3), RAG (6), Memory (5) |
| Pinned + Recent Chats (Today / Yesterday) | Same, plus "Previous 7 days" / "Older"; row menu: rename, pin, move to project, delete | Conversations (3) |
| Token meter "70/100" + Get Pro | **Daily usage meter** showing the real fair-share cap and reset time; no upsell | user_daily_usage (4) |
| Model dropdown "ChatGPT-5" | **Model picker**: *Auto (router)* + available free models, with provider health dots and remaining-quota hints | Router (4) |
| Add to Slack / Docs / Feedback / Support | **System status dot** (→ health page), **Docs** (→ README/guide), **Feedback** (stored in DB); no Slack until it exists | Health (4), feedback (3) |
| Unboxed assistant answer with references list | Same, plus inline `[n]` citation chips with hover previews (page number, snippet, URL) | RAG (6), Research (8) |
| Outlined user pill | Same, with hover actions: edit (creates a branch), copy | Branching (3) |
| "✓ Tone: Formal  ✓ Verified: 3/3 factual claims" | **Trust strip** — only facts we actually computed: citations verified *x/y*, sources used, memory used, tools run, model + latency | Verification (6–7) |
| Composer: "+ Ask anything", mic, yellow send; "Attach files", model pill | Same layout; send ↔ **stop** while streaming; toggles for Web / Docs / Memory; attachment chips with upload progress | Chat (3), uploads (6), voice (8) |

## 5. Signature components

- **Trust strip** (under every assistant message): source chips, verification badge, memory/tool indicators, model + latency, and actions (copy, regenerate, branch navigator `‹ 2/3 ›`, 👍/👎 with reason).
- **Agent timeline:** collapsible live list of steps streamed over SSE — *Planning → Searching web (4 results) → Reading 2 pages → Verifying citations* — each step expandable to show tool input/output summaries; approval cards for consequential actions (Approve / Deny with exact arguments).
- **Citation hover card:** document title + page, or site + URL, with the quoted passage; click opens the document viewer at that page or the web page.
- **Quota-aware model picker:** "Auto" by default. Each model shows capability icons (tools, vision, long context), health and "~N left today". Gemini models carry an "opt-in" badge and are disabled, with a one-line reason, when the user hasn't opted in, is in a restricted region, or the conversation includes private context.
- **Memory chip:** when memories influenced an answer, a chip lists which ones; one click to edit or forget.

## 6. Screens

1. **Sign in.** "Continue with GitHub" / "Continue with Google" as primary buttons, Turnstile, clear error states. The email/password form appears only once a free SMTP provider is configured.
2. **Onboarding:**
   - Confirm 18+ and accept the terms.
   - Name, language, response style, memory on/off.
   - **Optional Gemini opt-in**, explained in plain language: "More capacity and a 1M-token context. Google may use these chats to improve its products, and reviewers may read them. Your memories and documents are never sent." Defaults to off; hidden for EEA/UK/CH visitors.
3. **Chat** — welcome state with four capability-grounded suggestions (summarize a PDF, research with sources, analyze a CSV, explain code); conversation view.
4. **Search palette (⌘K)** — chats, documents, memories.
5. **Knowledge manager** — knowledge bases, document upload with live parse/embed progress, status, chunk preview, re-index, delete.
6. **Memory manager** — list by kind, search, edit, pin, delete, "forget everything", toggle auto-extraction.
7. **Settings** — Profile · Personalization (custom instructions, style, language) · Models (default model; bringing your own keys was declined, ARCHITECTURE ADR-018) · Privacy & data (consent, export, delete account) · Security (password, MFA, sessions).
8. **Usage** — your messages/tokens/searches over time against caps.
9. **Admin** (admin role only) — provider quotas and health, model enable/disable, error rates and p50/p95 latency, database size vs. 500 MB, evaluation results.

Every screen designs its **empty, loading (skeleton), error (with retry + trace id), quota-exhausted and offline** states. A chat answer also has an **interrupted** state: the stream ended without its `done` event. The partial text stays visible, marked as incomplete, with **Retry**.

## 7. Accessibility & responsiveness

- WCAG 2.2 AA: contrast-checked tokens, visible 2px accent focus rings, full keyboard operation, `aria-live="polite"` announcement when a response *finishes* (not per token), labelled icon buttons, reduced-motion support.
- Shortcuts: `Ctrl/⌘+K` search, `Ctrl/⌘+Shift+O` new chat, `Esc` stops generation while the composer is focused, `↑` edits the last message.
- Breakpoints: ≥1280 full layout · 768–1279 sidebar collapses to rail · <768 sidebar becomes a drawer, composer full-width, trust strip wraps.
- Automated checks: axe in Playwright on every screen, and on its states, in both themes (`pnpm e2e`); visual regression snapshots of every screen in both themes at all three layouts (`pnpm e2e:visual`: the static export with fixed data and a fixed clock, in Playwright's Linux image, so a picture taken locally matches CI's). After a change meant to look different, `pnpm e2e:visual --update-snapshots` retakes them; look at each changed picture before committing it.
