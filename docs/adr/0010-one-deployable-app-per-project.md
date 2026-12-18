# One Deployable App per Project

A Project could hold several Services, each a deployable app. In practice every Project had one, and the two pages (a Project with its API key, a Service with its deploys) described the same thing twice. We decided that **a Project is the app**: it has at most one deployable **App**, stored in `projects.app`, and the Services collection is gone. A monorepo with several apps is one Project per app, all pointing at the same repo with a different compose path, compose service or Dockerfile.

## Decisions

- `projects.app` holds what a Service held: repos, build Server, run Servers, compose source and file, Env Files, webhook, domains, ports, health timeout, images to keep, and the current Deployment and image. It is `null` until deployment is set up from the Project page.
- Deployments and Nginx Sites point at `projectId`; `serviceId` is gone.
- The App keeps a fixed naming key, `namespace` and `slug`. The image is `devpulse/<namespace>-<slug>`, the compose project `devpulse-<namespace>-<slug>`, the folder on run Servers `<root>/<namespace>/<slug>`. New Apps use the Project slug and `app`. Migrated Apps keep their old values, so Dev Pulse still finds the containers that already run.
- Pages: the Project page has an Overview tab (Notification Types, API key, messaging) and, for users with Deploy access, the App tabs (App, Deployments, Logs, Env files, Repos, Compose, Webhook, Deploy settings). Deploy actions live under `/projects/:id/app/…` and stay in the Deploy area; Overview stays in Notify. Old `/services/…` links redirect.
- Removing an App (Deploy settings) deletes its settings and Deployment history but keeps the Project. A Project with an App can't be deleted until the App is removed, as before.

## Migration

On startup, any Service not yet moved is moved and marked `migratedTo`; it is safe to run again.

- A Project's first Service (oldest) becomes its App.
- Each further Service becomes a new Project named after it, slug `<project>-<service>`, with a new API key, the same allowed IPs, and no Notification Types or Routes.
- A Service whose Project was deleted gets a Project of its own.
- Its Deployments and Nginx Sites move with it.
- When all are moved, `services` is renamed `services_premerge_<time>` as a backup; nothing is deleted.

## Considered Options

- **Keep Services, show them inside the Project page**: no migration, and a monorepo stays under one Project with one API key. But two records for one thing stayed, and every deploy path carried both ids.
- **Several Apps per Project**: the same model as Services under a new name.

## Consequences

- A monorepo's apps each have their own Project, so their own API key and Notification setup. Split Projects start with none; set up Routes for `deploy.*` again if they were used.
- The migration names split Projects after their Service. Rename them on the Project's Edit page.
