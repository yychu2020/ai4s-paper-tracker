
"""Build a public, static reading edition from bibliographic sources."""
import argparse
import json
import shutil
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlsplit

import tracker
from analysis import add_daily_notes
from affiliations import cached_affiliations
from paper_metadata import relevance, update_events
from conferences import CCF_HOME, RANKS, grading, source_url
from gnn import GNN_TRACKS, gnn_signals, gnn_track
from qa_documents import build_qa
from pdf_archive import archive, archived_paper
from titles import add_titles
from topics import TOPIC_RULES, topics_for

ROOT = Path(__file__).resolve().parent
OPEN_DOMAINS = {
    "arxiv.org", "openreview.net", "proceedings.mlr.press", "proceedings.iclr.cc",
    "proceedings.neurips.cc", "iclr.cc", "icml.cc", "neurips.cc", "raw.githubusercontent.com", "www.nature.com",
    "aclanthology.org", "doi.org", "openaccess.thecvf.com", "ojs.aaai.org", "ijcai.org", "www.ijcai.org",
}
TEXT_FIELDS = (
    "id", "zh", "title", "venue", "year", "track", "tag", "role", "authors", "place",
    "kind", "fact", "transfer", "caveat", "experiment", "decision", "discovered",
    "published", "date_label", "updated", "announced", "version", "arxiv_published", "arxiv_updated", "related", "doi", "zh_source",
)
LINK_FIELDS = ("url", "pdf", "evidence", "date_url")
FIRST_IDS = ("bsct", "skmd", "diffcsp")
ARCHIVE_DAYS = 90


def permitted(link):
    parsed = urlsplit(link or "")
    return link if parsed.scheme == "https" and parsed.hostname in OPEN_DOMAINS else ""


def public_record(paper, manifest, affiliations):
    result = {key: paper[key] for key in TEXT_FIELDS if key in paper}
    result.update({key: permitted(paper.get(key)) for key in LINK_FIELDS})
    result["arxiv"] = tracker.arxiv_id(paper.get("arxiv"))
    result["topics"] = topics_for(paper)
    result["relevance"] = relevance(paper)
    result["affiliation"] = affiliations.get(paper["id"], {"status":"pending"})
    if paper.get("venue") in RANKS:
        result["updates"] = update_events(paper)
    result["gnn_track"] = gnn_track(paper)
    if result["gnn_track"]:
        result["gnn_signals"] = gnn_signals(paper)
    if paper.get("featured_gnn"):
        result["featured_gnn"] = True
    note = paper.get("ai")
    if note:
        result["ai"] = {k: note[k] for k in ("model", "date", "basis", "method", "transfer", "validation", "limits")}
        result["ai"]["sources"] = [dict(label=item["label"], url=permitted(item["url"])) for item in note["sources"] if permitted(item["url"])]
    result["ccf"] = grading(paper)
    if archived := archived_paper(paper, manifest):
        result["archive"] = archived
    return result


def restore_history(db, cutoff):
    for filename in sorted((ROOT / "history").glob("????-??-??.json")):
        if filename.stem < cutoff:
            continue
        issue = json.loads(filename.read_text(encoding="utf-8"))
        if len(issue["cards"]) != 3:
            continue
        for paper in issue["cards"]:
            db.execute(
                "INSERT OR IGNORE INTO papers VALUES (?,?,?)",
                (paper["id"], tracker.titlekey(paper["title"]), tracker.dump(paper)),
            )
        db.execute("INSERT OR IGNORE INTO editions VALUES (?, 'pilot', ?)",
                   (filename.stem, tracker.dump([p["id"] for p in issue["cards"]])))


