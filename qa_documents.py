"""Build JSON evidence for chat from licence-verified, exact-version PDFs."""
import hashlib
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

from tracker import DATA, get_bytes

MAX_DOCUMENTS = 72
PAGE_LIMIT = 120


def read_archived(archive, folder):
    checksum = archive.get("sha256", "")
    if not re.fullmatch(r"[0-9a-f]{64}", checksum):
        return None
    path = folder / (checksum + ".json")
    if path.is_file():
        return path
    for address in dict.fromkeys([archive.get("url"), archive.get("original_pdf")]):
        if not address:
            continue
        try:
            raw = get_bytes(address, 26_214_400)
            if hashlib.sha256(raw).hexdigest() != checksum:
                continue
            result = subprocess.run(["pdftotext", "-f", "1", "-l", str(PAGE_LIMIT), "-layout", "-", "-"],
                                    input=raw, capture_output=True, timeout=18, check=True)
            chunks = result.stdout.decode("utf8", "replace").split("\f")
            pages = [[number, " ".join(content.split())[:6500]]
                     for number, content in enumerate(chunks, 1) if content.strip()]
            if not pages:
                return None
            payload = {"pages": pages, "limit": PAGE_LIMIT, "version": archive["name"],
                       "license": archive["license"], "license_url": archive["license_url"],
                       "title": archive["title"], "authors": archive["authors"], "source": archive["source"],
                       "original": archive["original_pdf"]}
            path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
            return path
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    return None


def build_qa(output, records, raw_papers, offline):
    store = DATA / "qa-documents"
    store.mkdir(parents=True, exist_ok=True)
    documents = output / "qa-documents"
    documents.mkdir(parents=True, exist_ok=True)
    assets = {}
    for paper in records.values():
        if archive := paper.get("archive"):
            assets.setdefault(archive["sha256"], archive)
    missing = [archive for key, archive in assets.items() if not (store / (key + ".json")).exists()]
    if not offline:
        with ThreadPoolExecutor(max_workers=5) as executor:
            list(executor.map(lambda archive: read_archived(archive, store), missing[:MAX_DOCUMENTS]))
    chats = {}
    count = 0
    for paper in records.values():
        ident = paper["id"]
        raw = raw_papers[ident]
        item = {}
        if abstract := raw.get("abstract"):
            item["abstract"] = " ".join(abstract.split())[:2100]
        archive = paper.get("archive", {})
        checksum = archive.get("sha256", "")
        if re.fullmatch(r"[0-9a-f]{64}", checksum):
            path = store / (checksum + ".json")
            if path.is_file():
                target = documents / path.name
                if not target.is_file():
                    target.write_bytes(path.read_bytes())
                item["document"] = checksum
                count += 1
        if item:
            chats[ident] = item
    (output / "qa-index.json").write_text(json.dumps(chats, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    return count
