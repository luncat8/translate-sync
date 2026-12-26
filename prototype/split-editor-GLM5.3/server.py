#!/usr/bin/env python3
"""Split Editor helper server.

Serves the app (index.html / style.css / app.js) and provides:
  /api/ping                -> {server, git, gitVersion, root}
  /api/browse?dir=         -> directory listing (for the Open dialog)
  /api/open   {path}       -> file content
  /api/save   {path, content}
  /api/git/history {path} -> commit list for that file
  /api/git/version {path, hash} -> file content at a commit
  /api/git/commit {path, message} -> commit ONLY this file (git init if needed)

Python 3 stdlib only, no dependencies. Binds 127.0.0.1 by default.

Run:
  python3 server.py            # http://127.0.0.1:8765
  python3 server.py 3000       # custom port
  python3 server.py 3000 0.0.0.0   # also listen on LAN (careful: file+git API)
"""
import json
import os
import shutil
import subprocess
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
HOST = (sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1")
GIT_TIMEOUT = 30


def sh(cmd, cwd):
    """Run a subprocess, return (rc, stdout, stderr)."""
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=GIT_TIMEOUT)
        return p.returncode, p.stdout, p.stderr
    except Exception as e:  # timeout, missing binary...
        return 127, "", str(e)


def git_version():
    if shutil.which("git") is None:
        return None
    rc, out, _ = sh(["git", "--version"], ROOT)
    return out.strip() if rc == 0 and out.strip() else "available"


GIT_VER = git_version()


def repo_root(path):
    """Top-level git repo dir containing path, or None."""
    d = os.path.dirname(os.path.abspath(path)) or "."
    rc, out, _ = sh(["git", "rev-parse", "--show-toplevel"], d)
    if rc == 0 and out.strip():
        return out.strip()
    return None


def repo_rel(path, root):
    return os.path.relpath(os.path.abspath(path), root).replace(os.sep, "/")


