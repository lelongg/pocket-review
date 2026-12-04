import json, os, shutil, subprocess, sys

src, out = os.path.realpath(sys.argv[1]), sys.argv[2]
work, deps, meta = (os.path.join(out, d) for d in ("work", "deps", "meta"))
keep = (".rs", ".toml", ".lock", ".md")


def copy_sources(source, destination):
    for dirpath, dirnames, files in os.walk(source):
        dirnames[:] = [d for d in dirnames if d not in (".git", "target")]
        for name in files:
            if name.endswith(keep):
                path = os.path.join(dirpath, name)
                if os.path.isfile(path):
                    target = os.path.join(destination, os.path.relpath(path, source))
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    shutil.copyfile(path, target)


raw = subprocess.check_output(
    ["cargo", "metadata", "--format-version", "1", "--manifest-path", os.path.join(src, "Cargo.toml")],
    cwd=src,
).decode()
data = json.loads(raw)
if os.path.realpath(data["workspace_root"]) != src:
    sys.exit(f"{src} is not a Cargo workspace root (workspace root is {data['workspace_root']})")

copy_sources(src, work)

mapping = {src: "/rg/work"}
for package in data["packages"]:
    pdir = os.path.realpath(os.path.dirname(package["manifest_path"]))
    if pdir == src or pdir.startswith(src + os.sep) or pdir in mapping:
        continue
    name = f"{package['name']}-{package['version']}"
    n = 1
    while os.path.exists(os.path.join(deps, name)):
        n += 1
        name = f"{package['name']}-{package['version']}~{n}"
    copy_sources(pdir, os.path.join(deps, name))
    mapping[pdir] = f"/rg/deps/{name}"

for host in sorted(mapping, key=len, reverse=True):
    raw = raw.replace(host, mapping[host])
data = json.loads(raw)
data["target_directory"] = "/rg/work/target"
if "build_directory" in data:
    data["build_directory"] = "/rg/work/target"

os.makedirs(meta, exist_ok=True)
with open(os.path.join(meta, "cargo-metadata.json"), "w") as f:
    json.dump(data, f)

cfg = subprocess.check_output(
    ["rustc", "--print", "cfg", "--target", "aarch64-unknown-linux-gnu", "-C", "debug-assertions"],
    cwd="/",
)
with open(os.path.join(meta, "rustc-cfg.txt"), "wb") as f:
    f.write(cfg)

print(f"{len(mapping) - 1} dependency packages copied to /rg/deps", file=sys.stderr)
