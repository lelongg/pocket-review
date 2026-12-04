# Pocket Review

A mobile-first web app to review GitHub pull requests from your phone: inbox of PRs waiting for you, one-file-at-a-time diff reader with swipe navigation and syntax highlighting, inline and range comments with suggestions, a pending review that survives reloads, approve / request changes, thread resolution and merging. It installs as a PWA ("Add to Home Screen").

The app is a static single-page app that talks to `api.github.com` directly from the browser. The server-side pieces are two small relays:

- `/api/oauth` does the OAuth code exchange, because GitHub does not allow that exchange from a browser (no CORS on `github.com/login/oauth/access_token`) and it needs the client secret. The token is then kept in the browser's `localStorage` only.
- `/api/logs` fetches a GitHub Actions job log with the token the browser sends, because the log download redirects to blob storage that does not send CORS headers. It stores nothing and only forwards `GET /repos/{owner}/{repo}/actions/jobs/{id}/logs`.

Tapping a check run on a pull request opens a check screen: status and duration, annotations that jump to the line in the diff, the check's summary, and for GitHub Actions the job log split by step with ANSI colours, failing steps opened, jump between errors, search, line wrapping, copy of a step's log, and re-run of the failed jobs or of the job.

## Deploying on Cloudflare

The repository deploys either as a Worker with static assets (`wrangler.jsonc`, `worker/index.ts`) or as a Pages project (`functions/api/oauth.ts`). Both serve `dist` and the same `/api/oauth` endpoint.

### Worker (recommended)

1. Workers & Pages → Create → Import a repository → this repository. Project name `pocket-review`, deploy command `npx wrangler deploy` (the build runs from `wrangler.jsonc`).
2. Settings → Domains & Routes: enable the `workers.dev` route. The app is then at `https://pocket-review.<account>.workers.dev`.
3. Create a GitHub OAuth App at https://github.com/settings/applications/new with that URL as Homepage URL and the same URL with a trailing `/` as Authorization callback URL, then generate a client secret.
4. Settings → Variables and Secrets: add `GITHUB_CLIENT_ID` (text) and `GITHUB_CLIENT_SECRET` (secret). `keep_vars` stops deployments from wiping them.

### Pages

Connect the repository as a Pages project with build command `npm run build`, output directory `dist`, `NODE_VERSION=22`, and the same two variables.

If the OAuth endpoint is missing or not configured, the sign-in screen falls back to a personal access token (classic with `repo` and `read:org`, or fine-grained with Pull requests read/write and Contents, Commit statuses, Checks read).

`VITE_OAUTH_ENDPOINT` can point the app at a token exchange endpoint hosted elsewhere (default `./api/oauth`), and `VITE_LOGS_ENDPOINT` does the same for the log relay (default `./api/logs`).

## Development

```sh
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. `npx wrangler dev` runs the built app together with the OAuth endpoint.

## Scopes

The OAuth flow requests `repo` (read and write pull requests, including private repositories) and `read:org` (team review requests).
