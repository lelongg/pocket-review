# Pocket Review

A mobile-first web app to review GitHub pull requests from your phone: inbox of PRs waiting for you, one-file-at-a-time diff reader with swipe navigation and syntax highlighting, inline and range comments with suggestions, a pending review that survives reloads, approve / request changes, thread resolution and merging. It installs as a PWA ("Add to Home Screen").

The app is a static single-page app that talks to `api.github.com` directly from the browser. The only server-side piece is the OAuth code exchange at `/api/oauth`, because GitHub does not allow that exchange from a browser (no CORS on `github.com/login/oauth/access_token`) and it needs the client secret. The token is then kept in the browser's `localStorage` only.

## Offline and instant start

Every GitHub response the app fetches is also written to IndexedDB, one entry per query, so screens open from that copy straight away and refresh in the background. Restoring is lazy (a query reads its own entry the first time it runs), which keeps start-up cheap even with many cached file contents. Entries are tied to a hash of the current token, expire after 14 days and are evicted least-recently-used first once they exceed a budget of 30 % of the storage quota (capped at 200 MB); everything is wiped on sign-out. The app asks the browser for persistent storage so iOS and Android do not evict it under pressure.

The app considers itself offline when the browser says so or when a request to GitHub fails at the network level; it then probes `api.github.com/rate_limit` every 15 s and shows an "Offline" chip in the top bar until a request goes through.

## Reviewing only what changed

The Files tab has a scope picker above the file list. "Since your last review" finds the commit your latest submitted review was made on and shows only the files and hunks that changed between it and the head. When the branch still contains that commit, the diff comes from GitHub's compare API, limited to the files the pull request touches so that merges from the base branch stay out of the way. When the branch was force-pushed or rebased, the reviewed commit is no longer an ancestor of the head, so the app compares each file of the pull request between the two trees itself and builds the hunks in the browser. The same picker selects a single commit or a range of commits. Comments can still be written on new lines while the range ends at the head; ranges that end on an older commit are read-only, because GitHub anchors review comments to the pull request diff.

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

`VITE_OAUTH_ENDPOINT` can point the app at a token exchange endpoint hosted elsewhere (default `./api/oauth`).

## Folding

The diff reader folds code along its syntax. TypeScript, JavaScript, Rust, Nix and Nushell files are parsed with the tree-sitter grammars already shipped for code navigation; any bracketed node (blocks, bodies, objects, lists, argument lists, closures, attrsets), Nix `let … in`, JSX elements, switch cases and runs of comment lines become foldable. Other languages fall back to the highlighted output: brackets outside strings and comments, comment runs, indentation for Python, YAML, Haskell, Elm and F#, and headings and fences for Markdown. A folded block shows how many lines it hides and flags any added or removed lines and review comments inside it, so a change is never hidden silently. Jumping to a line or selecting lines inside a fold unfolds it.

## Development

```sh
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. `npx wrangler dev` runs the built app together with the OAuth endpoint.

## Scopes

The OAuth flow requests `repo` (read and write pull requests, including private repositories) and `read:org` (team review requests).
