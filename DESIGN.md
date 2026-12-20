---
name: Dev Pulse
description: Internal admin for a self-hosted notification hub that routes developer Notifications to Discord and Slack.
colors:
  ground: "#f9fafb"
  surface: "#ffffff"
  surface-sunken: "#f3f4f6"
  border: "#e5e7eb"
  border-strong: "#d1d5db"
  ink: "#111827"
  ink-secondary: "#4b5563"
  ink-tertiary: "#6b7280"
  signal-blue: "#2563eb"
  signal-blue-deep: "#1d4ed8"
  signal-blue-wash: "#eff6ff"
  signal-blue-edge: "#bfdbfe"
  live-green: "#16a34a"
  live-green-text: "#15803d"
  live-green-wash: "#f0fdf4"
  live-green-edge: "#bbf7d0"
  caution-amber: "#d97706"
  caution-amber-text: "#b45309"
  caution-amber-wash: "#fffbeb"
  caution-amber-edge: "#fde68a"
  fault-red: "#dc2626"
  fault-red-text: "#b91c1c"
  fault-red-wash: "#fef2f2"
  fault-red-edge: "#fecaca"
  off-grey: "#9ca3af"
typography:
  display:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.5
  body:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Geist, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.5
  mono:
    fontFamily: "Geist Mono, ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  tag: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  full: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  page-x: "36px"
  page-top: "28px"
components:
  button-primary:
    backgroundColor: "{colors.signal-blue}"
    textColor: "{colors.surface}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "34px"
  button-primary-hover:
    backgroundColor: "{colors.signal-blue-deep}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "34px"
  button-secondary-hover:
    backgroundColor: "{colors.surface-sunken}"
  button-danger:
    backgroundColor: "{colors.fault-red}"
    textColor: "{colors.surface}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "34px"
  button-danger-hover:
    backgroundColor: "{colors.fault-red-text}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink-secondary}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "34px"
  button-ghost-hover:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink}"
  button-sm:
    typography: "{typography.label}"
    padding: "0 10px"
    height: "28px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: "6px 10px"
    height: "34px"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "16px"
  nav-item:
    textColor: "{colors.ink-secondary}"
    rounded: "{rounded.sm}"
    padding: "7px 10px"
  nav-item-current:
    backgroundColor: "{colors.signal-blue-wash}"
    textColor: "{colors.signal-blue-deep}"
  tag:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.ink-secondary}"
    typography: "{typography.label}"
    rounded: "{rounded.tag}"
    padding: "1px 7px"
  pill:
    backgroundColor: "{colors.surface}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "3px 10px"
  switch:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-tertiary}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    height: "26px"
  switch-on:
    backgroundColor: "{colors.live-green-wash}"
    textColor: "{colors.live-green-text}"
  switch-paused:
    backgroundColor: "{colors.caution-amber-wash}"
    textColor: "{colors.caution-amber-text}"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    width: "min(480px, calc(100vw - 32px))"
---

# Design System: Dev Pulse

## Overview

**Creative North Star: "The Usual, Done Right"**

Dev Pulse is the category-standard admin played straight: a neutral grey ground, white bordered panels, one blue, and status that reads as a dot plus a word. It sits in the same family as the Vercel dashboard, Linear, the Stripe Dashboard and GitHub settings, and it earns its place by craft rather than by novelty. An engineer who has used any of those tools should know where everything is before reading a label.

The system is quiet so that state can be loud. Almost every surface is white on grey with hairline borders; colour appears only where it means something (the primary action, focus, the current page, and the four status hues). Density is high and the type is small (14px base) because the user is at a desk, in short focused sessions, scanning what is wired and what is in flight.

It deliberately replaces the stock Bootstrap admin it grew out of: no generic cards with drop shadows, no saturated badge soup, no top navbar stacked over a sidebar, no coloured left-border stat boxes.

