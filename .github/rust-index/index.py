import json, os, subprocess, sys, threading, time

root = sys.argv[1]
timeout = float(os.environ.get("RG_INDEX_TIMEOUT", "3000"))
max_ms = os.environ.get("RG_INDEX_MAX_MS")

proc = subprocess.Popen(
    ["rust-glancer", "lsp"], cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE
)
responses, lock = {}, threading.Condition()
indexed = threading.Event()
elapsed = []


def logs():
    for line in proc.stderr:
        line = line.decode(errors="replace").rstrip()
        try:
            entry = json.loads(line)
        except ValueError:
            print(line, file=sys.stderr)
            continue
        if entry.get("level") in ("WARN", "ERROR"):
            print(line, file=sys.stderr)
        if entry.get("message") == "workspace indexing finished":
            elapsed.append(int(entry.get("fields", {}).get("elapsed_ms", 0)))
            indexed.set()


def send(msg):
    body = json.dumps(msg).encode()
    proc.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
    proc.stdin.flush()


def reader():
    while True:
        headers = {}
        while True:
            line = proc.stdout.readline()
            if not line:
                with lock:
                    lock.notify_all()
                return
            line = line.decode().strip()
            if not line:
                break
            key, _, value = line.partition(":")
            headers[key.lower()] = value.strip()
        msg = json.loads(proc.stdout.read(int(headers["content-length"])))
        with lock:
            if "id" in msg and "method" in msg:
                send({"jsonrpc": "2.0", "id": msg["id"], "result": None})
            elif "id" in msg:
                responses[msg["id"]] = msg
            lock.notify_all()


next_id = [0]


def request(method, params):
    next_id[0] += 1
    rid = next_id[0]
    send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
    with lock:
        while rid not in responses:
            if proc.poll() is not None:
                sys.exit(f"rust-glancer exited with {proc.returncode}")
            lock.wait(1)
        return responses.pop(rid)


def notify(method, params):
    send({"jsonrpc": "2.0", "method": method, "params": params})


threading.Thread(target=reader, daemon=True).start()
threading.Thread(target=logs, daemon=True).start()
start = time.time()
uri = "file://" + root
request("initialize", {
    "processId": None,
    "rootUri": uri,
    "workspaceFolders": [{"uri": uri, "name": os.path.basename(root)}],
    "capabilities": {"window": {"workDoneProgress": False}},
})
notify("initialized", {})

probe = None
for dirpath, dirnames, files in os.walk(root):
    dirnames[:] = sorted(d for d in dirnames if d != "target" and not d.startswith("."))
    rust = sorted(f for f in files if f.endswith(".rs"))
    if rust:
        probe = os.path.join(dirpath, rust[0])
        break
if probe is None:
    sys.exit(f"no Rust file under {root}")
with open(probe, encoding="utf-8", errors="replace") as f:
    text = f.read()
notify("textDocument/didOpen", {"textDocument": {"uri": "file://" + probe, "languageId": "rust", "version": 1, "text": text}})

if not indexed.wait(timeout):
    sys.exit("indexing timed out" if proc.poll() is None else f"rust-glancer exited with {proc.returncode}")
request("shutdown", None)
notify("exit", None)
proc.wait(timeout=300)
print(f"indexed in {elapsed[0]} ms, rust-glancer exited with {proc.returncode} after {time.time() - start:.1f} s", file=sys.stderr)
if proc.returncode != 0:
    sys.exit(proc.returncode)
if max_ms and elapsed[0] > int(max_ms):
    sys.exit(f"indexing took {elapsed[0]} ms, expected a warm start under {max_ms} ms")
