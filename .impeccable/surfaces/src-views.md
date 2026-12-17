---
version: 1
slug: "src-views"
primary_target: "src/views"
related_targets: []
---

# Surface brief: Dev Pulse admin (src/views)

- **Scope:** the whole server-rendered admin. That covers the shell, Dashboard (the anchor), Projects (index/new/edit/show), Integrations (index/new/edit/show), Routing Matrix, Queue, Settings and Login.
- **Mode:** Operate.
- **Audience:** internal engineers/ops at a desk (PRODUCT.md).
- **Job:** see what is wired and in flight; change config safely.
- **Constraints:**
  - Every route, form field, CSRF input, test-anchored id/attribute and behaviour is kept.
  - CSP forbids inline scripts and style attributes, and fonts are self-hosted.
  - The product is shown as "Dev Pulse"; internal identifiers keep `devrelay`.
- **The user names these failures:**
  - status hard to read;
  - decorative or playful;
  - unfamiliar navigation;
  - less information per screen.

## Direction contract

**THESIS:** The category standard, played straight at the level of Vercel, Linear, Stripe and GitHub settings. It refuses the stock Bootstrap admin it replaces: generic cards, saturated badge soup, a top navbar plus a sidebar, and coloured left-border stat boxes.

**OWN-WORLD:**
- **Ground and surfaces:** a neutral grey ground (#F9FAFB) with white panels, 1px #E5E7EB borders, 8px radius and no shadows except on dialogs.
- **Type:** Geist UI at 14px base, with Geist Mono only for keys, slugs, URLs and code.
- **Colour:** one blue accent (#2563EB) for primary actions, focus and current nav.
- **Status:** a dot plus a word (green live, grey off, amber delayed/warning, red failed/error). It is never colour alone.

**STORY:**
- The admin lands on Overview and in seconds reads what is wired (counts with enabled/off split) and what is in flight (queue lanes, Redis state).
- From there they jump to a Project or the Routing Matrix to change something.
- Destructive steps always ask first.

**FIRST VIEWPORT:**
- A 240px white sidebar holds the brand, six sections and the signed-in admin at the bottom.
- The content area opens with a page header (title, one-line description, Redis status pill on the right).
- Below that sit four stat panels in a row, then a two-column row: Live queue (five labelled bar lanes) and Projects (table with slug, types, routes, status).

**FORM:** seed: none (pinned). The user picked the standing-exit canon card, "The usual" ("A clean, modern admin like the tools you already use"), against roll seed:919be0e4747f0ed6.

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