**Key Characteristics:**
- Flat: white panels on a #f9fafb ground, 1px borders, no shadows except the dialog.
- One blue for intent; green, grey, amber and red only for status.
- Status is always a dot plus a word.
- Geist for UI, Geist Mono only for keys, slugs, URLs and code; both self-hosted.
- A fixed 240px left sidebar that collapses to a horizontal top bar under 860px.
- No framework: one hand-written stylesheet (`src/public/css/app.css`) and behaviour wired through data-attributes in static JS.

## Colors

A cool neutral grey scale carries the whole interface; a single blue marks intent, and four status hues each come as a set of solid, text, wash and edge.

### Primary
- **Signal Blue** (#2563eb): primary buttons, the focus ring, checkbox accent, the brand mark, the input focus border.
- **Signal Blue Deep** (#1d4ed8): primary hover, link text, current nav text, current snippet tab text.
- **Signal Blue Wash** (#eff6ff) and **Edge** (#bfdbfe): current nav background, the inline edit row, `.tag.is-accent`, `.callout.is-info`, the current snippet tab, text selection.

### Status
- **Live Green** (#16a34a dot, #15803d text, #f0fdf4 wash, #bbf7d0 edge): enabled, up, a Route that is on.
- **Caution Amber** (#d97706 dot, #b45309 text, #fffbeb wash, #fde68a edge): delayed, warning, and a Route that is on but paused by a disabled Integration or Type.
- **Fault Red** (#dc2626 dot, #b91c1c text, #fef2f2 wash, #fecaca edge): failed, down, destructive buttons, the danger panel, required-field asterisk.
- **Off Grey** (#9ca3af): the hollow ring of an off status; also the input and switch hover border.

### Neutral
- **Ground** (#f9fafb): page background, table header row, group rows, fieldsets, dialog footer, code blocks.
- **Surface** (#ffffff): sidebar, panels, inputs, dialogs.
- **Surface Sunken** (#f3f4f6): hover fill for buttons and nav, tags, key chips, lane tracks, disabled inputs.
- **Border** (#e5e7eb) and **Border Strong** (#d1d5db): hairlines between everything; strong borders outline controls (buttons, inputs, switches).
- **Ink** (#111827), **Ink Secondary** (#4b5563), **Ink Tertiary** (#6b7280): primary text, supporting text and inactive nav, then descriptions, table headers and metadata.

### Named Rules
**The One Blue Rule.** Blue means "this is the action, the focus, the link or where you are". It never encodes status, never fills a chart lane, and never decorates. A neutral quantity (the Waiting queue lane) uses Ink Secondary, not blue.

**The Four Status Hues Rule.** Status uses green (live), grey (off), amber (warning, delayed, paused) and red (failed, error), and nothing else. A thing that is switched on but cannot deliver is amber, never green.

## Typography

**UI Font:** Geist (fallback -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial), variable 100 to 900, self-hosted woff2 with latin and latin-ext subsets and `font-display: swap`. A precise, neutral grotesque in the Vercel lineage.
**Mono Font:** Geist Mono (fallback ui-monospace, SF Mono, Menlo, Consolas), used only for identifiers: API keys, key IDs, slugs, webhook URLs, curl snippets and code.

Geist and Geist Mono are a pinned choice of this direction; the overused-font detector rule is ignored for them in `.impeccable/config.json`.

### Hierarchy
- **Display** (600, 28px, 1.2, -0.02em, tabular figures): stat panel values only.
- **Headline** (600, 20px, 1.3, -0.015em): the page `h1` in the page header and the login title.
- **Title** (600, 14px): panel headings; dialog headings step up to 16px.
- **Body** (400, 14px, 1.5): default text, table cells at 13px.
- **Body Small** (13px): descriptions, buttons, inputs, labels, status words, breadcrumbs; page descriptions cap at 72ch.
- **Label** (500, 12px): table column headers, key/value terms, tags, pills, small buttons, help text.
- **Mono** (13px, or 0.92em inline; 12px in `.ident` and code blocks): identifiers and code.

**The Tabular Numbers Rule.** Every count (stats, lane counts, numeric table columns) uses tabular figures and right alignment in tables.

## Layout

- **Shell:** a two-column grid of a 240px sticky white sidebar and a fluid main area. The sidebar holds the brand, six nav sections, and the signed-in admin with sign-out pinned to the bottom.
- **Page:** main padding 28px top, 36px sides, 48px bottom; content capped at 1280px (forms at 760px with `.page-narrow`), stacked with a 20px gap.
- **Page header:** title plus one-line description on the left, actions or a status pill on the right, bottom-aligned and wrapping.
- **Grids:** `.stats` is four equal columns with a 16px gap; `.cols-2` is two equal columns; `.cols-main` is fluid plus a 360px rail; `.queue-grid` is five columns.
- **Spacing rhythm:** a 4px base, used mostly as 8, 12, 16 and 20px. Panel padding is 16px; panel head and foot padding is 12px by 16px; form fields stack at 18px.
- **Breakpoints:** at 1100px the main/rail split stacks, stats go to two columns and the queue grid to three. At 860px the sidebar becomes a sticky horizontal top bar (nav icons and admin name hidden), the main padding drops to 20px by 16px, and two-column forms, key/value lists and inline edit grids stack. At 520px, `.hide-sm` columns disappear (the dashboard Types column), stats tighten and the routing matrix narrows.
- **Overflow:** wide tables scroll inside `.table-wrap`, never the page. Flex and grid children of `.page`, `.stack` and `.cols` get `min-width: 0` for this reason.

**The Class-Not-Style Rule.** The CSP forbids inline `style=` attributes, so a dynamic width is a class. Queue lane fills use the `.w-0` to `.w-100` buckets (0, 5, then steps of 10 percent), picked server-side.

## Elevation & Depth

Flat with tonal layering. Depth comes from the ground/surface/sunken steps and 1px borders, not from shadows.

**Shadow Vocabulary**
- **Dialog** (`0 20px 40px -12px rgb(17 24 39 / 0.25), 0 2px 6px rgb(17 24 39 / 0.08)`): the only resting shadow, on the modal `<dialog>`, over a backdrop of `rgb(17 24 39 / 0.4)`.
- **Stat hover lift** (`0 1px 2px rgb(17 24 39 / 0.06)`): a hairline shadow that appears only while hovering a linked stat panel, together with a strong border.
- **Focus ring** (`0 0 0 2px #fff, 0 0 0 4px #2563eb`): a box-shadow ring on every `:focus-visible`. Inputs instead take a blue border plus a 3px `rgb(37 99 235 / 0.15)` halo.

**The Flat Panel Rule.** Panels, tables, cards and the sidebar never carry a resting shadow. If something needs to stand apart, it gets a border or a ground change.

## Shapes

- **Radii:** 4px for tags, key chips, snippet tabs and lane tracks; 6px for buttons, inputs, nav items and code blocks; 8px for panels, fieldsets and callouts; 12px for dialogs; full round for pills, switches, status dots and avatars.
- **Borders:** 1px everywhere. Controls use Border Strong; containers use Border. The danger panel swaps to the red edge.
- **Status dot:** an 8px circle; "off" is a hollow 1.5px grey ring rather than a filled dot.
- **Icons:** one authored set of 16px stroke SVGs (1.5 stroke, round caps and joins, `currentColor`) in `src/views/partials/icon.ejs`. No icon fonts, no emoji, no third-party icon packages.

## Components

### Buttons
Compact, quiet and rectangular. 34px tall (28px for `.btn-sm`), 14px horizontal padding, 6px radius, 13px medium text, an optional 16px icon at a 6px gap. Transitions are 150ms on the house ease (`cubic-bezier(0.16, 1, 0.3, 1)`); pressing nudges the button down 0.5px.
- **Secondary (default `.btn`):** white with a strong border; hover fills Surface Sunken.
- **Primary:** Signal Blue fill and white text; hover deepens. One per view region.
- **Danger:** Fault Red fill; used only for the confirming button inside a destructive dialog. `.btn-danger-outline` (red text and edge) opens that dialog from the page.
- **Ghost:** borderless, Ink Secondary; used for Cancel, row actions and dismiss. `.btn-ghost-danger` reddens on hover.
- **Disabled:** 50% opacity, no pointer events.

### Status and pills
A dot plus a word, 13px medium, never wrapping except inside `.stat-sub`. Variants `is-live`, `is-off`, `is-warn` and `is-error` colour both dot and word. `.pill` wraps a status in a fully rounded 12px chip with the matching wash and edge, used in page headers (Redis, Project enabled).

### Tags
A 4px-radius, 12px label on Surface Sunken with a border: Notification Type keys, counts and providers. Accent, warn and error variants exist; a linked tag gets a strong border on hover.

### Panels
The universal container: white, 1px border, 8px radius. A head row (49px minimum, 12px by 16px, title left, link or search right, a search field growing to fill), a 16px body, an optional muted foot, and stacked `.panel-section`s divided by borders. `.panel-danger` turns the border and heading red for a danger zone. Stat panels are panels with a label, a Display value and a muted sub-line; linked ones lift on hover.

### Tables
13px text, 12px medium tertiary headers on the Ground tint, 10px by 16px cells divided by hairlines, a barely-there row hover (#fcfcfd). Names are medium Ink and turn blue on hover; numbers right-align. Group rows (by key prefix) sit on Ground at 12px semibold. An inline edit row opens beneath its row on Signal Blue Wash and focuses its first input.

### Inputs
34px, 6px radius, strong border, 13px text, Ink Tertiary placeholder (4.8:1, readable when it says something; never the only place a fact lives). Hover darkens the border; focus is a blue border plus a soft blue halo; invalid (after interaction) is a red border; disabled sits on Surface Sunken. Labels are 13px medium above the field, help text is 12px tertiary below, required marks are red and optional marks are tertiary. Selects carry an inline SVG chevron. Checkbox lists are bordered, scrolling lists of 8px by 12px rows.

A field's error sits under it (`.field-error`: 12px error-text with a leading 14px error icon), the input gets `aria-invalid="true"` and a red border (a red halo on focus), and both help and error are tied to the input with `aria-describedby`. A page-level flash carrying `field` is shown there instead of in the banner, and that field takes the focus.

### Password fields
Every password field is `partials/password-input.ejs` with `password-fields.js` (loaded by the footer): a quiet 12px **Show / Hide** button inside the input's right edge, put back to hidden before the form is sent. Empty, too-short and unmatched values are caught in the browser and shown under the field (a mismatch on leaving the confirmation, not while typing it); an error clears as soon as the field changes, and a valid form is sent once. Someone else's credential (an SMTP password, a Cloudflare token) is marked `secret`: `autocomplete="off"` plus the 1Password, LastPass and Bitwarden ignore attributes, so password managers neither fill nor generate it. A link beside the label ("Forgot password?") is placed after the input in the markup, so Tab reaches the field first; fields that share a label on one page (Account's three "Current password") get words only screen readers hear ("to change your email").

### Navigation
Sidebar links: 14px medium Ink Secondary with a 16px icon, 7px by 10px, 6px radius. Hover fills Surface Sunken; the current page (`aria-current="page"`) is Signal Blue Wash with Signal Blue Deep text. Breadcrumbs above a page title use tertiary text and `/` separators. Links sit in labelled groups: Dashboard alone, then **Notify** (Projects, Integrations, Routing, Messages), **Deploy** (Services, Deployments, Servers, Terminal, SSH keys, Nginx, DNS) and **System** (Queue, Users, Settings). Links a User can't open are left out, and a group with none left disappears. Group labels (`.nav-group`) are 11px uppercase tertiary and are hidden in the mobile top bar. The sidebar footer shows the User's name (or email) as a link to Account; on mobile only the avatar shows.

### Routing switch (signature)
A 26px pill toggle with an 18px knob and a word, used for every (Project, Notification Type, Integration) Route in the matrix. Off is white with a grey knob; on is green wash with a green knob; on-but-paused (the cell is muted because its Integration or Type is disabled) is amber with a "paused: ..." note. The matrix keeps its header row and first column sticky.

### Queue lanes (signature)
Five labelled horizontal bars (96px name, fluid 8px track, 40px count). Fills are Ink Secondary by default and switch to amber, red or green by meaning; widths come from the `.w-*` buckets and animate over 400ms.

### Dialogs
Native `<dialog>`, 480px wide, 12px radius, the only shadowed surface. A 16px title, a 13px Ink Secondary body, and a Ground footer with Cancel (ghost) before the confirming button. Opens with a 180ms rise-and-fade; the backdrop click closes it.

### Callouts and flash
A bordered 8px-radius row with a leading icon: neutral, info (blue), live, warn and error variants on their washes. Flash messages are dismissible callouts. A one-time secret (a new API key) shows in a `.secret` row with a copy button.

### Code snippets
Ground-tinted, bordered 12px mono blocks. Several snippets share one slot: CSS shows the first or the `:target` one, and mono tabs mark the current one.

### Filter bar and pager
A table panel can open with a filter bar: a wrapping row of auto-width selects and a fluid search input, 12px by 16px, above a hairline. Selects carry `data-auto-submit` so a choice applies at once (a Filter button covers no-JS). Below a long table, a pager row on a hairline gives a tertiary count on the left and small Newer / Older buttons on the right.

### Segmented control
Two or three sibling views of one page (Compose's Email and SMS) are links in a Surface Sunken track with a 2px inset. The current link (`aria-current="page"`) is a white chip with a hairline shadow; the rest are Ink Secondary. Views switched in place, without a page load (the env editor's Plain / Attributes), are `<button type="button">`s marked with `aria-pressed="true"` instead, at 12px when they sit in a field's label row.

### Log viewer (signature)
Live build and command output (`.log-viewer`): a toolbar row on a hairline with the stream state ("Connecting…", "Live", "Finished") on the left and a **Follow** checkbox and Download on the right, above a Ground-tinted 12px mono `<pre class="log">` capped at 70vh. Output arrives over Server-Sent Events from `log-stream.js` (`data-log-viewer`, `data-src`); scrolling up stops following, and ticking Follow jumps back to the end. `data-reload-on-end` reloads the page when the stream ends so the final status shows. Deployment steps (`[data-step-key]`), targets (`[data-target-id]`) and the header pill (`[data-deploy-status]`) update live from `state` events.

### Terminal well
The browser terminal sits in the product's only dark surface (`.terminal-shell`, #0b0f17 with a #1f2937 edge, 8px radius), filling the viewport height under the page header, because a shell is read light-on-dark by convention. Geist Mono 13px, a muted ANSI palette. The connection state is the header pill (Connecting, Connected, Disconnected, Failed); **Reconnect** appears only when disconnected. Dev Pulse's own notices are written into the terminal in grey, prefixed `[dev pulse]`.

### Queue list
The deployment queue is a numbered list (`.queue-list`): position, the Service and commit, a status and a Cancel or Remove action. The running row sits on the amber wash (`li.is-running`).

### Access grid
Invite and edit User forms set access with a table (`.access-grid`): one row per Area (name, then its pages in tertiary text) and one centred radio column each for None, View and Manage, in Signal Blue. A Role `<select>` above it fills in the grid, and changing a cell switches the Role to Custom (`access-grid.js`). Levels above your own are disabled, not hidden.

### Authenticator setup
The sign-in card widens to 460px for setup: a numbered list (install an app, scan, type a code). The QR code is a server-drawn SVG in a 184px white tile with a 1px border; the typed-in key sits behind a `<details>` "Can't scan it?". Code fields are mono, large and letter-spaced, `autocomplete="one-time-code"`. Recovery codes show once as a two-column mono grid on Surface Sunken with Copy and "I saved them, continue".

### Secrets shown on request
A secret that can be shown again (env file values) sits behind a ghost button with a lock icon. It opens a wide dialog that asks for the password; the values then replace the field, as a Key / Value table or a scrollable `.code` block (a Plain / Attributes switch, remembered with the editor's), with Copy, and closing the dialog clears them.

### Env editor
An env file is edited in two synced views over one textarea (`env-editor.js`): **Plain**, the file as text, and **Attributes**, a bordered table of mono Key input, Value textarea (one row, growing to eight lines) and a ghost remove button, with **Add variable** and a tertiary count in its foot. Pasting `KEY=value` lines into a key field makes a row of each. Lines nobody changed are written back as they were, comments included; an edited value is quoted only when it needs it. A saved file's editor starts locked behind a neutral callout with a lock icon and a password field: unlocking loads the values (logged), and closing the edit row forgets them. Without JS only the textarea shows, where blank keeps the saved values.

### View-only pages
When a User can view an Area but not manage it, the page starts with a quiet line, a lock icon and "View only: you can see … but not change it", and `.main.is-readonly` hides its POST forms, dialog openers and "new" links. The server refuses changes anyway, with a 403 page that says what is missing.

### Code editor
Compose files and nginx sites are edited in a `.textarea.code-editor`: mono 12px, 1.6 line height, no wrapping, at least 360px tall. Saving always validates on the server (YAML for compose, `nginx -t` for nginx), and a failure keeps the draft in the editor.

### Choice cards
A small set of exclusive options with a description each (nginx templates) is a two-column grid of bordered radio cards (`.choices` / `.choice`). The checked card gets a Signal Blue edge and wash; one column under 860px.

### Message bodies
Plain-text email and SMS bodies keep their line breaks in body type. Email HTML is untrusted: it is only ever shown as escaped source in a scrolling Ground-tinted code block, labelled as such, and never rendered.

## Do's and Don'ts

### Do:
- **Do** show every status as a dot plus a word (`.status.is-live`, `is-off`, `is-warn`, `is-error`).
- **Do** keep Signal Blue (#2563eb) for primary actions, focus, links and the current nav item only.
- **Do** colour a Route that is on but paused amber, with its "paused" note.
- **Do** show a Deployment status with its word (Queued, Building, Moving image, Deploying, Succeeded, Failed, Cancelled): plain for queued, amber while running, green, red, and hollow for cancelled. Certificate expiry follows the same rule: Valid (green), Expires in N days under 21 days (amber), Expired (red).
- **Do** confirm every destructive action (delete, rotate key, revoke key, stop a Service, delete an nginx site or certificate) in a native `<dialog>` whose footer puts Cancel first, so it takes focus on open.
- **Do** wire behaviour through data-attributes (`data-dialog-open`, `data-dialog-close`, `data-toggle-row`, `data-dismiss`, `data-snippet-tabs`, `data-auto-submit`, `data-count`) handled in `/public/js`; the CSP forbids inline scripts, `on*` attributes and `javascript:` URLs.
- **Do** express dynamic sizes as classes (the `.w-*` buckets), because inline `style=` is blocked.
- **Do** self-host fonts from `src/public/fonts`.
- **Do** set identifiers in Geist Mono and counts in tabular figures.
- **Do** show the product as "Dev Pulse" in the UI while internal identifiers stay `devrelay` (`devrelay-notifications`, `dr_live_`, `DEVRELAY_API_KEY`, `devrelay:config:v1:*`).
- **Do** let wide tables scroll inside `.table-wrap` and hide secondary columns with `.hide-sm` under 520px.

### Don't:
- **Don't** use colour alone to carry status.
- **Don't** use blue for a status, a neutral data series or decoration.
- **Don't** put a resting shadow on panels, tables or the sidebar; only the dialog has one.
- **Don't** add a top navbar on top of the sidebar, coloured left-border stat boxes, or saturated badge clusters.
- **Don't** load fonts or icons from a CDN, or use an icon font or emoji as an icon.
- **Don't** use a JavaScript `confirm()` or an unconfirmed form for a destructive action.
- **Don't** rename internal `devrelay` identifiers to match the UI name.

## Known Gaps

These were raised in the finish review and are not part of the system yet:
- **Dashboard at 1440px:** the lower area leaves empty space. A possible Integrations health panel is pending product approval.
- **Dates:** only absolute dates are shown. Relative time with the absolute date in `title` is a candidate pattern.
- **Notification Types table on mobile:** it scrolls horizontally with no affordance. A stacked-rows pattern is a candidate.
