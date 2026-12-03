export type SyntaxLang = { engine: 'arborium'; id: string } | { engine: 'hljs'; id: 'bash' }

const BY_EXT: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json',
  css: 'css', scss: 'scss', sass: 'scss', less: 'scss',
  html: 'html', htm: 'html', xml: 'xml', svg: 'xml', plist: 'xml', csproj: 'xml', xaml: 'xml',
  vue: 'vue', svelte: 'svelte',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown', adoc: 'asciidoc', typ: 'typst',
  py: 'python', pyi: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  swift: 'swift', scala: 'scala', sc: 'scala', groovy: 'groovy', gradle: 'groovy', dart: 'dart',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', m: 'objc', mm: 'objc',
  cs: 'c-sharp', fs: 'fsharp', fsx: 'fsharp', vb: 'vb',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby', php: 'php', pl: 'perl', pm: 'perl', lua: 'lua', r: 'r', jl: 'julia',
  sh: 'bash', bash: 'bash', zsh: 'zsh', fish: 'fish', ps1: 'powershell', psm1: 'powershell', bat: 'batch', cmd: 'batch',
  yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', editorconfig: 'ini',
  kdl: 'kdl', ron: 'ron', hcl: 'hcl', tf: 'hcl', tfvars: 'hcl', nix: 'nix', just: 'just', ninja: 'ninja',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', proto: 'proto', thrift: 'thrift', capnp: 'capnp',
  diff: 'diff', patch: 'diff', mk: 'make', cmake: 'cmake',
  hs: 'haskell', ml: 'ocaml', mli: 'ocaml', ex: 'elixir', exs: 'elixir', erl: 'erlang', hrl: 'erlang', gleam: 'gleam',
  elm: 'elm', clj: 'clojure', cljs: 'clojure', edn: 'clojure', el: 'elisp', lisp: 'commonlisp', scm: 'scheme',
  zig: 'zig', odin: 'odin', d: 'd', v: 'verilog', sv: 'verilog', vhd: 'vhdl', vhdl: 'vhdl', sol: 'solidity',
  glsl: 'glsl', vert: 'glsl', frag: 'glsl', hlsl: 'hlsl', wgsl: 'glsl', asm: 'asm', s: 'asm', dts: 'devicetree',
  vim: 'vim', lean: 'lean', agda: 'agda', idr: 'idris', res: 'rescript', rego: 'rego', star: 'starlark', bzl: 'starlark',
  j2: 'jinja2', jinja: 'jinja2', jq: 'jq', wit: 'wit', tla: 'tlaplus', sparql: 'sparql', rq: 'sparql',
}

const BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'make', gnumakefile: 'make',
  justfile: 'just', '.justfile': 'just', 'cmakelists.txt': 'cmake', 'meson.build': 'meson', 'meson_options.txt': 'meson',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', '.bashrc': 'bash', '.bash_profile': 'bash', '.profile': 'bash',
  '.zshrc': 'zsh', '.envrc': 'bash', '.env': 'bash', 'cargo.lock': 'toml', 'flake.lock': 'json', 'deno.lock': 'json',
  '.gitattributes': 'gitattributes', 'build.bazel': 'starlark', build: 'starlark', workspace: 'starlark', caddyfile: 'caddy',
  'nginx.conf': 'nginx', kconfig: 'kconfig', '.vimrc': 'vim',
}

const IDENT_DASH = new Set(['nix', 'nu'])

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).toLowerCase()
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1)
}

export function syntaxFor(path: string): SyntaxLang | null {
  const name = fileName(path)
  const ext = extension(name)
  if (ext === 'nu') return { engine: 'hljs', id: 'bash' }
  const id = BY_NAME[name] ?? (name.startsWith('dockerfile') ? 'dockerfile' : BY_EXT[ext])
  return id ? { engine: 'arborium', id } : null
}

export function identifierPattern(path: string): RegExp {
  return IDENT_DASH.has(extension(fileName(path))) ? /[A-Za-z0-9_$-]/ : /[A-Za-z0-9_$]/
}
