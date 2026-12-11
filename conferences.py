
"""Conference proceedings adapters and CCF 2026 classification."""
import html
import json
import re
import urllib.parse as url

from publication import anthology_date, crossref_date, proceedings_date

CCF_HOME = "https://www.ccf.org.cn/Academic_Evaluation/By_category/"
CCF_FINAL = "https://kyc.lsu.edu.cn/_upload/article/files/20/77/2cbaa3754eb9aff9ed74cafed8ff/23a8de02-594c-445f-b084-69b0193c05b3.pdf"
CORE = ("ICLR", "ICML", "NeurIPS")
EXTENDED = ("AAAI", "ACL", "CVPR", "IJCAI", "EMNLP", "UAI", "AISTATS")
RANKS = {
    "ICLR": ("A",57), "ICML": ("A",57), "NeurIPS": ("A",57),
    "AAAI": ("A",57), "ACL": ("A",57), "CVPR": ("A",57),
    "IJCAI": ("B",58), "EMNLP": ("B",58), "UAI": ("B",58),
    "AISTATS": ("C",59),
}
ABBR_PMLR = {"UAI": ("uai", {"2026":337,"2025":286}), "AISTATS": ("aistats", {"2026":300,"2025":258})}


def source_url(venue, year):
    if venue in CORE:
        return f"https://{venue.lower()}.cc/Downloads/{year}"
    if venue in ("ACL","EMNLP"):
        return f"https://aclanthology.org/events/{venue.lower()}-{year}/"
    if venue == "AAAI":
        return "https://ojs.aaai.org/index.php/AAAI/issue/archive"
    if venue == "CVPR":
        return f"https://openaccess.thecvf.com/CVPR{year}?day=all"
    if venue == "IJCAI":
        return f"https://ijcai.org/proceedings/{year}/"
    if venue in ABBR_PMLR:
        ident = ABBR_PMLR[venue][1].get(str(year))
        return f"https://proceedings.mlr.press/v{ident}/" if ident else "https://proceedings.mlr.press/"
    return "https://info.arxiv.org/help/api/index.html"


def grading(paper):
    venue = paper["venue"]
    if venue not in RANKS:
        status = "preprint" if paper["track"] == "预印本" else "unranked"
        return {"status":status}
    mark, page = RANKS[venue]
    track = paper.get("track","")
    if re.search(r"Workshop|Findings|短文|演示|行业|专题|Survey|Demo", track, re.I):
        status = "excluded"
    elif track in {"主会","主会长文"}:
        status = "ranked"
    else:
        status = "venue"
    return {"status":status,"grade":mark,"edition":"CCF 2026 第七版","url":CCF_FINAL+f"#page={page}"}


def clean(raw):
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", raw or "")).split())


def make(venue,year,key,title,landing,pdf="",track="主会",abstract="",authors="",doi=""):
    return dict(id=venue.lower()+"-"+key,title=clean(title),venue=venue,year=year,track=track,
                url=landing,pdf=pdf,arxiv="",abstract=clean(abstract)[:3500],authors=clean(authors),doi=doi)


def anthology(venue,year,load):
    tracks = ("acl-long","acl-short","findings-acl") if venue=="ACL" else ("emnlp-main","findings-emnlp")
    labels = {"acl-long":"主会长文","acl-short":"主会短文","findings-acl":"Findings",
              "emnlp-main":"主会 · 篇幅待核实","findings-emnlp":"Findings"}
    base = "https://aclanthology.org"
    for track in tracks:
        volume=f"{year}.{track}"
        try:
            document=load(f"{base}/volumes/{volume}/",24_000_000).decode("utf8","replace")
        except OSError:
            if track==tracks[0]:
                raise
            continue
        publication = anthology_date(document, year, f"{base}/volumes/{volume}/")
        pattern=(r'<a\b[^>]*\bhref\s*=\s*["\']?(?:https://aclanthology\.org)?/('+
                 re.escape(volume)+r'\.(\d+))/?(?:["\']|(?=\s|>))[^>]*>(.*?)</a>')
        matches=list(re.finditer(pattern,document,re.I|re.S))
        for i,match in enumerate(matches):
            ident,number,title=match.groups()
            title=re.sub(r"</?span\b[^>]*>","",title,flags=re.I)
            if number=="0" or not clean(title):
                continue
            endpoint=matches[i+1].start() if i+1<len(matches) else match.end()+4000
            nearby=document[match.end():min(endpoint,match.end()+5500)]
            abstract=re.search(r'<div\b[^>]*\bid=["\'][^"\']+["\'][^>]*>\s*(?:<[^>]+>\s*)*(<p\b.*?)</div>',nearby,re.S)
            if not abstract:
                abstract=re.search(r"<p(?:\s[^>]*)?>(.{100,}?)</p>",nearby,re.S)
            yield dict(make(venue,year,ident,title,f"{base}/{ident}/",f"{base}/{ident}.pdf",
                            labels[track],abstract[1] if abstract else ""), **publication)


