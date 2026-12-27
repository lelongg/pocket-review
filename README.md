# Pocket Review

**[Open the app → pocket-review.lelong-gerald.workers.dev](https://pocket-review.lelong-gerald.workers.dev)**

A mobile-first web app to review GitHub pull requests from your phone: inbox of PRs waiting for you, one-file-at-a-time diff reader with swipe navigation and syntax highlighting, inline and range comments with suggestions, a pending review that survives reloads, approve / request changes, thread resolution and merging. It installs as a PWA ("Add to Home Screen").

The app is a static single-page app that talks to `api.github.com` directly from the browser. The server-side pieces are two small relays:

- `/api/oauth` does the OAuth code exchange, because GitHub does not allow that exchange from a browser (no CORS on `github.com/login/oauth/access_token`) and it needs the client secret. The token is then kept in the browser's `localStorage` only.
- `/api/logs` fetches a GitHub Actions job log with the token the browser sends, because the log download redirects to blob storage that does not send CORS headers. It stores nothing and only forwards `GET /repos/{owner}/{repo}/actions/jobs/{id}/logs`.

Tapping a check run on a pull request opens a check screen: status and duration, annotations that jump to the line in the diff, the check's summary, and for GitHub Actions the job log split by step with ANSI colours, failing steps opened, jump between errors, search, line wrapping, copy of a step's log, and re-run of the failed jobs or of the job.

## Opening pull request links

The app answers on the same paths as GitHub: replacing `github.com` with the app's host in a pull request link (`/owner/repo/pull/123`, or `/owner/repo/pull/123/files` for the Files tab) opens that pull request in the app. A small inline script at the top of `index.html` turns the path into the app's hash route before any asset loads, so it also works when the installed app's service worker serves the page offline. Signing in from such a link comes back to the pull request afterwards.

The installed app is a share target (`share_target` in the web app manifest): on Android, sharing a link to "Pocket Review" from any app opens the pull request it contains. Text without a pull request link opens the "Open a pull request" sheet prefilled with it.

An installed web app can only claim links to its own origin, so it cannot take over `github.com` links by itself. On Android, [URLCheck](https://github.com/TrianguloY/URLCheck) set as the default browser can rewrite them with a user pattern of its Pattern module that replaces `github.com` with the app's host on pull request links. iOS Safari does not support share targets; a Shortcut in the share sheet that replaces `github.com` with the app's host and opens the result does the same job.

## Links that mark files as viewed

A link to the Files tab can carry a list of files to mark as viewed, so a script or an assistant that sorted the pull request can hand over the result:

```
https://pocket-review.lelong-gerald.workers.dev/#/owner/repo/pull/123/files?head=<sha>&mark=README.md&mark=src/lib.rs
```

The app lists the files and only marks them once confirmed. Paths that are not in the pull request are ignored, and `head` (optional, full or short) shows a warning when the pull request has moved to another commit since the list was made. The list stays in the URL fragment, so it is never sent to the app's host. The list is checked against the latest files on GitHub, or against the saved copy when there is no network.

## Inbox

Every inbox tab is a view: a name plus filters, grouping and sort. The four default tabs (to review, mine, involved, recent) are ordinary views whose criteria show up as filters ("Me: review requested", "Open"), and they can be edited, hidden, reordered or deleted like any other; "Restore default tabs" brings them back. Filters: which pull requests to show (waiting for my review, opened by me, assigned to me, mentioning me, ones I am involved in, involving me but not mine, or all of them in the selected repositories, which needs at least one repository), state (open, merged, closed, all), a search field, repositories (picked from the ones in the tab and the ones you pushed to most recently, or typed as `owner/name`), organizations or owners, public or private, author, label, draft or ready, checks failing, running or passing, review state, and sort order. Each view becomes one GitHub search, so counts stay exact. A tab loads 40 pull requests and more as you scroll; a grouped tab loads all of them (up to 500) so groups are complete. Each row shows the pull request number, a Draft badge, and a ring for its checks (passed, failed and running as coloured arcs, from the commit's check-run and status counts). The list can be grouped on several nested levels, in any order, by organization, repository, public or private, status (failing checks, changes requested, waiting, approved, draft, merged, closed), checks, review decision, label or author, with collapsible groups at each level (for labels, you can pick which labels make groups; pull requests with none of them go to "Other"); a level that splits into a single group shows no header. Stacked pull requests (one whose base branch is the head branch of another open one in the same repository) are nested under their parent; the chevron under a parent folds its stack (shown as "+N stacked"), and the fold button next to the search collapses or expands every group and stack at once. Labels of a pull request can be added, removed or created from its overview or its "…" menu. Filter changes are a draft of the open tab: only what differs from the saved tab shows as chips, with "Revert" and "Save to tab". "+" after the tabs creates a new tab from the current filters; tapping the open tab renames or deletes it; the pencil hides and reorders tabs. Tabs are stored in the browser (`localStorage`, `pocket-review.inbox-tabs-v2`), migrated on first load from the earlier per-section filters, saved views and tab layout; the search text is kept per tab.

## Landscape

On a phone held sideways (landscape and at most 540 px tall), the layout gives the height to the code. The pull request header folds onto one line with its tabs and slides away while scrolling down, coming back on the first scroll up. In the file reader the bottom bar becomes a rail on the right edge, under the thumb: Review, hold for the old code, previous and next file, and Viewed & next at the bottom. Sheets (navigation, review, more) open as a full-height panel from the right so the code stays visible beside them, and the comment composers shrink to fit above the keyboard. Safe-area insets on the left and right keep content clear of notches.

## Commenting on lines

Tapping a line number opens the comment box on that line, and tapping another number extends it to a range. A long press on the code selects text as in any page, to copy or share it; while text is selected on a touch screen, a "Comment lines" button comments on the lines the selection covers.

On a phone, the list button of a file opens the file tree over it: closing it, or going back, returns to the file where you left it.

## Offline and instant start

Every GitHub response the app fetches is also written to IndexedDB, one entry per query, so screens open from that copy straight away and refresh in the background. Restoring is lazy (a query reads its own entry the first time it runs), which keeps start-up cheap even with many cached file contents. Entries are tied to a hash of the current token, expire after 14 days and are evicted least-recently-used first once they exceed a budget of 30 % of the storage quota (capped at 200 MB); everything is wiped on sign-out. The app asks the browser for persistent storage so iOS and Android do not evict it under pressure.

The app considers itself offline when the browser says so or when a request to GitHub fails at the network level; it then probes `api.github.com/rate_limit` every 15 s and shows an "Offline" chip in the top bar until a request goes through.

Pull requests waiting for your review, then your own open ones (up to 12 in total), are downloaded in the background once the inbox loads: details, files, comments, threads, reviews, viewed state and, unless Data Saver or a 2G connection is on, the head and base contents of each changed file (up to 80 files, skipping files with more than 4,000 changed lines). A pull request is only fetched again when its `updatedAt` changes, and file contents already stored are never downloaded twice. Opening a pull request downloads it the same way, and **Save for offline** in its menu does so for every file, whatever the connection, and says when it is done.

Comments, replies, line comments, reviews, viewed files and resolved conversations go through an outbox kept in `localStorage`. Each one is written there before the request starts and removed only once GitHub has answered, so nothing is lost if the network drops or the tab is closed mid-send. When offline the item just waits; it is sent in order when the connection returns (one tab at a time, guarded by a Web Lock). If a request may have reached GitHub without an answer (network error or 5xx after sending), the app first lists the pull request's comments or reviews and looks for one by you with the same text before trying again, so nothing is posted twice. Items GitHub rejects (for example a review on lines that are no longer in the diff) stay in the outbox, reachable from the chip in the top bar, with Retry, Back to drafts, Copy and Discard. The outbox is flushed while the app is open: after a reconnection with the app closed, it goes out at the next launch.

Ticks made offline are grouped per pull request, and only the last change to a file or conversation is sent. Before sending them the app compares each file with the version you saw: a file that changed since stays unviewed and is listed in the outbox.

## Reviewing only what changed

The Files tab has a scope picker above the file list. "Since your last review" finds the commit your latest submitted review was made on and shows only the files and hunks that changed between it and the head. When the branch still contains that commit, the diff comes from GitHub's compare API, limited to the files the pull request touches so that merges from the base branch stay out of the way. When the branch was force-pushed or rebased, the reviewed commit is no longer an ancestor of the head, so the app compares each file of the pull request between the two trees itself and builds the hunks in the browser. The same picker selects a single commit or a range of commits. Comments can still be written on new lines while the range ends at the head; ranges that end on an older commit are read-only, because GitHub anchors review comments to the pull request diff.

The file tree counts the files still to review, overall and per folder. Viewed & next, and Next unviewed on a file already ticked, skip ticked files and wrap around to the first one left. Ticking the box at the top of the reader on a phone opens the file tree over the file, so the next file can be picked from it; on a wide screen it shows the sidebar if it was hidden.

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

## Folding

The diff reader folds code along its syntax. TypeScript, JavaScript, Rust, Nix and Nushell files are parsed with the tree-sitter grammars already shipped for code navigation; any bracketed node (blocks, bodies, objects, lists, argument lists, closures, attrsets), Nix `let … in`, JSX elements, switch cases and runs of comment lines become foldable. Other languages fall back to the highlighted output: brackets outside strings and comments, comment runs, indentation for Python, YAML, Haskell, Elm and F#, and headings and fences for Markdown. A folded block shows how many lines it hides and flags any added or removed lines and review comments inside it, so a change is never hidden silently. Jumping to a line or selecting lines inside a fold unfolds it.

## Development

```sh
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist/`. `npx wrangler dev` runs the built app together with the OAuth endpoint.

## Precise TypeScript navigation

Tapping a symbol in a TypeScript or JavaScript file runs the real TypeScript language service (the JavaScript build of TypeScript 6, aliased as `typescript-js`, since TypeScript 7 is native code) in a dedicated web worker, `src/nav/ts/`. Definitions, references and hover are resolved with full type information; whenever the service fails or runs past its time budget the tree-sitter engine answers instead.

- The worker chunk (about 1 MB gzipped) is only downloaded for pull requests that touch TypeScript or JavaScript, two seconds after opening them (never with Save-Data), and the service worker caches it.
- The program is built lazily from the tapped file: only the files it imports are read, through the same GitHub blob cache as the tree-sitter engine, plus the `.d.ts` files of its tsconfig project. References add the files that contain the name, scanned closest first and capped at 400.
- The nearest `tsconfig.json` or `jsconfig.json` is honoured, including `extends` (local or from npm), project `references` (the project that includes the file is picked), `paths`, `customConditions` and `types`.
- Dependency types come from jsDelivr, file by file, at the version in `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml` or `bun.lock` (falling back to the declared range). With a lockfile, packages it does not list are treated as not installed. Workspace packages resolve to their sources in the repository. Standard library files come from the matching `typescript` release. Everything fetched is kept in the Cache API, and the worker stops fetching at 96 MB of source text.

## Precise Rust navigation

Rust files get compiler-grade definitions, references and hover from [Rust Glancer](https://github.com/rust-glancer/rust-glancer), a low-memory Rust language server, compiled to WebAssembly. Its analysis engine (`rg_project` and `rg_analysis`, the code its language server runs) is built for `wasm32-wasip1` and runs in a dedicated worker over an in-memory WASI filesystem ([browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim)). Nothing has to be added to the reviewed repositories.

- Works in any browser with WebAssembly and `DecompressionStream`, iOS included (no JSPI needed). Whenever the engine is not ready yet or fails, the tree-sitter engine answers.
- It starts on the first tap in a Rust file of the head revision. That first tap is answered by tree-sitter; later taps are precise once the server is ready. Taps on the base side stay on tree-sitter.
- `cargo metadata` is rebuilt in the browser from the workspace's `Cargo.toml` files and `Cargo.lock`: workspace members and inherited fields, path dependencies, target-specific dependencies (evaluated for aarch64 Linux) and feature unification. Registry dependencies are downloaded from static.crates.io at their locked version (`.rs`, `.md` and `Cargo.toml` only) and kept in the Cache API. Git dependencies and repositories without `Cargo.lock` are indexed without those dependencies.
- The standard library is pre-indexed: the app ships a Rust Glancer query cache built on an empty crate (`rust-std-index`), padded to 512 Cargo packages so that std lands at the same package ranks for any project. Only the workspace and its dependencies are indexed in the browser. After the first indexing the project's query cache is saved in the Cache API per repository, so the next pull request of the same repository starts warm.
- Definitions into std or dependencies open as read-only peeks (`@std/…`, `@crates/…`).

The Rust provider is `src/nav/rust/`; `src/nav/rust/wasm/` runs the engine and presents it as the JSON-RPC connection a language server gives (definition, references, hover). `src/nav/lsp/` is the generic host for the other language servers (nil, `nu --lsp`): one [unkernel](https://github.com/pithings/unkernel) kernel in a worker (`host.worker.ts`), language servers as guest processes on pipes, read-only bundles mounted over 9p from gzip tarballs. `startLspServer()` in `src/nav/lsp/index.ts` returns a JSON-RPC connection.

Bundles (`lsp-bundles.json`) are release assets of this repository, built by `.github/workflows/lsp-bundles.yml` (Rust Glancer for WebAssembly from `tools/rust-glancer-wasm/`, std sources from the pinned toolchain, nil and nu closures). `npm run build` downloads them with `scripts/fetch-lsp-bundles.mjs`, splits them into parts under the Worker's 25 MiB asset limit and writes `public/lsp/bundles.json`; a bundle that cannot be downloaded is skipped and precise navigation falls back for it. Bundles are read at build time, so an asset added to the release after a deployment is only served from the next deployment (Cloudflare builds on each push to `main`). `LSP_BUNDLES_DIR` points the script at local files instead.

## Scopes

The OAuth flow requests `repo` (read and write pull requests, including private repositories) and `read:org` (team review requests).

## Structural diff

The file reader asks [difftastic](https://github.com/Wilfred/difftastic) which tokens really changed, by running it in the browser as WebAssembly (`src/screens/files/semdiff/difft.wasm.gz`, 8 MB, downloaded once on the first changed file and kept by the service worker). Measured on Pixel 7 emulation with a 4x CPU throttle: about 0.8 s for a small file and 2 s for a 600-line TSX file, against 6 to 14 s for the same binary under unkernel. Until it answers, for files without a grammar, for files over 400 kB and under Data Saver, a token diff in TypeScript is shown instead; it also finds moved blocks, which difftastic does not. GitHub's hunks and line numbers are kept so comments stay anchored.

`scripts/difftastic-wasm/build.sh` rebuilds the binary: difftastic 0.72.0 with `wasi.patch` (no jemalloc, no temp dir lookup on WASI), wasi-sdk 25, target `wasm32-wasip1`, a 16 MiB stack, stripped and gzipped.

## Rust Glancer in WebAssembly

`tools/rust-glancer-wasm/build.sh` builds the `rust-glancer-wasm` bundle from the Rust Glancer revision pinned in `.github/workflows/lsp-bundles.yml` (`RUST_GLANCER_REV`), with wasi-sdk 25 for the zstd C code. Upstream is used as is, plus:

- `wasi.patch`: WASI has no `realpath`, so `rg_std::path::canonicalize` normalizes paths lexically there; native OS strings use `std::os::wasi`; macro expansion runs on the calling thread when the target has no threads.
- `ajika_storage.patch` (the query cache crate): `pread` through seek and read, and no file lock where WASI has none.
- `crate/`: `rust-glancer-wasm`, a `cdylib` exporting `rg_alloc` and `rg_call`. `rg_call` takes one JSON request (`load` with `cargo metadata`, the `rustc --print cfg` output and the std library path; `definition`, `hover`, `references` at a path and UTF-16 position) and answers in JSON, by calling the same `rg_project` and `rg_analysis` functions as Rust Glancer's language server.

The bundle is rebuilt when `tools/rust-glancer-wasm/` or the revision changes (the hash of both is kept next to it as `rust-glancer-wasm.source`).

Measured on desktop Node with `scripts/rust-glancer-wasm/index.ts`, for `.github/rust-index/fixture` (16 dependencies): 18.9 s and 750 MiB of wasm memory from scratch, 3.9 s and 230 MiB from the std index, 0.7 s and 73 MiB on restart. The same Rust Glancer under unkernel took 73 to 87 s from scratch on desktop. A large workspace (Rust Glancer itself: 34 members, 329 dependencies, 7,000 files) takes 62 s and 1.8 GiB from the std index.

## Precompiled std index for Rust

Rust Glancer spends most of a first start indexing the standard library. `.github/workflows/rust-std-index.yml` builds that part once with the released `rust-glancer-wasm` and `rust-std` bundles, through `scripts/rust-glancer-wasm/index.ts` on Node, and attaches it to the release as `rust-std-index-wasm.tar.gz`. Nothing is needed in the reviewed repositories: the app reuses it for any project and only indexes the project and its dependencies.

Rust Glancer keys its cache by package rank and appends the std packages after the Cargo ones, so the index only matches when the package count is the same. The app therefore pads its `cargo metadata` with empty packages up to 512 packages in all, as `.github/rust-index/pad.py` does. A project with more packages gets no std reuse.

### Contract with the app

| Path in the engine's filesystem | Content |
|---|---|
| `/sysroot` | `rust-std.tar.gz`: `lib/rustlib/src/rust/library` from rust-src |
| `/rg/work` | the workspace, always at this path, with `/rg/work/Cargo.toml` as workspace manifest |
| `/rg/meta/cargo-metadata.json` | `cargo metadata --format-version 1` with these paths, `target_directory` = `/rg/work/target`, then padded: `pocket-review-pad-NNNN` packages (from `0000`) appended to `packages` and `resolve.nodes` up to 512 packages, each `/rg/pad/<name>/Cargo.toml` with an empty `src/lib.rs` lib target, edition 2021, no dependency |
| `/rg/meta/rustc-cfg.txt` and `/rg/work/target/rust_glancer/` | `rust-std-index-wasm.tar.gz`, extracted into `/rg` before the first start |

After the first indexing, `/rg/work/target` also holds the project and dependencies; the app saves it in the Cache API so the next start of the same repository is a restart.

The workflow fails unless `.github/rust-index/fixture` indexes at least twice as fast from the std index as from scratch. `.github/rust-index/prepare.py` builds the `/rg` tree from a local checkout with real cargo, for tests.

## Desktop

From 1024 px wide the app uses the room instead of stretching the phone layout. The pull request header holds the title, tabs and actions on one line. The Files tab shows the file tree as a sidebar next to the reader and opens the first unviewed file straight away; the reader's previous, next, Viewed & next and Review buttons sit in its header, and `b` or the list button hides the tree. The Overview puts the description beside the checks, reviewers and commits column, the inbox and the activity are a centered column, and sheets (definition and references, review, merge) open as a panel on the right so the code stays in view. With a mouse, the identifier under the pointer is underlined when a click on it goes to its definition.

Keyboard shortcuts (press `?` for the list): in the inbox `j`/`k` move, `o` or Enter opens, `1`–`9` switch tabs, `/` searches; on a pull request `1`/`2`/`3` switch tabs and `u` goes back; in Files `j`/`k` change file, `n`/`p` jump between changes, `v` marks viewed and moves on, `x` toggles viewed, hold `o` shows the old code, `w` wraps, `r` finishes the review and `/` or `f` filters files.
