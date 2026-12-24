#!/usr/bin/env python3
"""ColorYourKU static preflight. Standard library + Node.js.
Repo: python3 scripts/coloryourku_preflight.py --root .
Original HTML only: python3 coloryourku_preflight.py --html path/to/original.html
Does NOT replace browser/DB/API testing or a comprehensive secret scanner.
"""
import argparse
import base64
import json
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.ids, self.refs, self.js = [], [], []
        self.current_script = None
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if a.get("id"):
            self.ids.append(a["id"])
        if tag in {"script","img","source","iframe","video","audio"} and a.get("src"):
            self.refs.append((tag,a["src"],self.getpos()[0]))
        if tag in {"a","link","use","image","base"} and a.get("href"):
            self.refs.append((tag,a["href"],self.getpos()[0]))
        if tag == "script":
            t = (a.get("type") or "").strip().lower()
            if not a.get("src") and (not t or t in {"module","text/javascript","application/javascript"}):
                self.current_script = [t,self.getpos()[0],[]]
    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
    def handle_data(self, data):
        if self.current_script is not None:
            self.current_script[2].append(data)
    def handle_endtag(self, tag):
        if tag == "script" and self.current_script is not None:
            self.js.append(self.current_script)
            self.current_script = None

SECRET_PATTERNS = {
    "Supabase secret key": r"\bsb_secret_[A-Za-z0-9_\-]{16,}\b",
    "GitHub credential": r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b",
    "Anthropic key": r"\bsk-ant-[A-Za-z0-9_\-]{20,}\b",
    "OpenAI key": r"\bsk-(?:proj-)?[A-Za-z0-9_\-]{30,}\b",
    "Private key": r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----",
}
JWT = re.compile(r"\beyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\b")
TEXT_EXT = {".html",".htm",".js",".mjs",".cjs",".ts",".tsx",".jsx",".css",".json",".toml",".yaml",".yml",".sql",".md",".py",".sh",".txt"}
DENIED_FILES = {".env",".env.local",".env.production",".env.development","settings.local.json","id_rsa","id_ed25519"}
DENIED_SUFFIX = {".xlsx",".xls",".ods",".sqlite",".db",".dump",".backup",".pem",".key",".p12",".pfx"}
def secret_findings(src):
    found=set()
    for label,pattern in SECRET_PATTERNS.items():
        # Return only the pattern class, never the credentials.
        if re.search(pattern,src): found.add(label)
    for candidate in JWT.finditer(src):
        try:
            payload=candidate.group(0).split(".")[1]
            body=json.loads(base64.urlsafe_b64decode(payload+"="*((4-len(payload)%4)%4)))
            if body.get("role")=="service_role": found.add("legacy service_role JWT")
        except (ValueError,TypeError,AttributeError):
            pass
    return sorted(found)

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--html",type=Path,help="Run original standalone HTML checks only.")
    ap.add_argument("--root",type=Path,default=Path("."))
    ap.add_argument("--bootstrap",action="store_true",help="Repo stage before admin.html is implemented.")
    args=ap.parse_args()
    errors=[]
    def err(m): errors.append(m)
    node=shutil.which("node")
    if not node:
        err("Node.js not installed; JS syntax check cannot run.")
    root=args.root.resolve()
    publish=(root/"docs").resolve()
    if args.html:
        pages=[args.html.resolve()]
        publish=pages[0].parent
        tracked=pages
    else:
        if not (publish/"index.html").is_file(): err("Missing docs/index.html")
        if not args.bootstrap and not (publish/"admin.html").is_file(): err("Missing docs/admin.html")
        pages=sorted(publish.rglob("*.html"))
        result=subprocess.run(["git","-C",str(root),"ls-files","-z"],capture_output=True)
        if result.returncode:
            err("Not a Git repository or git ls-files failed.")
            tracked=[]
        else:
            tracked=[root/str(p,"utf-8","surrogateescape") for p in result.stdout.split(b"\0") if p]
        tracked=sorted(set(tracked).union(p for p in publish.rglob("*") if p.is_file()))
    def display(p):
        try: return str(p.relative_to(root))
        except ValueError: return p.name
    js_count=0
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp=Path(tmpdir)
        def js_check(content, name, module=False):
            nonlocal js_count
            js_count+=1
            if not node: return
            f=tmp/("check_"+str(js_count)+(".mjs" if module else ".cjs"))
            f.write_text(content,encoding="utf-8")
            r=subprocess.run([node,"--check",str(f)],capture_output=True)
            if r.returncode:
                # Avoid printing source lines or values from syntax diagnostics.
                err(f"{name}: JS syntax check failed (run node --check on local copy).")
        for p in pages:
            if not p.is_file():
                err(f"{p.name}: HTML not found")
                continue
            src=p.read_text(encoding="utf-8-sig")
            page=Page()
            try: page.feed(src); page.close()
            except Exception: err(f"{display(p)}: HTML parse failed"); continue
            for v,n in Counter(page.ids).items():
                if n>1: err(f"{display(p)}: duplicate id {v!r}")
            for tag,value,line in page.refs:
                if value.startswith(("#","data:","blob:","mailto:","tel:")): continue
                if value.startswith("javascript:"):
                    err(f"{display(p)}:{line} javascript: URL"); continue
                u=urlsplit(value)
                if u.scheme or u.netloc:
                    if u.scheme=="http": err(f"{display(p)}:{line} insecure http reference")
                    continue
                path=unquote(u.path)
                if not path: continue
                if path.startswith("/"):
                    err(f"{display(p)}:{line} root-absolute link breaks project Pages prefix")
                    continue
                target=(p.parent/path).resolve()
                if not target.is_relative_to(publish):
                    err(f"{display(p)}:{line} local reference escapes publish directory")
                elif not target.exists():
                    err(f"{display(p)}:{line} missing relative resource: {path}")
            for t,line,parts in page.js:
                js_check("".join(parts),f"{display(p)}:{line}",t=="module")
        for p in tracked:
            if not p.is_file(): continue
            name=p.name.lower()
            if p.is_symlink() and p.is_relative_to(publish):
                err(f"{display(p)}: symlink in publish directory")
            if not args.html:
                if (name in DENIED_FILES or (name.startswith(".env.") and name not in {".env.example",".env.sample"})
                    or p.suffix.lower() in DENIED_SUFFIX or ".temp" in p.parts and "supabase" in p.parts):
                    err(f"{display(p)}: sensitive/local file must not be committed")
                if p.suffix.lower()==".csv":
                    # Allow only public header-only CSV templates. Synthetic fixture data belongs in test SQL.
                    permitted=p.is_relative_to(publish/"templates") and len(p.read_text(encoding="utf-8-sig").splitlines())==1
                    if not permitted: err(f"{display(p)}: CSV is forbidden except header-only public templates")
            if p.suffix.lower() in TEXT_EXT:
                try: src=p.read_text(encoding="utf-8-sig")
                except UnicodeDecodeError: err(f"{display(p)}: text file not UTF-8"); continue
                for finding in secret_findings(src):
                    err(f"{display(p)}: possible {finding}; inspect locally without printing values")
                if not args.html and p.is_relative_to(publish) and p.suffix.lower() in {".js",".mjs",".cjs"}:
                    # Static frontend script syntax with ES module parser unless explicit CJS.
                    js_check(src,display(p),p.suffix.lower()!=".cjs")
    if errors:
        for e in errors: print("FAIL:",e,file=sys.stderr)
        print(f"Preflight failed: {len(errors)} finding(s); {js_count} JS script(s) syntax checked.",file=sys.stderr)
        return 1
    print(f"Preflight passed: {len(pages)} HTML page(s), {js_count} JS script(s), {len(tracked)} file(s) screened.")
    print("Not a browser, live API, Postgres, or exhaustive secret/privacy audit.")
    return 0
if __name__=="__main__":
    sys.exit(main())
