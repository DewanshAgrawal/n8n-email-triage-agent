"""Static checks for exported n8n workflow JSON, so nothing secret or broken gets committed.

Usage: python scripts/check_workflow.py workflows/*.json
"""
import json
import re
import sys

SECRET_PATTERNS = [
    re.compile(r"sk-or-[A-Za-z0-9-]{10,}"),   # OpenRouter keys
    re.compile(r"sk-ant-[A-Za-z0-9-]{10,}"),  # Anthropic keys
    re.compile(r"AIza[0-9A-Za-z_-]{30,}"),    # Google API keys
    re.compile(r"[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[a-z]{2,}"),  # real email addresses
]


def check(path: str) -> list[str]:
    errors = []
    raw = open(path, encoding="utf-8").read()
    wf = json.loads(raw)
    names = {n["name"] for n in wf["nodes"]}
    stickies = {n["name"] for n in wf["nodes"] if n["type"].endswith("stickyNote")}

    for n in wf["nodes"]:
        if "credentials" in n:
            errors.append(f"{n['name']}: has a credentials block (remove before committing)")
    if "pinData" in wf and wf["pinData"]:
        errors.append("pinData present (pinned test data can contain real leads)")
    for p in SECRET_PATTERNS:
        for m in p.findall(raw):
            errors.append(f"possible secret or personal data: {m[:12]}...")

    for src, outputs in wf.get("connections", {}).items():
        if src not in names:
            errors.append(f"connection from unknown node: {src}")
        for kind in outputs.values():
            for branch in kind:
                for link in branch or []:
                    if link["node"] not in names:
                        errors.append(f"{src} -> unknown node {link['node']}")
    connected = set(wf.get("connections", {})) | {
        l["node"] for o in wf.get("connections", {}).values() for k in o.values() for b in k for l in (b or [])
    }
    for orphan in names - connected - stickies:
        errors.append(f"node not connected to anything: {orphan}")
    return errors


if __name__ == "__main__":
    failed = False
    for path in sys.argv[1:]:
        errs = check(path)
        print(f"{'FAIL' if errs else 'ok  '} {path}")
        for e in errs:
            print(f"     - {e}")
        failed |= bool(errs)
    sys.exit(1 if failed else 0)
