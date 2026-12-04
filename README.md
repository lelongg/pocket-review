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

## Precompiled Rust index

Rust Glancer needs minutes and close to 1 GB of RAM to index a project and the standard library on a phone, but restarts in seconds from a saved index. A reusable workflow builds that index on GitHub's ARM runners at every push and stores it on a `pocket-review-index` branch of the repository, where the app picks up the index of a pull request's head commit.

### Enabling it in a Rust repository

Add `.github/workflows/pocket-review.yml`:

```yaml
name: Pocket Review
on: push
permissions:
  contents: write
jobs:
  rust-index:
    uses: lelongg/pocket-review/.github/workflows/rust-index.yml@main
```

Optional inputs: `path` (Cargo workspace root, default `.`), `keep` (indexes kept besides the default branch's latest, default 20), `runs-on` (default `ubuntu-24.04-arm`; it must be an aarch64 Linux runner). Pull requests from forks are not indexed: their commits are pushed to the fork. On a private repository, ARM runner minutes count toward the account's Actions usage.

### Index contract

The index is only valid for the exact Rust Glancer binary and std sources it was built with, at the exact paths below, so CI and the browser guest use the same `lsp-bundles-v1` release assets and the same layout.

| Path in the guest | Content |
|---|---|
| `/opt/rust-glancer` | `rust-glancer.tar.gz`: `bin/rust-glancer` (aarch64 musl), `bin/cargo` and `bin/rustc` stand-ins answering from `/rg/meta` |
| `/sysroot` | `rust-std.tar.gz`: `lib/rustlib/src/rust/library` from rust-src |
| `/rg/work` | the workspace at the indexed commit (`.rs`, `.toml`, `.lock` and `.md` files) |
| `/rg/deps/<name>-<version>` | sources of every non-workspace package, same file filter |
| `/rg/meta/cargo-metadata.json` | `cargo metadata --format-version 1` rewritten to the paths above, `target_directory` = `/rg/work/target` |
| `/rg/meta/rustc-cfg.txt` | `rustc --print cfg --target aarch64-unknown-linux-gnu -C debug-assertions` |
| `/rg/meta/index.json` | `{format: 1, rustGlancerRev, rustSrc, commit, ref, date}` |
| `/rg/work/target/rust_glancer/` | the Rust Glancer index |

Rust Glancer runs as `rust-glancer lsp` with cwd `/rg/work`, `HOME=/tmp` and `/opt/rust-glancer/bin` first in `PATH`.

On the `pocket-review-index` branch, rewritten as a single commit at each run:

- `rust/<sha>.tar.gz`: gzip tar of `work`, `deps` and `meta`, to extract into `/rg`;
- `rust/<sha>.json`: `/rg/meta/index.json` plus `size` in bytes;
- `rust/latest.json`: `{sha, ref, date}` of the latest index of the default branch, always kept. When a pull request's head commit has no index yet, this one still saves the std and dependency work: only changed workspace files are reindexed.

The app reads them with `GET /repos/{owner}/{repo}/contents/rust/<file>?ref=pocket-review-index` and `Accept: application/vnd.github.raw`, which works with CORS and for private repositories, up to 100 MB. The workflow fails rather than publish a bigger archive.

`.github/workflows/rust-index-test.yml` builds the index of `.github/rust-index/fixture` and checks that Rust Glancer restarts from the unpacked archive in under a second.
