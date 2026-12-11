"""Public paper relevance and conference update dates."""
import re
from datetime import date

from gnn import gnn_track
from topics import topics_for

SURFACE = r"heterogeneous cataly|catalytic surface|surface cataly|surface reaction|adsorba|adsorption site|chemisorption|\boc20\b|\boc22\b"
TARGET = r"interatomic potent|potential energy surface|\bmlips?\b|\bmlffs?\b|force field|atomic forces|atomistic dynamics"
DOMAIN = r"atomistic|periodic material|crystal|molecul|chemical|materials"
METRICS = r"force (?:mae|error|accuracy)|energy conservation|reaction barri|transition state|nudged elastic|distribution shift|out.of.distribution|equivarianc|smoothness|energy.and.forces"
BENCHMARK = r"benchmark|validat|ablation|dataset|simulation|experiments?"
NEARBY_METHODS = {"增强采样", "流匹配与生成流", "主动学习与不确定性", "反应路径与催化",
                  "生成式扩散", "多尺度模拟与自由能", "物理约束与神经算子"}


def relevance(paper):
    abstract = paper.get("abstract", "")
    text = " ".join((paper["title"], abstract)).lower()
    track = gnn_track(paper)
    labels = set(topics_for(paper))
    points = 1
    reasons = []
    if re.search(SURFACE, text):
        points += 4
        reasons.append("涉及催化表面、吸附或异相催化")
    elif track == "potential" or re.search(TARGET, text):
        points += 3
        reasons.append("直接研究原子势、原子力或势能面")
    elif re.search(DOMAIN, text):
        points += 2
        reasons.append("研究材料、分子或化学体系")
    if track:
        points += 3
        reasons.append("有可对照的原子势架构或可迁移图方法")
    elif labels & NEARBY_METHODS:
        points += 2
        reasons.append("涉及相关的采样、生成、反应路径或不确定性方法")
    elif re.search(TARGET, text):
        points += 1
        reasons.append("可作为原子势训练或评测的对照")
    if re.search(METRICS, text):
        points += 2
        reasons.append("触及力误差、势垒、能量一致性或留出泛化等指标")
    elif re.search(BENCHMARK, text):
        points += 1
        reasons.append("包含可查的基准、验证或实验线索")
    return {"value":min(10,points), "reasons":reasons or ["未识别到与当前课题直接相关的线索"],
            "basis":"题名、摘要和主题" if abstract else "题名和主题"}


def update_events(paper):
    events = {}

    def add(value, label):
        if not value or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            return
        try:
            date.fromisoformat(value)
        except ValueError:
            return
        events.setdefault(value, []).append(label)

    add(paper.get("discovered"), "本站新收录")
    add(paper.get("published"), "来源上线")
    if paper.get("source_updated") != paper.get("published"):
        add(paper.get("source_updated"), "来源题录更新")
    for day in paper.get("conference_changes", ()):
        if day != paper.get("discovered"):
            add(day, "本站检出更新")
    return [{"day":day, "labels":events[day]} for day in sorted(events, reverse=True)]
