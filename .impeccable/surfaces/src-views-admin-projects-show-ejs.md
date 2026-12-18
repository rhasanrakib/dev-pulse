---
version: 1
slug: "src-views-admin-projects-show-ejs"
primary_target: "src/views/admin/projects/show.ejs"
related_targets: ["src/views/admin/projects/tabs"]
---

# Surface brief: Project detail page (src/views/admin/projects/show.ejs)

- **Scope:** the Project detail page: header, tab set, Overview, Notifications, the Deploy group (App, Deployments, Logs, Env files, Repos, Compose, Webhook, Deploy settings) and Settings. Inherits the Dev Pulse admin world (src/views brief, DESIGN.md).
- **Mode:** Operate.
- **Audience:** internal engineers/ops; they open a Project for deploy work and notification work about equally.
- **Job:** read in two seconds whether the Project is healthy, then reach the half they came for in one click.
- **Constraints:** every route, form action, CSRF input, dialog and element id is kept; existing `?tab=` values keep working; CSP (no inline style or script); `devrelay` identifiers stay.
- **Open decisions:** none. Old `#notification-types` / `#curl-*` anchors on the default URL are not redirected (fragments never reach the server).

## Direction contract

**THESIS:** One Project, two products, named. The tab bar says Overview · Notifications · Deploy · Settings, and Overview is a status summary, not a scroll of every panel. It refuses the one long stack that interleaves notification config with deployment and admin.

**OWN-WORLD:** Unchanged Dev Pulse admin: grey ground, white bordered panels, Geist, one Signal Blue. Top-level tabs are a hairline underline bar (current: Ink text, 2px Signal Blue rule); Deploy's sub-tabs are the existing segmented control. Status is always a dot plus a word.

**STORY:** They land on Overview and read four facts (Project, API key, App, Routing), each linking to its fix. They jump to Notifications to wire types and copy the key, or to Deploy to ship; an env file saved after the running deployment shows amber until they deploy.

**FIRST VIEWPORT:** Breadcrumb, name with status pills, meta line; Deploy (primary) and Edit details at right. Underline tab bar. A four-cell status strip in one bordered panel, then two side-by-side summary panels (Notifications, Deploy).

**FORM:** seed: none (pinned) "Top-level tabs: Overview · Notifications · Deploy · Settings. Overview (new; it becomes a summary): a status strip of four facts … Below it, two side-by-side panels" (the confirmed shape brief; the world is inherited).

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
