"""Keep source-reported publication precision and distinguish online versions."""
import html
import re
from datetime import date

MONTHS = ("January", "February", "March", "April", "May", "June", "July",
          "August", "September", "October", "November", "December")


def parts_date(parts):
    try:
        year, *rest = parts
        month, day = (rest + [1, 1])[:2]
        value = date(year, month, day).isoformat()
        return value[: (4, 7, 10)[min(2, len(rest))]]
    except (ValueError, TypeError, OverflowError):
        return ""


def crossref_date(item):
    for key, label in (("published-online", "Crossref 在线发表"),
                       ("published", "Crossref 发表记录")):
        parts = (item.get(key) or {}).get("date-parts", [[]])[0]
        if value := parts_date(parts):
            return {"published": value, "date_label": label}
    return {}


def proceedings_date(document, address):
    text = " ".join(html.unescape(re.sub(r"<[^>]+>", " ", document[:140_000])).split())
    date_match = re.search(r"Published as Volume \d+ by the Proceedings of Machine Learning Research on (\d{1,2}) ([A-Za-z]+) (\d{4})", text)
    if date_match and date_match[2] in MONTHS:
        value = parts_date([int(date_match[3]), MONTHS.index(date_match[2]) + 1, int(date_match[1])])
        return {"published": value, "date_label": "PMLR 论文集上线", "date_url": address}
    return {}


def anthology_date(document, year, address):
    header = document.partition('id="volume"')[2][:25000] or document[:24000]
    fields = re.search(
        r"<dt>Month:</dt>\s*<dd>([A-Za-z]+)</dd>\s*<dt>Year:</dt>\s*<dd>(\d{4})</dd>",
        header, re.I,
    )
    if fields and fields[1].title() in MONTHS and int(fields[2]) == year:
        value = parts_date([year, MONTHS.index(fields[1].title()) + 1])
        return {"published": value, "date_label": "ACL Anthology 论文集日期", "date_url": address}
    for node in re.findall(r"<(?:dd|p|span)\b[^>]*>([^<>]{2,44})</(?:dd|p|span)>", header):
        value = html.unescape(node).strip()
        match = re.fullmatch(r"(" + "|".join(MONTHS) + r")\s+" + str(year), value, re.I)
        if match:
            return {"published": parts_date([year, MONTHS.index(match[1].title()) + 1]),
                    "date_label": "ACL Anthology 论文集日期", "date_url": address}
    return {}
