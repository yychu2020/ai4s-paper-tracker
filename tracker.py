
"""SQLite catalog, source adapters, and reproducible daily editions."""
import html
import json
import re
import sqlite3
import subprocess
import time
import unicodedata
import urllib.parse as url
import urllib.request as http
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError
import xml.etree.ElementTree as ET
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from gnn import gnn_track
from publication import anthology_date, proceedings_date
from topics import CHEMISTRY, SCIENCE, topics_for
from conferences import CORE, EXTENDED, collect, grading

HERE = Path(__file__).resolve().parent
DATA = HERE / ".public-state"
CN = timezone(timedelta(hours=8))
VENUES = (*CORE, *EXTENDED, "arXiv")
ROLES = ("精读", "跨领域", "观察")
CCF = "https://www.ccf.org.cn/Academic_Evaluation/AI/"
TOPICS = {
    "增强采样": r"enhanced.sampl|stein kerneli[sz]ed|boltzmann generat|metadynamics|rare.event sampl",
    "生成式扩散": r"diffcsp|equivariant diffusion|diffusion model|score.based generat",
    "流匹配与生成流": r"flow.matching|normalizing flow|gflownet",
    "迁移微调": r"fine.tun|transferab|domain adapt|out.of.distribution",
    "过渡态搜索": r"transition.state|reaction (?:path|barrier)|nudged elastic",
    "风险校准": r"uncertainty|risk control|active learning|conformal",
    "势能面诊断": r"potential energy surface|smoothness|conservativ",
    "高体阶表示": r"many.body|body.order|high.er.order equiv",
    "局域等变图": r"equivarian|graph neural|graph representation|message passing",
    "跨域基准": r"benchmark|dataset|generaliz",
}
DIRECT = r"interatomic|atomistic|force field|adsorba|surface cataly|heterogeneous cataly|chemical reaction|molecular force"
SURFACE = r"surface|cataly|adsor|barrier|transition.state"
ARXIV = re.compile(r"\b(?:\d{4}\.\d{4,5}|[a-z-]+/\d{7})(?:v\d+)?\b", re.I)
DEFAULT = {
    "name": "催化表面 MLIP",
    "problem": "在未见吸附物及过渡态附近，现有 MLIP 的力和势垒预测变差。",
    "assets": "设计以公开基准或读者自有的 DFT 能量、力和路径为输入。",
    "metric": "按吸附物或路径留出，比较力 MAE、势垒误差、推理耗时。",
    "methods": "GNN、几何等变网络、迁移学习、主动学习",
    "budget": "低成本试验，优先复用已有 DFT",
    "venues": list(VENUES),
    "authors": "",
    "weights": [4, 3, 3, 2],
}
SEED = json.loads((HERE / "seed.json").read_text(encoding="utf-8"))
TODAY = lambda: datetime.now(CN).date().isoformat()


def connect():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(DATA / "tracker.sqlite", timeout=30)
    db.row_factory = sqlite3.Row
    return db


