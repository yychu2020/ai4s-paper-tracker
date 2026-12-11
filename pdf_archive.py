"""Publish versioned, licence-verified PDFs as unmodified GitHub release assets."""
import hashlib
import html
import json
import os
import re
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit, urlencode
from urllib.request import Request, urlopen

from tracker import arxiv_id, clean, connect, get_bytes

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "pdf-archive.json"
REPOSITORY = "yychu2020/ai4s-paper-tracker"
MAX_BYTES = 25 * 1024 * 1024
MAX_NEW = 16
MAX_ATTEMPTS = 32
CC_BY = ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/")
PMLR_POLICY = "https://proceedings.mlr.press/pmlr-license-agreement.html"
ACL_POLICY = "https://aclanthology.org/faq/copyright/"
ARXIV_LICENSES = {
    "CC BY 4.0": CC_BY[1],
    "CC BY-SA 4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
    "CC0 1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
}


def prospects(paper):
    address = paper.get("url") or ""
    pmlr = re.fullmatch(r"https://proceedings\.mlr\.press/(v\d+)/([a-z0-9-]+)\.html", address)
    if pmlr:
        volume, key = pmlr.groups()
        yield f"pmlr-{volume}-{key}", address, (
            f"https://raw.githubusercontent.com/mlresearch/{volume}/main/assets/{key}/{key}.pdf"
        ), CC_BY, PMLR_POLICY

    acl = re.fullmatch(r"https://aclanthology\.org/((\d{4})\.(?:acl-(?:long|short)|emnlp-main|findings-(?:acl|emnlp))\.\d+)/?", address)
    if acl and int(acl[2]) >= 2016:
        yield "acl-" + acl[1], address, "https://aclanthology.org/" + acl[1] + ".pdf", CC_BY, ACL_POLICY

    version_pattern = r"(?:\d{4}\.\d{4,5}|[a-z-]+/\d{7})v\d+"
    version = paper.get("version") or ""
    if not re.fullmatch(version_pattern, version):
        for name in ("pdf", "evidence"):
            parsed = urlsplit(paper.get(name) or "")
            if parsed.hostname == "arxiv.org" and re.fullmatch(r"/(?:pdf|html)/" + version_pattern, parsed.path):
                version = parsed.path.split("/", 2)[-1]
                break
    if re.fullmatch(version_pattern, version):
        source = "https://arxiv.org/html/" + version
        yield "arxiv-" + version.replace("/", "_"), source, "https://arxiv.org/pdf/" + version, None, source


def verify(item, paper):
    name, source, pdf, licence, evidence = item
    authors = paper.get("authors", "")
    title = paper["title"]
    document = get_bytes(source, 5_000_000).decode("utf-8", "replace")
    if licence is None:
        label = re.search(r'<a\b[^>]*\bid=["\']license-tr["\'][^>]*>\s*License:\s*([^<]+)</a>', document, re.I)
        version = pdf.split("/pdf/", 1)[1]
        watermark = re.search(r'<div\b[^>]*\bid=["\']watermark-tr["\'][^>]*>\s*arXiv:([^\s<]+)', document, re.I)
        if not label or not watermark or watermark[1] != version:
            return None
        identifier = clean(label[1])
        if identifier not in ARXIV_LICENSES:
            return None
        licence = identifier, ARXIV_LICENSES[identifier]
    else:
        entries = re.findall(r'<meta\b[^>]*\bname=["\']citation_author["\'][^>]*\bcontent=["\']([^"\']+)["\']', document, re.I)
        if entries:
            authors = "; ".join(html.unescape(author) for author in entries)
        if name.startswith("acl-") and not re.search(r'<meta\b[^>]*name=["\']citation_publisher["\'][^>]*content=["\']Association for Computational Linguistics["\']', document, re.I):
            return None
    if not authors:
        entries = re.findall(r'<span\b[^>]*class=["\'][^"\']*\bltx_personname\b[^"\']*["\'][^>]*>(.*?)</span>', document, re.I | re.S)
        if entries:
            authors = "; ".join(clean(author) for author in entries)
    if not authors:
        return None
    return {"name": name + ".pdf", "title": title, "authors": authors, "source": source,
            "original_pdf": pdf, "license": licence[0], "license_url": licence[1], "license_source": evidence}


def github(token, endpoint, method="GET", payload=None, mime="application/json"):
    req = Request(endpoint, data=payload, method=method, headers={
        "Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
        "Content-Type": mime, "User-Agent": "AI4S-PDF-Archive",
    })
    with urlopen(req, timeout=28) as response:
        return json.loads(response.read(4_000_000))