def cvpr(year,load):
    base="https://openaccess.thecvf.com"
    document=load(f"{base}/CVPR{year}?day=all",24_000_000).decode("utf8","replace")
    pattern=rf'<dt[^>]*class="ptitle"[^>]*>.*?<a href="(/content/CVPR{year}/html/[^"]+\.html)"[^>]*>(.*?)</a></dt>(.*?)(?=<dt|$)'
    for m in re.finditer(pattern,document,re.S|re.I):
        article,title,rest=m.groups()
        pdf=article.replace("/html/","/papers/").removesuffix(".html")+".pdf"
        names=re.findall(r'name="query_author"\s+value="([^"]+)"',rest)
        yield make("CVPR",year,article.rsplit("/",1)[-1][:-5],title,base+article,base+pdf,authors="; ".join(names))


def ijcai(year,load):
    base="https://ijcai.org"
    document=load(f"{base}/proceedings/{year}/",16_000_000).decode("utf8","replace")
    for block in re.split(r'<div class="section"[^>]*>',document)[1:]:
        group=re.search(r'<div class="section_title">\s*<h3>(.*?)</h3>',block,re.S)
        if not group:
            continue
        track="主会" if clean(group[1])=="Main Track" else "专题 · "+clean(group[1])
        for entry in re.split(r'<div class="paper_wrapper\b',block)[1:]:
            title=re.search(r'<a class="title" href="([^"]+)">(.*?)</a>',entry,re.S)
            if not title:
                continue
            ident=title[1].rstrip("/").rsplit("/",1)[-1]
            download=re.search(r'href="([^"]+\.pdf)"',entry)
            doi=f"10.24963/ijcai.{year}/{ident}"
            yield make("IJCAI",year,ident,title[2],url.urljoin(base,title[1]),
                       url.urljoin(base,download[1]) if download else "",track,doi=doi)


def dedicated_pmlr(venue,year,load):
    path=source_url(venue,year)
    if "v" + str(ABBR_PMLR[venue][1].get(str(year),"none")) not in path:
        index=load("https://proceedings.mlr.press/",4_000_000).decode("utf8","replace")
        label=ABBR_PMLR[venue][0]
        match=re.search(r'href="([^"]+/v\d+/)"[^>]*>[^<]*Proceedings of '+label+" "+str(year),index,re.I)
        if not match:
            raise ValueError("当年 PMLR 论文集尚未收录")
        path=match[1]
    document=load(path,16_000_000).decode("utf8","replace")
    publication = proceedings_date(document, path)
    for block in document.split('<div class="paper">')[1:]:
        title=re.search(r'<p class="title">(.*?)</p>',block,re.S)
        article=re.search(r'href="([^"]+\.html)"[^>]*>[^<]*abs',block,re.I)
        pdf=re.search(r'href="(https://[^"]+\.pdf)"',block)
        authors=re.search(r'<span class="authors">(.*?)</span>',block,re.S)
        if title and article:
            ident=article[1].rsplit("/",1)[-1][:-5]
            yield dict(make(venue,year,ident,title[1],url.urljoin(path,article[1]),
                            pdf[1] if pdf else "",authors=authors[1] if authors else ""), **publication)


def aaai(year,load):
    query="https://api.crossref.org/journals/2374-3468/works?"
    seen=set()
    for term in ("molecular catalyst materials chemistry","scientific discovery physics scientific computing","climate weather microscopy quantum"):
        request=url.urlencode({"rows":28,"query.bibliographic":term,
                              "filter":f"from-pub-date:{year}-01-01,until-pub-date:{year}-12-31"})
        payload=json.loads(load(query+request,7_000_000))
        for item in payload["message"]["items"]:
            doi=item.get("DOI","")
            if not re.fullmatch(r"10\.1609/aaai\.v\d+i\d+\.\d+",doi) or doi in seen or not item.get("title"):
                continue
            seen.add(doi)
            ident=doi.rsplit(".",1)[-1]
            landing=f"https://ojs.aaai.org/index.php/AAAI/article/view/{ident}"
            pdf=next((value.get("URL","") for value in item.get("link",[]) if "/article/download/" in value.get("URL","")), "")
            authors="; ".join(f"{a.get('given','')} {a.get('family','')}" for a in item.get("author",[]))
            publication = crossref_date(item)
            if publication:
                publication["date_url"] = "https://doi.org/" + doi
            institutions = list(dict.fromkeys(clean(aff.get("name", ""))
                for author in item.get("author", []) for aff in author.get("affiliation", []) if aff.get("name")))
            yield dict(make("AAAI",year,ident,item["title"][0],landing,pdf,"论文集 · 轨道待核实",item.get("abstract",""),authors,doi),
                       author_institutions=institutions[:16], **publication)


def collect(venue,year,load):
    if venue in ("ACL","EMNLP"):
        return anthology(venue,year,load)
    if venue=="CVPR":
        return cvpr(year,load)
    if venue=="IJCAI":
        return ijcai(year,load)
    if venue=="AAAI":
        return aaai(year,load)
    return dedicated_pmlr(venue,year,load)
