import json, os, sys

total = int(sys.argv[1])
rg = sys.argv[2] if len(sys.argv) > 2 else "/rg"
path = os.path.join(rg, "meta", "cargo-metadata.json")
with open(path) as f:
    data = json.load(f)

count = total - len(data["packages"])
if count < 0:
    sys.exit(f"{len(data['packages'])} packages, more than the {total} the std index was built for")

for i in range(count):
    name = f"pocket-review-pad-{i:04d}"
    guest = f"/rg/pad/{name}"
    host = os.path.join(rg, "pad", name)
    os.makedirs(os.path.join(host, "src"), exist_ok=True)
    open(os.path.join(host, "src", "lib.rs"), "w").close()
    with open(os.path.join(host, "Cargo.toml"), "w") as f:
        f.write(f'[package]\nname = "{name}"\nversion = "0.0.0"\nedition = "2021"\n')
    package_id = f"path+file://{guest}#{name}@0.0.0"
    data["packages"].append({
        "name": name,
        "version": "0.0.0",
        "id": package_id,
        "source": None,
        "dependencies": [],
        "targets": [{
            "kind": ["lib"],
            "crate_types": ["lib"],
            "name": name.replace("-", "_"),
            "src_path": f"{guest}/src/lib.rs",
            "edition": "2021",
            "doc": True,
            "doctest": False,
            "test": False,
        }],
        "features": {},
        "manifest_path": f"{guest}/Cargo.toml",
        "edition": "2021",
    })
    data["resolve"]["nodes"].append({"id": package_id, "dependencies": [], "deps": [], "features": []})

with open(path, "w") as f:
    json.dump(data, f)
print(f"padded with {count} empty packages", file=sys.stderr)
