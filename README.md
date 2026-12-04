# Pocket Review

A mobile-first web app to review GitHub pull requests from your phone: inbox of PRs waiting for you, one-file-at-a-time diff reader with swipe navigation and syntax highlighting, inline and range comments with suggestions, a pending review that survives reloads, approve / request changes, thread resolution and merging. It installs as a PWA ("Add to Home Screen").

The app is a static single-page app that talks to `api.github.com` directly from the browser. The only server-side piece is the OAuth code exchange at `/api/oauth`, because GitHub does not allow that exchange from a browser (no CORS on `github.com/login/oauth/access_token`) and it needs the client secret. The token is then kept in the browser's `localStorage` only.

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

## Development

```sh
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. `npx wrangler dev` runs the built app together with the OAuth endpoint.

## Scopes

The OAuth flow requests `repo` (read and write pull requests, including private repositories) and `read:org` (team review requests).

## Precompiled std index for Rust

Inside the browser, Rust Glancer spends most of its first start (minutes and close to 1 GB of RAM on a phone) indexing the standard library. `.github/workflows/rust-std-index.yml` builds that part once, on an ARM runner with the same `lsp-bundles-v1` binary and std sources as the app, and attaches it to that release as `rust-std-index.tar.gz`. Nothing is needed in the reviewed repositories: the app reuses it for any project and only indexes the project and its dependencies.

Rust Glancer keys its cache by package rank and appends the std packages after the Cargo ones, so the index only matches when the package count is the same. The app therefore pads its `cargo metadata` with empty packages up to 512 packages in all, as `.github/rust-index/pad.py` does. A project with more packages gets no std reuse.

### Contract with the app

| Path in the guest | Content |
|---|---|
| `/opt/rust-glancer` | `rust-glancer.tar.gz`: `bin/rust-glancer` (aarch64 musl), `bin/cargo` and `bin/rustc` stand-ins answering from `/rg/meta` |
| `/sysroot` | `rust-std.tar.gz`: `lib/rustlib/src/rust/library` from rust-src |
| `/rg/work` | the workspace, always at this path, with `/rg/work/Cargo.toml` as workspace manifest |
| `/rg/meta/cargo-metadata.json` | `cargo metadata --format-version 1` with guest paths, `target_directory` = `/rg/work/target`, then padded: `pocket-review-pad-NNNN` packages (from `0000`) appended to `packages` and `resolve.nodes` up to 512 packages, each `/rg/pad/<name>/Cargo.toml` with an empty `src/lib.rs` lib target, edition 2021, no dependency |
| `/rg/meta/rustc-cfg.txt` and `/rg/work/target/rust_glancer/` | `rust-std-index.tar.gz`, extracted into `/rg` before the first start |

Rust Glancer runs as `rust-glancer lsp` with cwd `/rg/work`, `HOME=/tmp` and `/opt/rust-glancer/bin` first in `PATH`. After its first start, the index under `/rg/work/target` also holds the project and dependencies, so persisting that directory gives sub-second restarts.

The workflow fails unless `.github/rust-index/fixture` (16 dependencies) indexes at least twice as fast from the std index as from scratch. Measured on an x86 build of the same Rust Glancer: 4.1 s cold, 1.0 s from the std index, 0.2 s on restart. `.github/rust-index/prepare.py` builds the `/rg` tree from a local checkout with real cargo, for tests.
