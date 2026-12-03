# Pocket Review

A mobile-first web app to review GitHub pull requests from your phone: inbox of PRs waiting for you, one-file-at-a-time diff reader with swipe navigation and syntax highlighting, inline and range comments with suggestions, a pending review that survives reloads, approve / request changes, thread resolution and merging. It installs as a PWA ("Add to Home Screen").

The app is a static single-page app that talks to `api.github.com` directly from the browser. The only server-side piece is `functions/api/oauth.ts`, a Cloudflare Pages Function that exchanges the OAuth code for a token, because GitHub does not allow that exchange from a browser (no CORS on `github.com/login/oauth/access_token`) and it needs the client secret. The token is then kept in the browser's `localStorage` only.

## Deploying on Cloudflare Pages

1. In the Cloudflare dashboard, Workers & Pages → Create → Pages → Connect to Git, pick this repository.
   - Framework preset: None (or Vite), build command `npm run build`, build output directory `dist`.
   - Environment variable `NODE_VERSION` = `22`.
2. Create a GitHub OAuth App at https://github.com/settings/applications/new with the Pages URL (e.g. `https://pocket-review.pages.dev`) as Homepage URL and `https://pocket-review.pages.dev/` as Authorization callback URL, then generate a client secret.
3. In the Pages project, Settings → Variables and Secrets (Production): add `GITHUB_CLIENT_ID` (text) and `GITHUB_CLIENT_SECRET` (secret), then retry the latest deployment.

If the OAuth endpoint is missing or not configured, the sign-in screen falls back to a personal access token (classic with `repo` and `read:org`, or fine-grained with Pull requests read/write and Contents, Commit statuses, Checks read).

`VITE_OAUTH_ENDPOINT` can point the app at a token exchange endpoint hosted elsewhere (default `./api/oauth`).

## Development

```sh
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. `npx wrangler pages dev dist` runs the built app together with the OAuth function.

## Scopes

The OAuth flow requests `repo` (read and write pull requests, including private repositories) and `read:org` (team review requests).