def save_history(today, cards):
    folder = ROOT / "history"
    folder.mkdir(exist_ok=True)
    snapshot = {"day": today, "cards": cards}
    (folder / (today + ".json")).write_text(
        json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def build(output, offline, record_history=False):
    tracker.init()
    today = tracker.TODAY()
    cutoff = (date.fromisoformat(today) - timedelta(days=ARCHIVE_DAYS - 1)).isoformat()
    with closing(tracker.connect()) as db, db:
        restore_history(db, cutoff)
        previous = db.execute("SELECT 1 FROM editions WHERE profile='pilot' LIMIT 1").fetchone()
        if not previous:
            papers = {p["id"]: p for p in tracker.catalog(db)}
            if set(FIRST_IDS) <= papers.keys():
                db.execute("INSERT OR REPLACE INTO editions VALUES (?, 'pilot', ?)", (today, tracker.dump(FIRST_IDS)))

    if not offline:
        tracker.refresh()
    tracker.edition("pilot", today)

    with closing(tracker.connect()) as db:
        editions = {
            row["day"]: json.loads(row["ids"]) for row in db.execute(
                "SELECT day,ids FROM editions WHERE profile='pilot' AND day>=? ORDER BY day DESC", (cutoff,)
            )
        }
        raw_papers, aliases = tracker.distinct(tracker.catalog(db))
        statuses = {}
        for row in db.execute("SELECT name,value FROM sources"):
            if row["name"] not in tracker.VENUES:
                continue
            value = json.loads(row["value"])
            statuses[row["name"]] = {key: value.get(key) for key in ("ok", "kept", "checked", "last_success", "mode")}


    for day, ids in editions.items():
        canonical = list(dict.fromkeys(aliases.get(ident, ident) for ident in ids))
        if len(canonical) < 3 and day == today:
            canonical.extend(p["id"] for p in list(raw_papers.values())
                             if p.get("evidence") and p["id"] not in canonical)
        editions[day] = canonical[:3]
    if len(editions.get(today, ())) != 3:
        raise ValueError("Today's edition must contain three different papers.")
    current_cards = [raw_papers[key] for key in editions[today]]
    if not offline:
        tracker.backfill_publication(raw_papers.values())
    for filename in sorted((ROOT / "history").glob("????-??-??.json"), reverse=True):
        if filename.stem < cutoff:
            break
        for item in json.loads(filename.read_text(encoding="utf-8")).get("cards", []):
            ident = aliases.get(item["id"], item["id"])
            if item.get("ai") and ident in raw_papers:
                raw_papers[ident].setdefault("ai", item["ai"])
    notes = add_daily_notes(current_cards) if not offline else {}
    for key, note in notes.items():
        raw_papers[key]["ai"] = note
    ordered = sorted(raw_papers.values(), key=lambda p: (
        max(p.get("source_updated") or "", p.get("updated") or "", p.get("published") or "",
            p.get("announced") or "", *(p.get("conference_changes", []) or [""])),
        p.get("discovered", ""), p.get("year",0), p["id"]), reverse=True)
    by_venue = {name: [] for name in tracker.VENUES}
    for paper in ordered:
        name = paper["venue"]
        if name not in by_venue or len(by_venue[name]) >= (240 if name == "arXiv" else 85):
            continue
        if paper.get("discovered","") >= cutoff and permitted(paper.get("url")):
            by_venue[name].append(paper)
    grouped = {paper["id"] for group in by_venue.values() for paper in group}
    for venue, group in by_venue.items():
        reserve = {name: 0 for name in GNN_TRACKS}
        for paper in ordered:
            if paper["venue"] != venue or paper["id"] in grouped or not permitted(paper.get("url")):
                continue
            track = gnn_track(paper)
            if paper.get("featured_gnn") or (
                track and reserve[track] < 35 and paper.get("discovered","") >= cutoff
            ):
                group.append(paper)
                grouped.add(paper["id"])
                if track and not paper.get("featured_gnn"):
                    reserve[track] += 1
    add_titles(by_venue, current_cards, offline)
    recent = [p for group in by_venue.values() for p in group]
    priority = current_cards + [p for p in raw_papers.values()
                                if p.get("kind") == "已校读" or p.get("featured_gnn")]
    for index in range(max(map(len, by_venue.values()))):
        priority.extend(group[index] for group in by_venue.values() if index < len(group))
    manifest = archive(priority, today, online=not offline and record_history)
    affiliation_pool = {p["id"]: p for p in recent}
    affiliation_pool.update((p["id"],p) for p in raw_papers.values() if p.get("evidence"))
    affiliation_priority = current_cards + sorted(affiliation_pool.values(), key=lambda p: (
        p.get("venue") in RANKS, relevance(p)["value"], p.get("discovered") or ""
    ), reverse=True)
    for day, selection in list(editions.items())[:7]:
        if day != today:
            affiliation_priority.extend(raw_papers[ident] for ident in selection if ident in raw_papers)
    daily_ids = {ident for selection in list(editions.values())[:7] for ident in selection}
    affiliations = cached_affiliations(affiliation_priority, online=not offline, priority_ids=daily_ids)
    cards = {p["id"]: public_record(p, manifest, affiliations) for p in raw_papers.values() if p.get("evidence")}
    for day, ids in editions.items():
        if any(not cards[key].get("evidence") or not cards[key].get("experiment") for key in ids):
            raise ValueError(f"Edition {day} is missing public evidence or an experiment.")
    recent_topics = [public_record(p, manifest, affiliations) for p in recent]
    venue_info = {name: {"url":source_url(name,int(today[:4])),
                        "grade":RANKS[name][0] if name in RANKS else "",
                        "ccf":grading({"venue":name,"track":"主会"}).get("url",""),
                        "total":len(by_venue[name])} for name in tracker.VENUES}
    feed = {
        "today":today, "editions":editions, "cards":cards, "sources":statuses, "catalog":recent_topics,
        "topics":[*TOPIC_RULES, *GNN_TRACKS.values()], "venues":venue_info, "ccfHome":CCF_HOME,
        "aliases": aliases, "archiveCount": len(manifest), "collectionDays": ARCHIVE_DAYS,
    }
    output.mkdir(parents=True, exist_ok=True)
    for name in ("index.html", "reader.js", "reader.css", "library.js", "collection.js", "wechat.js",
                 "chat.js", "chat-evidence.js", "chat.css", "paper-affiliation.js"):
        shutil.copyfile(ROOT / "site" / name, output / name)
    pdfjs = ROOT / "node_modules" / "pdfjs-dist"
    pdf_vendor = output / "vendor" / "pdfjs"
    if pdfjs.is_dir():
        pdf_vendor.mkdir(parents=True, exist_ok=True)
        for name in ("pdf.min.mjs", "pdf.worker.min.mjs"):
            shutil.copyfile(pdfjs / "legacy" / "build" / name, pdf_vendor / name)
        shutil.copyfile(pdfjs / "LICENSE", pdf_vendor / "LICENSE")
        for name in ("cmaps", "standard_fonts", "wasm"):
            if (pdfjs / name).is_dir():
                shutil.copytree(pdfjs / name, pdf_vendor / name, dirs_exist_ok=True)
    elif not offline:
        raise FileNotFoundError("Run npm ci before the public build to install PDF.js.")
    feed["qaDocuments"] = build_qa(output, {**cards, **{p["id"]: p for p in recent_topics}}, raw_papers, offline)
    (output / "digest.json").write_text(json.dumps(feed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (output / ".nojekyll").touch()
    if record_history:
        save_history(today, [cards[key] for key in editions[today]])
    print(f"Built {today}: {len(editions[today])} picks, {len(editions)} editions, {len(cards)} reading cards, {feed['qaDocuments']} exact-version PDF indexes.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--record-history", action="store_true")
    args = parser.parse_args()
    build(args.output, args.offline, args.record_history)
