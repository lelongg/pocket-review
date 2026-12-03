# Pocket Review

A mobile-first web app to review GitHub pull requests from your phone: inbox of PRs waiting for you, one-file-at-a-time diff reader with swipe navigation and syntax highlighting, inline and range comments with suggestions, a pending review that survives reloads, approve / request changes, thread resolution and merging. It installs as a PWA ("Add to Home Screen").

The app is a static single-page app that talks to `api.github.com` directly from the browser. The only server-side piece is `api/oauth.ts`, a Vercel function that exchanges the OAuth code for a token, because GitHub does not allow that exchange from a browser (no CORS on `github.com/login/oauth/access_token`) and it needs the client secret. The token is then kept in the browser's `localStorage` only.

## Deploying on Vercel

1. Create a GitHub OAuth App at https://github.com/settings/applications/new
   - Homepage URL: your Vercel URL, e.g. `https://pocket-review.vercel.app`
   - Authorization callback URL: the same URL, e.g. `https://pocket-review.vercel.app/`
   - Then generate a client secret.
2. Import this repository in Vercel (https://vercel.com/new). The Vite preset is detected automatically.
3. In the Vercel project, add the environment variables `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, then redeploy.

If the OAuth endpoint is missing or not configured, the sign-in screen falls back to a personal access token (classic with `repo` and `read:org`, or fine-grained with Pull requests read/write and Contents, Commit statuses, Checks read).

`VITE_OAUTH_ENDPOINT` can point the app at a token exchange endpoint hosted elsewhere (default `./api/oauth`).

## Development

```sh
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. `vercel dev` runs the app together with the OAuth function.

## Scopes

The OAuth flow requests `repo` (read and write pull requests, including private repositories) and `read:org` (team review requests).
