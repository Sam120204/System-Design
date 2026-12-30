#!/usr/bin/env python3
"""Check relative links and anchors in pushed notes, as GitHub renders them.

usage: python3 check_links.py "<path/to/note.md>" ...   (run after pushing to main)
"""
import os
import re
import subprocess
import sys
from functools import lru_cache
from urllib.parse import quote, unquote


def run(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout


ROOT = run("git", "rev-parse", "--show-toplevel").strip()
REPO = "/".join(re.split(r"[/:]", run("git", "remote", "get-url", "origin").strip().removesuffix(".git"))[-2:])


@lru_cache(None)
def rendered(path):
    html = run("gh", "api", f"repos/{REPO}/contents/{quote(path)}?ref=main",
               "-H", "Accept: application/vnd.github.html")
    ids = {unquote(i) for i in re.findall(r'id="user-content-([^"]*)"', html)}
    links = [unquote(u) for u in re.findall(r'(?:href|src)="([^"]*)"', html)]
    return ids, links


def main(files):
    if not files:
        sys.exit(__doc__)
    broken = 0
    for name in files:
        path = os.path.relpath(os.path.abspath(name), ROOT)
        ids, links = rendered(path)
        bad = []
        for link in links:
            if re.match(r"[a-z]+:", link) or link.startswith("/"):
                continue
            target, _, anchor = link.partition("#")
            dest = os.path.normpath(os.path.join(os.path.dirname(path), target)) if target else path
            if not os.path.exists(os.path.join(ROOT, dest)):
                bad.append(link)
            elif anchor and dest.endswith(".md") and anchor not in rendered(dest)[0]:
                bad.append(link)
        broken += len(bad)
        print(f"{'BROKEN' if bad else 'ok'}  {path}  ({len(ids)} anchors)", *bad, sep="\n    " if bad else "")
    sys.exit(bool(broken))


if __name__ == "__main__":
    main(sys.argv[1:])