class Handler(BaseHTTPRequestHandler):
    server_version = "split-editor/1.0"

    def log_message(self, fmt, *args):  # quiet
        pass

    # ---------- plumbing ----------
    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def _static(self, name):
        if name in ("", "/", "/index.html", "index.html"):
            name = "index.html"
        name = name.lstrip("/")
        full = os.path.normpath(os.path.join(ROOT, name))
        if not full.startswith(ROOT) or not os.path.isfile(full):
            self._json(404, {"error": "not found: " + name})
            return
        ctype = {
            "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
            "css": "text/css; charset=utf-8", "txt": "text/plain; charset=utf-8",
            "md": "text/markdown; charset=utf-8", "svg": "image/svg+xml",
        }.get(name.rsplit(".", 1)[-1], "application/octet-stream")
        body = open(full, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    # ---------- GET ----------
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/api/ping":
            self._json(200, {
                "server": True,
                "git": bool(GIT_VER),
                "gitVersion": GIT_VER,
                "root": ROOT,
            })
            return
        if u.path == "/api/browse":
            q = urllib.parse.parse_qs(u.query)
            d = q.get("dir", [ROOT])[0] or ROOT
            d = os.path.abspath(os.path.expanduser(d))
            if not os.path.isdir(d):
                self._json(200, {"error": "not a directory: " + d})
                return
            try:
                names = os.listdir(d)
            except Exception as e:
                self._json(200, {"error": str(e)})
                return
            entries = []
            for nm in names:
                p = os.path.join(d, nm)
                try:
                    isd = os.path.isdir(p)
                except Exception:
                    continue
                ent = {"name": nm, "isDir": isd}
                if not isd:
                    try:
                        ent["size"] = os.path.getsize(p)
                    except Exception:
                        pass
                entries.append(ent)
            entries.sort(key=lambda e: (not e["isDir"], e["name"].lower()))
            self._json(200, {"dir": d, "parent": os.path.dirname(d) or None,
                             "entries": entries[:800]})
            return
        self._static(u.path)

    # ---------- POST ----------
    def do_POST(self):
        # simple CSRF guard: our page always sends this header; foreign pages cannot
        if self.headers.get("X-Requested-With") != "split-editor":
            self._json(403, {"error": "missing X-Requested-With header"})
            return
        u = urllib.parse.urlparse(self.path)
        b = self._body()
        try:
            if u.path == "/api/open":
                self.h_open(b)
            elif u.path == "/api/save":
                self.h_save(b)
            elif u.path == "/api/git/history":
                self.h_history(b)
            elif u.path == "/api/git/version":
                self.h_version(b)
            elif u.path == "/api/git/commit":
                self.h_commit(b)
            else:
                self._json(404, {"error": "unknown endpoint " + u.path})
        except Exception as e:
            self._json(200, {"error": str(e)})

    # ---------- handlers ----------
    def h_open(self, b):
        p = os.path.abspath(os.path.expanduser(str(b.get("path", ""))))
        if not os.path.isfile(p):
            self._json(200, {"error": "not a file: " + p})
            return
        head = open(p, "rb").read(4096)
        if b"\0" in head:
            self._json(200, {"error": "binary file not supported: " + p})
            return
        text = open(p, "r", encoding="utf-8", errors="replace").read()
        self._json(200, {"content": text, "size": os.path.getsize(p)})

    def h_save(self, b):
        p = os.path.abspath(os.path.expanduser(str(b.get("path", ""))))
        content = str(b.get("content", ""))
        d = os.path.dirname(p)
        if d and not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        with open(p, "w", encoding="utf-8", newline="") as f:
            f.write(content)
        self._json(200, {"ok": True, "size": len(content)})

    def h_history(self, b):
        if not GIT_VER:
            self._json(200, {"error": "git is not installed"})
            return
        p = os.path.abspath(os.path.expanduser(str(b.get("path", ""))))
        root = repo_root(p)
        if root is None:
            self._json(200, {"versions": []})
            return
        rel = repo_rel(p, root)
        rc, out, err = sh(["git", "log", "--follow", "--pretty=%H|%ad|%s",
                           "--date=iso-strict", "--", rel], root)
        versions = []
        for ln in (out or "").splitlines():
            parts = ln.split("|", 2)
            if len(parts) == 3 and parts[0]:
                versions.append({"hash": parts[0], "date": parts[1], "subject": parts[2]})
        self._json(200, {"versions": versions[:100]})

    def h_version(self, b):
        if not GIT_VER:
            self._json(200, {"error": "git is not installed"})
            return
        p = os.path.abspath(os.path.expanduser(str(b.get("path", ""))))
        h = str(b.get("hash", "")).strip()
        if not h:
            self._json(200, {"error": "missing hash"})
            return
        root = repo_root(p)
        if root is None:
            self._json(200, {"error": "file is not in a git repository"})
            return
        rel = repo_rel(p, root)
        rc, out, err = sh(["git", "show", "%s:%s" % (h, rel)], os.path.dirname(p))
        if rc != 0:
            self._json(200, {"error": (err or out).strip()[:200]})
            return
        self._json(200, {"content": out})

    def h_commit(self, b):
        if not GIT_VER:
            self._json(200, {"error": "git is not installed"})
            return
        p = os.path.abspath(os.path.expanduser(str(b.get("path", ""))))
        if not os.path.isfile(p):
            self._json(200, {"error": "not a file: " + p})
            return
        msg = str(b.get("message", "")).strip() or ("update " + os.path.basename(p))
        d = os.path.dirname(p) or "."
        target = os.path.relpath(p, d)

        # init the repo if needed ("if git not init yet - init it")
        rc, out, _ = sh(["git", "rev-parse", "--is-inside-work-tree"], d)
        if rc != 0 or out.strip() != "true":
            rc, out, err = sh(["git", "init"], d)
            if rc != 0:
                self._json(200, {"ok": False, "out": (out + err).strip()[:400]})
                return

        sh(["git", "add", "--", target], d)

        # identity fallback so commit works on a fresh machine
        ident = []
        rc, name, _ = sh(["git", "config", "user.name"], d)
        if not name.strip():
            ident = ["-c", "user.name=split-editor", "-c", "user.email=split-editor@local"]

        rc, out, err = sh(["git"] + ident + ["commit", "--only", "-m", msg, "--", target], d)
        combined = (out + "\n" + err).strip()
        rc2, hout, _ = sh(["git", "rev-parse", "--short", "HEAD"], d)
        self._json(200, {
            "ok": rc == 0,
            "out": combined[:400],
            "hash": hout.strip() if rc2 == 0 else None,
        })


def main():
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print("Split Editor")
    print("  app : http://%s:%d/" % (HOST, PORT))
    print("  git : %s" % (GIT_VER or "NOT FOUND - history/commit disabled"))
    print("  root: %s" % ROOT)
    print("  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
