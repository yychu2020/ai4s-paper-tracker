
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
from conferences import CCF_HOME, RANKS, grading, source_url
from topics import TOPIC_RULES, topics_for

ROOT = Path(__file__).resolve().parent
OPEN_DOMAINS = {
    "arxiv.org", "openreview.net", "proceedings.mlr.press", "proceedings.iclr.cc",
    "proceedings.neurips.cc", "iclr.cc", "icml.cc", "neurips.cc", "raw.githubusercontent.com", "www.nature.com",
    "aclanthology.org", "openaccess.thecvf.com", "ojs.aaai.org", "ijcai.org", "www.ijcai.org",
}
TEXT_FIELDS = (
    "id", "zh", "title", "venue", "year", "track", "tag", "role", "authors", "place",
    "kind", "fact", "transfer", "caveat", "experiment", "decision", "discovered",
    "published", "updated", "related", "doi",
)
LINK_FIELDS = ("url", "pdf", "evidence")
FIRST_IDS = ("bsct", "skmd", "diffcsp")
ARCHIVE_DAYS = 90


def permitted(link):
    parsed = urlsplit(link or "")
    return link if parsed.scheme == "https" and parsed.hostname in OPEN_DOMAINS else ""


def public_record(paper):
    result = {key: paper[key] for key in TEXT_FIELDS if key in paper}
    result.update({key: permitted(paper.get(key)) for key in LINK_FIELDS})
    result["arxiv"] = tracker.arxiv_id(paper.get("arxiv"))
    result["topics"] = topics_for(paper)
    note = paper.get("ai")
    if note:
        result["ai"] = {k: note[k] for k in ("model", "date", "basis", "method", "transfer", "validation", "limits")}
        result["ai"]["sources"] = [dict(label=item["label"], url=permitted(item["url"])) for item in note["sources"] if permitted(item["url"])]
    result["ccf"] = grading(paper)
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
        raw_papers = {p["id"]: p for p in tracker.catalog(db)}
        statuses = {}
        for row in db.execute("SELECT name,value FROM sources"):
            if row["name"] not in tracker.VENUES:
                continue
            value = json.loads(row["value"])
            statuses[row["name"]] = {key: value.get(key) for key in ("ok", "kept", "checked", "last_success")}

    if len(editions.get(today, ())) != 3 or len(set(editions[today])) != 3:
        raise ValueError("Today's edition must contain three different papers.")
    current_cards = [raw_papers[key] for key in editions[today]]
    for filename in sorted((ROOT / "history").glob("????-??-??.json"), reverse=True):
        if filename.stem < cutoff:
            break
        for item in json.loads(filename.read_text(encoding="utf-8")).get("cards", []):
            if item.get("ai") and item["id"] in raw_papers:
                raw_papers[item["id"]].setdefault("ai", item["ai"])
    notes = add_daily_notes(current_cards) if not offline else {}
    for key, note in notes.items():
        raw_papers[key]["ai"] = note
    cards = {p["id"]: public_record(p) for p in raw_papers.values() if p.get("evidence")}
    for count, ids in enumerate(editions.values()):
        if any(not cards[key].get("evidence") or not cards[key].get("experiment") for key in ids):
            raise ValueError(f"Edition {count + 1} is missing public evidence or an experiment.")
    # Public static exports take only allowlisted bibliographic and editorial fields.
    ordered = sorted(raw_papers.values(),
        key=lambda p: (p.get("updated",""),p.get("discovered",""),p.get("year",0),p["id"]), reverse=True)
    by_venue = {name: [] for name in tracker.VENUES}
    for paper in ordered:
        name = paper["venue"]
        if name not in by_venue or len(by_venue[name]) >= (240 if name == "arXiv" else 85):
            continue
        if paper.get("discovered","") >= cutoff and permitted(paper.get("url")):
            by_venue[name].append(public_record(paper))
    recent_topics=[paper for group in by_venue.values() for paper in group]
    venue_info = {name: {"url":source_url(name,int(today[:4])),
                        "grade":RANKS[name][0] if name in RANKS else "",
                        "ccf":grading({"venue":name,"track":"主会"}).get("url",""),
                        "total":len(by_venue[name])} for name in tracker.VENUES}
    feed = {
        "today":today, "editions":editions, "cards":cards, "sources":statuses, "catalog":recent_topics,
        "topics":list(TOPIC_RULES), "venues":venue_info, "ccfHome":CCF_HOME,
    }
    output.mkdir(parents=True, exist_ok=True)
    for name in ("index.html", "reader.js", "reader.css", "library.js"):
        shutil.copyfile(ROOT / "site" / name, output / name)
    (output / "digest.json").write_text(json.dumps(feed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (output / ".nojekyll").touch()
    if record_history:
        save_history(today, [cards[key] for key in editions[today]])
    print(f"Built {today}: {len(editions[today])} picks, {len(editions)} editions, {len(cards)} reading cards.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--record-history", action="store_true")
    args = parser.parse_args()
    build(args.output, args.offline, args.record_history)
