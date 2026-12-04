import json, os, shutil, subprocess, sys

archive, meta_file, keep, default_branch = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
branch = "pocket-review-index"

with open(meta_file) as f:
    meta = json.load(f)
sha = meta["commit"]


def git(*args, check=True):
    return subprocess.run(["git", *args], check=check).returncode


archive, meta_file = os.path.realpath(archive), os.path.realpath(meta_file)
os.makedirs(sys.argv[5], exist_ok=True)
os.chdir(sys.argv[5])
git("init", "-q")
git("remote", "add", "origin", os.environ["INDEX_REMOTE"])
if git("fetch", "-q", "--depth", "1", "origin", branch, check=False) == 0:
    git("checkout", "-q", "--detach", "FETCH_HEAD")
git("checkout", "-q", "--orphan", "pocket-review-index-next")
os.makedirs("rust", exist_ok=True)

shutil.copyfile(archive, f"rust/{sha}.tar.gz")
meta["size"] = os.path.getsize(archive)
with open(f"rust/{sha}.json", "w") as f:
    json.dump(meta, f, indent=2)
if meta["ref"] == f"refs/heads/{default_branch}":
    with open("rust/latest.json", "w") as f:
        json.dump({"sha": sha, "ref": meta["ref"], "date": meta["date"]}, f, indent=2)

entries = []
for name in os.listdir("rust"):
    if name.endswith(".json") and name != "latest.json":
        with open(os.path.join("rust", name)) as f:
            entries.append(json.load(f))
entries.sort(key=lambda e: (e["commit"] == sha, e.get("date", "")), reverse=True)
latest = None
if os.path.exists("rust/latest.json"):
    with open("rust/latest.json") as f:
        latest = json.load(f)["sha"]
kept = {e["commit"] for e in entries[:keep]} | {sha}
if latest:
    kept.add(latest)
for entry in entries:
    if entry["commit"] not in kept:
        for ext in (".json", ".tar.gz"):
            path = f"rust/{entry['commit']}{ext}"
            if os.path.exists(path):
                os.remove(path)

git("read-tree", "--empty")
git("add", "rust")
git("-c", "user.name=github-actions[bot]", "-c", "user.email=41898099+github-actions[bot]@users.noreply.github.com",
    "commit", "-q", "-m", f"Rust Glancer index for {sha}")
git("push", "-q", "--force", "origin", f"HEAD:refs/heads/{branch}")
print(f"published rust/{sha}.tar.gz ({meta['size'] / 1e6:.1f} MB), {len(kept)} indexes kept", file=sys.stderr)