def init():
    with closing(connect()) as db, db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS papers(id TEXT PRIMARY KEY, titlekey TEXT NOT NULL, value TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_title ON papers(titlekey);
        CREATE TABLE IF NOT EXISTS editions(day TEXT, profile TEXT, ids TEXT, PRIMARY KEY(day,profile));
        CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS ideas(profile TEXT, paper TEXT, value TEXT, PRIMARY KEY(profile,paper));
        CREATE TABLE IF NOT EXISTS feedback(profile TEXT, tag TEXT, PRIMARY KEY(profile,tag));
        CREATE TABLE IF NOT EXISTS sources(name TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)
        db.execute("INSERT OR IGNORE INTO profiles VALUES (?, ?)", ("pilot", dump(DEFAULT)))
        for item in SEED:
            key = titlekey(item["title"])
            row = db.execute("SELECT value FROM papers WHERE id=? OR titlekey=? ORDER BY id=? DESC LIMIT 1",
                             (item["id"], key, item["id"])).fetchone()
            old = json.loads(row[0]) if row else {}
            if old.get("kind") == "已校读":
                continue
            record = {**old, **{k: v for k, v in item.items() if v},
                      "kind": "已校读", "discovered": old.get("discovered", ""), "related": item["related"].split(",")}
            if old:
                record["id"] = old["id"]
            db.execute("INSERT OR REPLACE INTO papers VALUES (?, ?, ?)", (record["id"], key, dump(record)))
        load_gnn_examples(db)


def dump(value):
    return json.dumps(value, ensure_ascii=False)


def titlekey(title):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", title).casefold())


def clean(value):
    return " ".join(html.unescape(re.sub(r"<[^>]*>", " ", value or "")).split())


def arxiv_id(value):
    match = ARXIV.search(value or "")
    return re.sub(r"v\d+$", "", match.group()) if match else ""


def get_bytes(address, limit=8_000_000):
    request = http.Request(address, headers={"User-Agent": "AI4S-paper-tracker/1.0 (academic personal tracker)", "Accept-Encoding": "identity"})
    with http.urlopen(request, timeout=20) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("来源响应超过处理上限")
    return data


def api(base, **params):
    return json.loads(get_bytes(base + "?" + url.urlencode(params)))


def tag_for(text):
    text = text.lower()
    return next((tag for tag, pattern in TOPICS.items() if re.search(pattern, text)), "其他方法")


def classify(paper):
    text = (paper["title"] + " " + paper.get("abstract", "")).lower()
    direct = bool(re.search(DIRECT, text))
    return tag_for(paper["title"]) if tag_for(paper["title"]) != "其他方法" else tag_for(text), direct


def arxiv(search=None, ident=None):
    params = {"max_results": len(ident.split(",")), "id_list": ident} if ident else dict(
        search_query=search, start=0, max_results=65, sortBy="lastUpdatedDate", sortOrder="descending")
    atom = "{http://www.w3.org/2005/Atom}"
    ext = "{http://arxiv.org/schemas/atom}"
    xml = ET.fromstring(get_bytes("https://export.arxiv.org/api/query?" + url.urlencode(params)))
    for entry in xml.findall(atom + "entry"):
        field = lambda name: entry.findtext(atom + name, default="")
        ident = arxiv_id(field("id"))
        version = field("id").rsplit("/", 1)[-1] if "/" not in ident else field("id").split("/abs/")[-1]
        if not ident or not field("title"):
            continue
        published, updated = field("published")[:10], field("updated")[:10]
        yield dict(id="ax-" + ident.replace("/", "-"), title=clean(field("title")), venue="arXiv",
                   year=int(published[:4]), track="预印本", url="https://arxiv.org/abs/" + ident,
                   pdf="https://arxiv.org/pdf/" + version, arxiv=ident, version=version,
                   doi=entry.findtext(ext + "doi", default=""), journal=entry.findtext(ext + "journal_ref", default=""),
                   published=published, arxiv_published=published, arxiv_updated=updated,
                   date_label="arXiv 首次发布", date_url="https://arxiv.org/abs/" + ident,
                   updated=updated, abstract=clean(field("summary")),
                   authors="; ".join(a.findtext(atom + "name", "") for a in entry.findall(atom + "author")))



def load_gnn_examples(db):
    references = json.loads((HERE / "gnn-papers.json").read_text(encoding="utf8"))
    for item in references:
        ident = item["arxiv"]
        paper = dict(item, kind="专题选读", featured_gnn=True)
        paper.setdefault("venue", "arXiv")
        paper.setdefault("year", 2000 + int(ident[:2]))
        paper.setdefault("track", "预印本" if paper["venue"] == "arXiv" else "主会")
        paper.setdefault("url", "https://arxiv.org/abs/" + ident)
        paper.setdefault("pdf", "https://arxiv.org/pdf/" + ident)
        put(db, paper)


def backfill_publication(papers):
    pending = [p for p in papers if (not p.get("published") and p["venue"] in (
        "ICML", "UAI", "AISTATS", "ACL", "EMNLP"
    )) or ((p.get("evidence") or p.get("featured_gnn")) and p.get("arxiv") and not p.get("arxiv_published"))]
    ids = sorted({arxiv_id(p.get("arxiv")) for p in pending
                  if (p.get("evidence") or p.get("featured_gnn")) and not p.get("arxiv_published")} - {""})[:70]
    metadata = {}
    with closing(connect()) as db:
        row = db.execute("SELECT value FROM sources WHERE name='arXiv'").fetchone()
        state = json.loads(row[0]) if row else {}
    used_rss = state.get("checked") == TODAY() and bool(state.get("mode"))
    if ids and not used_rss:
        try:
            metadata = {p["arxiv"]: p for p in arxiv(ident=",".join(ids))}
        except (OSError, ValueError, ET.ParseError) as exc:
            print(f"arXiv date backfill unavailable: {type(exc).__name__}", flush=True)
    volumes = {}
    updates = {}
    for paper in pending:
        before = dump(paper)
        source = metadata.get(arxiv_id(paper.get("arxiv")))
        if source:
            for key in ("arxiv_published","arxiv_updated","version"):
                if source.get(key):
                    paper[key] = source[key]
            if paper["venue"] == "arXiv" and not paper.get("published"):
                paper.update((key, source[key]) for key in ("published", "date_label", "date_url"))
        if not paper.get("published"):
            address = paper.get("url") or ""
            pmlr = re.match(r"https://proceedings[.]mlr[.]press/(v[0-9]+)/", address)
            anthology = re.match(r"https://aclanthology[.]org/([0-9]{4}[.][a-z-]+)[.][0-9]+/?$", address)
            if pmlr:
                volume = "https://proceedings.mlr.press/" + pmlr[1] + "/"
            elif anthology:
                volume = "https://aclanthology.org/volumes/" + anthology[1] + "/"
            else:
                volume = ""
            if volume and volume not in volumes:
                try:
                    doc = get_bytes(volume, 24_000_000).decode("utf8", "replace")
                    volumes[volume] = proceedings_date(doc, volume) if pmlr else anthology_date(doc, paper["year"], volume)
                except (OSError, ValueError):
                    volumes[volume] = {}
            paper.update(volumes.get(volume, {}))
        after = dump(paper)
        if after != before:
            updates[paper["id"]] = after
    with closing(connect()) as db, db:
        db.executemany("UPDATE papers SET value=? WHERE id=?", [(value, ident) for ident, value in updates.items()])


def venue_group(venue, year):
    return f'{"NeurIPS.cc" if venue == "NeurIPS" else venue + ".cc"}/{year}/Conference'


def from_openreview(note):
    content = note.get("content", {})
    field = lambda k: content.get(k, {}).get("value", "")
    if not field("title"):
        return None
    group = field("venueid")
    official = re.fullmatch(r"(ICLR|ICML|NeurIPS)\.cc/(\d{4})/Conference", group)
    display = field("venue")
    verified = official and not re.search(r"withdraw|reject|submission", display, re.I)
    venue, year = (official[1], int(official[2])) if verified else ("其他", None)
    forum = note.get("forum") or note["id"]
    primary = datetime.fromtimestamp((note.get("cdate") or 1) / 1000, CN)
    updated = datetime.fromtimestamp((note.get("mdate") or note.get("cdate") or 1) / 1000, CN)
    track = "主会" if verified else "OpenReview 题录 · 轨道待核实"
    if verified and re.search(r"benchmark|dataset|position", display, re.I):
        track = "专题轨道"
    if "workshop" in (display + group).lower():
        track = "Workshop · 状态待核实"
    public_date = note.get("odate")
    published = datetime.fromtimestamp(public_date / 1000, CN).date().isoformat() if public_date else ""
    return dict(id="or-" + forum, title=clean(field("title")), venue=venue, year=year or primary.year,
                track=track, url="https://openreview.net/forum?id=" + forum, pdf="https://openreview.net/pdf?id=" + forum,
                arxiv=arxiv_id(str(field("arxiv"))) or arxiv_id(str(field("preprint"))),
                authors="; ".join(field("authors") or []), abstract=clean(field("abstract")),
                published=published, date_label="OpenReview 首次公开", date_url="https://openreview.net/forum?id=" + forum,
                updated=updated.date().isoformat(), source_updated=updated.date().isoformat() if note.get("mdate") else "", source_status=display)


def conference(venue, year):
    endpoint = "https://api2.openreview.net/notes"
    for offset in range(0, 45000, 1000):
        data = api(endpoint, **{"content.venueid": venue_group(venue, year), "limit": 1000, "offset": offset})
        notes = data.get("notes", [])
        if offset == 0 and not notes:
            raise ValueError("本年度公开录用索引暂未返回题录")
        for note in notes:
            result = from_openreview(note)
            if result and result["venue"] == venue:
                yield result
        if len(notes) < 1000:
            break



def published_index(venue, year):
    domain = {"ICLR": "iclr.cc", "ICML": "icml.cc", "NeurIPS": "neurips.cc"}[venue]
    results = []
    if venue == "ICML" and year == 2026:
        root = "https://proceedings.mlr.press/v306/"
        xml = get_bytes(root, 16_000_000).decode("utf-8", "replace")
        publication = proceedings_date(xml, root)
        for chunk in xml.split('<div class="paper">')[1:]:
            title = re.search(r'<p class="title">(.*?)</p>', chunk, re.S)
            detail = re.search(r'href="([^"]+\.html)"[^>]*>[^<]*abs', chunk, re.I)
            pdf = re.search(r'href="(https://[^"]+\.pdf)"', chunk)
            authors = re.search(r'<span class="authors">(.*?)</span>', chunk, re.S)
            if title and detail:
                results.append(dict(id="pmlr-" + detail[1].rsplit("/", 1)[-1].removesuffix(".html"),
                                    title=clean(title[1]), venue=venue, year=year, track="主会",
                                    url=url.urljoin(root, detail[1]), pdf=pdf[1] if pdf else "", arxiv="",
                                    authors=clean(authors[1]) if authors else "", abstract="", source_status="PMLR 会议论文集", **publication))
        if results:
            return results
    root = "https://" + domain + f"/Downloads/{year}"
    document = get_bytes(root, 24_000_000).decode("utf-8", "replace")
    pattern = r'<a\b[^>]*\bhref=["\x27]([^"\x27]*?/virtual/' + str(year) + r'/(?:poster|oral|spotlight)/(\d+)[^"\x27]*)["\x27][^>]*>(.*?)</a>'
    for match in re.finditer(pattern, document, re.I | re.S):
        title = clean(match[3])
        if title and (gnn_track({"title": title}) or classify({"title": title})[0] != "其他方法" or re.search(CHEMISTRY + "|" + SCIENCE, title.lower())):
            results.append(dict(id=venue.lower() + "-" + match[2], title=title, venue=venue, year=year,
                                track="会议程序 · 轨道待核实", url=url.urljoin(root, match[1]), pdf="",
                                arxiv="", authors="", abstract="", source_status="会议网站 Downloads"))
    if not results:
        raise ValueError("会议官网索引暂未返回可匹配的题录")
    return results


def conference_candidates(venue, year):
    for provider in (conference, published_index):
        try:
            return list(provider(venue, year))
        except (OSError, ValueError) as exc:
            print(f"{venue} {provider.__name__}: {exc}", flush=True)
    raise ValueError("公开会议索引暂不可用")



def doi_key(value):
    value = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", url.unquote(value or "").strip(), flags=re.I)
    return value.casefold() if value.startswith("10.") else ""


def identities(paper):
    ident = arxiv_id(paper.get("arxiv")) or arxiv_id(paper.get("version"))
    doi = doi_key(paper.get("doi"))
    normalized = titlekey(paper["title"])
    for category, key in (("arxiv", ident), ("doi", doi), ("title", normalized)):
        if key:
            yield category, key


def paper_quality(paper):
    return (paper.get("kind") == "已校读", grading(paper)["status"] == "ranked",
            paper["venue"] in (*CORE, *EXTENDED), bool(paper.get("evidence")), bool(paper.get("pdf")))


def merge_records(preferred, alternate):
    merged = dict(preferred)
    for key, value in alternate.items():
        if value and not merged.get(key) and (key not in ("place", "fact", "transfer", "experiment", "caveat", "decision", "evidence", "kind")
            or not preferred.get("evidence")):
            merged[key] = value
    if not preferred.get("evidence") and alternate.get("evidence"):
        merged.update(kind=alternate["kind"], tag=alternate["tag"], role=alternate["role"])
    for candidate in (preferred, alternate):
        if candidate["venue"] == "arXiv" and candidate.get("published"):
            merged["arxiv_published"] = candidate.get("arxiv_published") or candidate["published"]
            merged["arxiv_updated"] = candidate.get("arxiv_updated") or candidate.get("updated", "")
    dated = [p for p in (preferred, alternate) if p.get("published") and p["venue"] == preferred["venue"]]
    if dated:
        source = max(dated, key=lambda p: (p.get("date_label", "").startswith("PMLR"), len(p["published"])))
        for key in ("published", "date_label", "date_url"):
            merged[key] = source.get(key, "")
    elif preferred["venue"] != alternate["venue"]:
        for key in ("published", "date_label", "date_url"):
            merged.pop(key, None)
    changes = set(preferred.get("conference_changes", ())) | set(alternate.get("conference_changes", ()))
    if changes:
        merged["conference_changes"] = sorted(changes)[-90:]
    if alternate["venue"] == preferred["venue"]:
        source_updated = max((p.get("source_updated") or "" for p in (preferred,alternate)), default="")
        if source_updated:
            merged["source_updated"] = source_updated
    dates = [p["discovered"] for p in (preferred, alternate) if p.get("discovered")]
    if dates:
        merged["discovered"] = min(dates)
    return merged


def distinct(records):
    """Join all strong identity matches, including bridges between two earlier IDs."""
    records = list(records)
    parents = {p["id"]: p["id"] for p in records}
    keys = {}

    def root(ident):
        while parents[ident] != ident:
            parents[ident] = parents[parents[ident]]
            ident = parents[ident]
        return ident

    for paper in records:
        for key in identities(paper):
            match = keys.setdefault(key, paper["id"])
            parents[root(paper["id"])] = root(match)
    groups = {}
    for paper in records:
        groups.setdefault(root(paper["id"]), []).append(paper)
    papers, aliases = {}, {}
    for group in groups.values():
        ordered = sorted(group, key=paper_quality, reverse=True)
        winner = ordered[0]
        for item in ordered[1:]:
            winner = merge_records(winner, item)
            aliases[item["id"]] = winner["id"]
        papers[winner["id"]] = winner
    return papers, aliases


def put(db, incoming):
    incoming = dict(incoming)
    incoming["arxiv"] = arxiv_id(incoming.get("arxiv"))
    incoming["doi"] = doi_key(incoming.get("doi"))
    normalized = titlekey(incoming["title"])
    found = db.execute(
        """SELECT value FROM papers WHERE id=? OR titlekey=?
        OR (?<>'' AND json_extract(value,'$.arxiv')=?)
        OR (?<>'' AND lower(json_extract(value,'$.doi'))=?)""",
        (incoming["id"], normalized, incoming["arxiv"], incoming["arxiv"], incoming["doi"], incoming["doi"])
    ).fetchall()
    current = [json.loads(row["value"]) for row in found]
    if current:
        old = max(current, key=paper_quality)
        tracked = ("venue","track","published","doi")
        before = tuple(old.get(key) or "" for key in tracked)
        incoming["id"] = old["id"]
        dated = incoming.get("published")
        if dated and old["venue"] == incoming["venue"] and (not old.get("published") or len(dated) >= len(old["published"])):
            old.update((key, incoming.get(key)) for key in ("published", "date_label", "date_url"))
        current_version = incoming.get("version","")
        if current_version:
            old["version"] = current_version
            old["arxiv_updated"] = incoming.get("arxiv_updated") or old.get("arxiv_updated", "")
        protect = old.get("evidence") or paper_quality(old) > paper_quality(incoming)
        if incoming["venue"] == "arXiv" and old["venue"] != "arXiv":
            protect = True
        if protect and old["venue"] == "arXiv" and grading(incoming)["status"] == "ranked":
            protect = False
        if old.get("featured_gnn") and incoming.get("featured_gnn"):
            protect = True
        preferred, alternate = (old, incoming) if protect else (incoming, old)
        merged = merge_records(preferred, alternate)
        merged["id"] = old["id"]
        if old.get("evidence") and old.get("pdf") and not merged.get("pdf"):
            merged["pdf"] = old["pdf"]
        if merged["venue"] in (*CORE,*EXTENDED) and before != tuple(merged.get(key) or "" for key in tracked):
            merged["conference_changes"] = sorted(set(merged.get("conference_changes", ())) | {TODAY()})[-90:]
    else:
        tag, direct = classify(incoming)
        merged = dict(incoming, tag=tag, role="精读" if direct else "跨领域",
                      discovered="" if incoming.get("featured_gnn") else TODAY())
        merged.setdefault("kind","题录筛选")
    db.execute("INSERT OR REPLACE INTO papers VALUES (?, ?, ?)", (merged["id"], titlekey(merged["title"]), dump(merged)))
    return merged


def arxiv_rss():
    address = "https://rss.arxiv.org/rss/cs.LG+cs.AI+physics.chem-ph+physics.comp-ph+cond-mat.mtrl-sci"
    rss = ET.fromstring(get_bytes(address, 12_000_000))
    channel = rss.find("channel")
    if channel is None:
        raise ValueError("arXiv RSS response has no channel")
    for item in channel.findall("item"):
        title = clean(item.findtext("title", ""))
        address = item.findtext("link", "")
        ident = arxiv_id(address)
        if not ident or not title:
            continue
        try:
            announced = parsedate_to_datetime(item.findtext("pubDate", "")).date().isoformat()
        except (TypeError, ValueError):
            announced = ""
        description = clean(item.findtext("description", ""))
        if "Abstract:" in description:
            description = description.split("Abstract:", 1)[1].strip()
        author = item.findtext("{http://purl.org/dc/elements/1.1/}creator", "")
        version_match = ARXIV.search(item.findtext("guid", ""))
        version = version_match.group() if version_match and arxiv_id(version_match.group()) == ident else ""
        yield dict(id="ax-" + ident.replace("/", "-"), title=title, venue="arXiv",
                   year=2000+int(ident[:2]) if ident[0].isdigit() else int(announced[:4] or TODAY()[:4]),
                   track="预印本", url="https://arxiv.org/abs/" + ident,
                   pdf="https://arxiv.org/pdf/" + (version or ident), arxiv=ident, version=version, announced=announced,
                   abstract=description, authors=clean(author), source_status="arXiv RSS")



def science_arxiv():
    queries = (
        '((all:"equivariant graph" OR all:"graph neural network" OR all:"message passing" OR all:"graph attention") AND (all:"interatomic potential" OR all:"force field" OR all:atomistic OR all:"conservative forces" OR all:"potential energy surface"))',
        '((ti:graph OR abs:"graph neural network" OR abs:"message passing") AND (all:oversquashing OR all:"graph rewiring" OR all:"long-range interactions" OR all:"geometric equivariance" OR all:"spherical harmonics" OR all:"higher-order interactions") AND (cat:cs.LG OR cat:cs.AI OR cat:math.MG OR cat:physics.comp-ph))',
        '(all:"interatomic potential" OR all:"atomistic force field" OR all:"surface catalysis" OR all:"transition state" OR all:"enhanced sampling" OR all:"Boltzmann generator")',
        '((all:"diffusion model" OR all:"flow matching" OR all:"normalizing flow" OR all:"inverse design") AND (all:chemistry OR all:molecular OR all:crystal OR all:materials))',
        '((all:"foundation model" OR all:"active learning" OR all:"self-driving laboratory" OR all:"property prediction" OR all:retrosynthesis OR all:"large language model") AND (all:chemistry OR all:molecular OR all:crystal OR all:materials OR all:"electronic structure"))',
        '((all:"quantum chemistry" OR all:"electronic structure" OR all:spectroscopy) AND (cat:cs.LG OR cat:physics.chem-ph OR cat:cond-mat.mtrl-sci))',
        '(all:"AI for science" OR all:AI4S OR all:"scientific machine learning" OR all:"scientific agent" OR all:"scientific reasoning" OR all:"equation discovery" OR all:"scientific multimodal")',
        '((all:"neural operator" OR all:"physics informed" OR all:"diffusion model" OR all:"foundation model") AND (cat:physics.comp-ph OR cat:physics.ao-ph OR cat:cond-mat.mtrl-sci OR cat:math.NA))',
    )
    successful = 0
    seen = set()
    for index, query in enumerate(queries):
        if index:
            time.sleep(3.2)
        try:
            entries = list(arxiv(query))
        except (OSError, ET.ParseError, ValueError) as exc:
            print(f"arXiv search {index + 1}: {exc}", flush=True)
            if isinstance(exc, HTTPError) and exc.code in (429, 503):
                break
            if successful == 0 and index >= 1:
                break
            continue
        successful += 1
        for paper in entries:
            if paper["id"] not in seen:
                seen.add(paper["id"])
                yield paper
    if successful < len(queries):
        try:
            for paper in arxiv_rss():
                if paper["id"] not in seen:
                    seen.add(paper["id"])
                    yield paper
        except (OSError, ET.ParseError, ValueError) as exc:
            print(f"arXiv RSS unavailable: {type(exc).__name__}: {exc}", flush=True)
            if not successful:
                raise ValueError("Neither arXiv Atom nor the official daily RSS was available") from exc


def extended_candidates(venue, year):
    for published_year in (year, year-1):
        try:
            entries=list(collect(venue,published_year,get_bytes))
            if entries:
                return entries
        except (OSError, ValueError, KeyError) as exc:
            print(f"{venue} {published_year}: {type(exc).__name__}", flush=True)
    raise ValueError("Conference proceedings unavailable")


def refresh():
    year = datetime.now(CN).year
    providers = {"arXiv": science_arxiv}
    providers.update({venue: lambda venue=venue: conference_candidates(venue, year) for venue in CORE})
    providers.update({venue: lambda venue=venue: extended_candidates(venue, year) for venue in EXTENDED})
    with closing(connect()) as db:
        # Review each source once per Beijing date.
        status = {row["name"]: json.loads(row["value"]) for row in db.execute("SELECT * FROM sources")}
        authors = [
            name.strip().casefold() for row in db.execute("SELECT value FROM profiles")
            for name in re.split("[,，;；]", json.loads(row["value"]).get("authors", ""))
            if name.strip()
        ]
    for name, provider in providers.items():
        last = status.get(name, {})
        schema = 4
        if last.get("schema") == schema and last.get("checked") == TODAY():
            continue
        state = {"schema": schema, "checked": TODAY(), "ok": False, "kept": last.get("kept", 0), "last_success": last.get("last_success")}
        try:
            papers = []
            used_rss = False
            for paper in provider():
                used_rss |= paper.get("source_status") == "arXiv RSS"
                _, direct = classify(paper)
                watched = any(name in paper.get("authors", "").casefold() for name in authors)
                text = (paper["title"] + " " + paper.get("abstract", "")).lower()
                matches = topics_for(paper)
                scientific = re.search(CHEMISTRY + "|" + SCIENCE, text)
                graph = gnn_track(paper)
                if direct or graph or watched or (matches and scientific):
                    paper["topics"] = matches
                    papers.append(paper)
            with closing(connect()) as db, db:
                for paper in papers:
                    put(db, paper)
            state.update(ok=True, kept=len(papers), last_success=TODAY())
            if used_rss:
                state["mode"] = "官方 RSS 补充"
        except Exception as exc:
            state["error"] = type(exc).__name__
            print(f"{name} {state['error']}: {exc}", flush=True)
        with closing(connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO sources VALUES (?, ?)", (name, dump(state)))


def evidence_section(paper):
    version = paper.get("version") or paper.get("arxiv")
    headers = r"method|architecture|approach|experiment|evaluat|benchmark|results|framework"
    if version:
        address = "https://arxiv.org/html/" + version
        try:
            document = get_bytes(address, 4_000_000).decode("utf-8", "replace")
            for section in re.finditer(r'<section\b[^>]*\bid="([^"]+)"[^>]*>\s*<h[234]\b[^>]*>(.*?)</h[234]>(.*?)(?=<section\b|</section>)', document, re.S | re.I):
                label = clean(section[2])
                if not re.search(headers, label, re.I):
                    continue
                paragraph = re.search(r"<p\b[^>]*>(.{100,}?)</p>", section[3], re.S)
                if paragraph:
                    excerpt = " ".join(clean(paragraph[1]).split()[:21])
                    return label, address + "#" + section[1], excerpt
        except (OSError, ValueError):
            pass
    if paper.get("pdf"):
        try:
            result = subprocess.run(["pdftotext", "-f", "2", "-l", "9", "-", "-"], input=get_bytes(paper["pdf"], 14_000_000), capture_output=True, timeout=20, check=True)
            pages = result.stdout.decode("utf-8", "replace").split("\f")
            for page, content in enumerate(pages, 2):
                for match in re.finditer(r"(?im)^\s*\d+(?:\.\d+)*\.?\s+([A-Z][^\n]{2,65})$", content):
                    if re.search(headers, match[1], re.I):
                        excerpt = " ".join(content[match.end():].strip().split()[:21])
                        if len(excerpt) > 35:
                            separator = "#" if "#" not in paper["pdf"] else "&"
                            return f"{match.group().strip()}（PDF 第 {page} 页）", paper["pdf"] + separator + "page=" + str(page), excerpt
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return None


PLAYBOOKS = {
    "增强采样": ("借用跨能垒采样或多初态生成，增加能谷之间的候选覆盖。", "在相同 MLIP、温度和力调用预算下，比较常规 MD 与新采样法。沿一到两个反应坐标统计覆盖和有效样本量，并用已知 DFT 路径或参考自由能剖面核验。", "平衡热力学量需要适当重加权及独立收敛检查。"),
    "生成式扩散": ("用约束生成方法提出待弛豫的三维构型。", "固定同一周期晶胞、组成与表面，比较等量扩散生成、随机和已有经验候选。统一弛豫及去重，记录有效结构比例、低能位点覆盖及耗时。", "候选可能违反周期边界或局部成键规则。用既有 DFT 判断低能候选和位点排序。"),
    "流匹配与生成流": ("将生成流用于构型候选生成，再用物理势或重加权核对。", "固定已知亚稳态和采样预算，比较多起点 MD 与生成流。记录能谷覆盖、能量分布、有效样本量和重复率。", "以独立参考分布检查能谷占比，再用作平衡性质估计。"),
    "风险校准": ("借用样本排序或置信度，确定哪些路径应交回 DFT。", "冻结势，用独立校准和测试路径对比原有、随机和新规则。在相同 DFT 回退次数下报告漏检率、覆盖率和势垒误差。", "用路径为单位评估；跨表面分布漂移时重新估计风险。"),
    "势能面诊断": ("在已有路径附近检查势能和力是否有不连续或伪极值。", "固定 MLIP，对两条留出路径各做 7–11 点键长扰动。画能量与切向力，并用已有 DFT 图像核验。", "记录假峰位置和最高能量图像误差；只给重复出现的异常补 DFT。"),
    "局域等变图": ("用同样的周期邻居表对比几何消息传递方式。", "冻结数据和单卡预算；按吸附物或路径留出。在同一截断和能量梯度力设定下比较原模型与新模块。", "同时记录力 MAE、势垒与旋转一致性，避免由随机帧切分挑选模型。"),
    "迁移微调": ("用等量标签重做微调对照，检验数据构成和模型更新策略。", "固定初始权重，比较未微调、同预算随机采样和新策略微调。留出一种吸附物及两条路径。", "报告力 MAE、势垒误差与 GPU 小时，再决定是否扩展数据。"),
    "过渡态搜索": ("把方法用作现有 DFT 路径计算的候选结构生成器。", "指定两条已收敛的 DFT 路径，比较原流程和新方法提议加 DFT 精修，固定端点和收敛准则。", "核验驻点身份及反应方向，统计 DFT 力调用和势垒差。"),
    "跨域基准": ("借用任务定义或切分方式建立表面 MLIP 对照。", "固定现有势和另一个公开势，在按吸附物与路径成组的 DFT 留出集对比。", "按体系报告能量、力、势垒及推理耗时，留存坏样本。"),
}
PLAYBOOKS["高体阶表示"] = PLAYBOOKS["局域等变图"]


def enrich(paper):
    section = evidence_section(paper)
    if not section or paper["tag"] not in PLAYBOOKS:
        return None
    place, address, excerpt = section
    transfer, experiment, caveat = PLAYBOOKS[paper["tag"]]
    related_by_tag = {"风险校准": ["risk", "hetcat"], "局域等变图": ["egnn", "equiformer"],
                      "过渡态搜索": ["ts", "hetcat"], "势能面诊断": ["bsct", "hetcat"],
                      "增强采样": ["skmd","regflow"], "生成式扩散": ["diffcsp","oareact"], "流匹配与生成流": ["regflow","skmd"],
                      "高体阶表示": ["mace", "equiformer"], "迁移微调": ["fine", "hetcat"]}
    result = dict(paper, kind="自动定位 · 待校读", place=place, evidence=address, excerpt=excerpt,
                  fact="阅读原文摘要与下方段落，确认这一方法的设置及对照。",
                  transfer=transfer, experiment=experiment, caveat=caveat,
                  decision="先在当前的表面体系做分组留出验证，再决定是否增加计算。",
                  related=related_by_tag.get(paper["tag"], ["oc20", "hetcat"]))
    with closing(connect()) as db, db:
        db.execute("UPDATE papers SET value=? WHERE id=?", (dump(result), paper["id"]))
    return result


def catalog(db):
    return [json.loads(row["value"]) for row in db.execute("SELECT value FROM papers")]


def allowed(paper, profile):
    venue = paper["venue"]
    if venue in VENUES and venue not in profile["venues"]:
        return False
    return paper["track"] != "预印本" or "arXiv" in profile["venues"]


def score(paper, profile, muted, seen):
    text = (paper["title"] + " " + paper.get("abstract", "")).lower()
    direct = bool(re.search(DIRECT, text)) or gnn_track(paper) == "potential"
    niche = bool(re.search(SURFACE, text))
    chemistry = bool(re.search(CHEMISTRY, text))
    tag = paper["tag"]
    authored = paper.get("kind") == "已校读"
    authors = [a.strip().lower() for a in re.split("[,，;；]", profile["authors"]) if a.strip()]
    author = any(a in paper.get("authors", "").lower() for a in authors)
    profile_words = set(re.findall(r"[a-zA-Z][a-zA-Z0-9-]{2,}", (profile["problem"] + " " + profile["methods"]).lower()))
    personal = author or any(word in text for word in profile_words)
    recency = 0
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", paper.get("updated", "")):
        recency = max(0, 21 - (date.fromisoformat(TODAY()) - date.fromisoformat(paper["updated"])).days) / 8
    points = [min(5, 2 + int(direct or chemistry) + int(niche) + int(personal)),
              4 if tag in PLAYBOOKS else 2,
              5 if authored and paper["track"] == "主会" else 4 if authored else 3,
              5 if tag in {"势能面诊断", "风险校准", "跨域基准"} else 3]
    total = sum(weight * point for weight, point in zip(profile["weights"], points))
    total += {"potential": 2.0, "transfer": 0.8}.get(gnn_track(paper), 0)
    return points, total + recency + 7 * author - 14 * (tag in muted) - 100 * (paper["id"] in seen)


def edition(profile_id, day=None, create=True):
    day = day or TODAY()
    with closing(connect()) as db:
        row = db.execute("SELECT ids FROM editions WHERE profile=? AND day=?", (profile_id, day)).fetchone()
        if row or not create:
            return json.loads(row["ids"]) if row else []
        profile = json.loads(db.execute("SELECT value FROM profiles WHERE id=?", (profile_id,)).fetchone()[0])
        # The public edition uses all tracked venues, including newly added ones.
        profile["venues"] = list(VENUES)
        seen = {paper for row in db.execute("SELECT ids FROM editions WHERE profile=? AND day>=? AND day<?",
            (profile_id, (date.fromisoformat(day) - timedelta(days=6)).isoformat(), day)) for paper in json.loads(row[0])}
        muted = {row[0] for row in db.execute("SELECT tag FROM feedback WHERE profile=?", (profile_id,))}
        canonical, aliases = distinct(catalog(db))
        seen = {aliases.get(ident, ident) for ident in seen}
        available = [paper for paper in canonical.values() if allowed(paper, profile)]
    ranked = sorted(available, key=lambda p: (-score(p, profile, muted, seen)[1], p["id"]))
    shortlist = [paper for paper in ranked if paper.get("evidence")]
    attempts = 0
    for paper in ranked:
        if paper.get("evidence") or paper["id"] in seen or paper["tag"] not in PLAYBOOKS or not (paper.get("abstract") or paper.get("pdf")):
            continue
        if attempts == 3:
            break
        attempts += 1
        result = enrich(paper)
        if result:
            shortlist.append(result)
    shortlist.sort(key=lambda p: (-score(p, profile, muted, seen)[1], p["id"]))
    picks = []
    for role in ROLES:
        remaining = [p for p in shortlist if p["id"] not in picks]
        match = next((p for p in remaining if p["role"] == role and p["id"] not in seen), None)
        if not match:
            match = next((p for p in remaining if p["id"] not in seen), None)
        if not match and remaining:
            match = remaining[0]
        if match:
            picks.append(match["id"])
    if not picks:
        return []
    with closing(connect()) as db, db:
        db.execute("INSERT OR IGNORE INTO editions VALUES (?, ?, ?)", (day, profile_id, dump(picks)))
        return json.loads(db.execute("SELECT ids FROM editions WHERE day=? AND profile=?", (day, profile_id)).fetchone()[0])