def ensure_release(token, year):
    base = "https://api.github.com/repos/" + REPOSITORY + "/releases"
    tag = "ai4s-open-pdfs-" + year
    try:
        return github(token, f"{base}/tags/{tag}")
    except HTTPError as exc:
        if exc.code != 404:
            raise
    body = {"tag_name": tag, "name": "AI4S 公开论文原文 · " + year, "make_latest": "false",
            "body": "获准再分发的原文 PDF，按版本保存。作者、出处、许可证及 SHA-256 见 "
                    "[归档清单](https://github.com/" + REPOSITORY + "/blob/main/pdf-archive.json)。"}
    return github(token, base, "POST", json.dumps(body).encode())


def archive(papers, today, online=False):
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.is_file() else {}
    token = os.getenv("AI4S_ARCHIVE_TOKEN", "") if online else ""
    if not token:
        return manifest
    uploaded = attempts = 0
    year = today[:4]
    retry_default = (date.fromisoformat(today) + timedelta(days=2)).isoformat()
    retry_rejected = (date.fromisoformat(today) + timedelta(days=30)).isoformat()
    release = None
    tried = set()
    with closing(connect()) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS pdf_checks (name TEXT PRIMARY KEY, retry TEXT NOT NULL)")
        postponed = {row[0] for row in db.execute("SELECT name FROM pdf_checks WHERE retry>?", (today,))}
        for paper in papers:
            candidates = list(prospects(paper))
            if uploaded >= MAX_NEW or attempts >= MAX_ATTEMPTS:
                break
            if any(name in manifest for name, *_ in candidates):
                continue
            for item in candidates:
                name = item[0]
                if name in tried or name in postponed or attempts >= MAX_ATTEMPTS:
                    continue
                tried.add(name)
                attempts += 1
                try:
                    record = verify(item, paper)
                    if not record:
                        db.execute("INSERT OR REPLACE INTO pdf_checks VALUES (?,?)", (name, retry_rejected))
                        continue
                    binary = get_bytes(record["original_pdf"], MAX_BYTES)
                    if not binary.startswith(b"%PDF-") or b"%%EOF" not in binary[-4096:]:
                        db.execute("INSERT OR REPLACE INTO pdf_checks VALUES (?,?)", (name, retry_default))
                        continue
                except (ValueError, OSError) as exc:
                    db.execute("INSERT OR REPLACE INTO pdf_checks VALUES (?,?)", (name, retry_default))
                    print(f"PDF archive skipped {name}: {type(exc).__name__}"
                          + (f" HTTP {exc.code}" if isinstance(exc, HTTPError) else ""), flush=True)
                    continue
                try:
                    checksum = hashlib.sha256(binary).hexdigest()
                    if release is None:
                        release = ensure_release(token, year)
                    existing = next((a for a in release["assets"] if a["name"] == record["name"] and
                                     a.get("digest") == "sha256:" + checksum), None)
                    if existing is None:
                        host = release["upload_url"].split("{", 1)[0]
                        if not host.startswith("https://uploads.github.com/repos/" + REPOSITORY + "/releases/"):
                            raise ValueError("Unexpected release upload address")
                        query = urlencode({"name": record["name"], "label": record["title"][:145]})
                        existing = github(token, host + "?" + query, "POST", binary, "application/pdf")
                    record.update(url=existing["browser_download_url"], sha256=checksum,
                                  size=len(binary), archived=today, changes="None")
                    manifest[name] = record
                    uploaded += 1
                    break
                except (ValueError, OSError) as exc:
                    print(f"GitHub PDF archive upload error for {name}: {type(exc).__name__}"
                          + (f" HTTP {exc.code}" if isinstance(exc, HTTPError) else ""), flush=True)
                    if isinstance(exc, HTTPError) and exc.code in (401, 403, 429):
                        attempts = MAX_ATTEMPTS
                        break
    if uploaded:
        MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    print(f"GitHub PDF archive: {uploaded} new, {len(manifest)} total.", flush=True)
    return manifest


def archived_paper(paper, manifest):
    for name, *_ in prospects(paper):
        if name in manifest:
            return manifest[name]
    arxiv = arxiv_id(paper.get("arxiv"))
    if arxiv:
        prefix = f"arxiv-{arxiv.replace('/', '_')}v"
        candidates = [name for name in manifest if name.startswith(prefix)]
        if candidates:
            return manifest[max(candidates, key=lambda name: int(name[len(prefix):]))]
    return None
