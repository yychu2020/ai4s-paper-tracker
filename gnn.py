"""Identify MLIP graph architectures and graph methods worth testing on them."""
import re

GNN_TRACKS = {"potential": "GNN · 原子间势", "transfer": "GNN · 可迁移图方法"}
POTENTIAL = r"\b(?:mlips?|mlffs?)\b|interatomic potent|atomistic potent|(?:atomistic|molecular|equivariant|machine.learn(?:ing|ed)|neural) force.field|potential energy surface|energy.and.forces|conservative forces"
STRUCTURE = r"atomistic|interatomic|molecul|crystal|atomic|potential energy|force.field|point.cloud|3D geometr|3D structur"
GRAPH = r"\bgnns?\b|\bmpnns?\b|(?:graph|geometric|directional|equivariant) (?:neural|network|attention|transformer|learning|representation|message)|message.pass|graph convolu|graph topology|graphtensor"
MODELS = r"\b(?:nequip|equiformer(?:v[23])?|gemnet|dimenet(?:\+\+)?|painn|esen|escn|scn|so3krates|torchmd.net|graphgps|egnn|segnn|schnet|comenet|visnet|allegro|tensornet|mace|uma|leftnet|e2gnn)\b"
ARCHITECTURE = r"equivarian|rotation[ -](?:equivari|invarian)|spherical harmonic|irreducible representation|tensor product|body.order|many.body|angular|directional|energy.conserv|differentiable cutoff|(?:frame|symmetry) averag"
LONG_RANGE = r"over[- ]?squash|over[- ]?smooth|long.range|receptive field|global attention|graph rewiring|graph coarsen|multiscale|graph bottleneck|positional encod|positional representation|graph spars|neighborhood sampling|scalab"


def gnn_track(paper):
    if paper.get("gnn_track") in GNN_TRACKS:
        return paper["gnn_track"]
    text = (paper.get("title", "") + " " + paper.get("abstract", "")).lower()
    graph = bool(re.search(GRAPH, text))
    geometric = bool(re.search(ARCHITECTURE, text))
    structure = bool(re.search(STRUCTURE, text, re.I))
    named = bool(re.search(MODELS, text))
    if re.search(POTENTIAL, text) and (graph or geometric or named):
        return "potential"
    if (graph and (geometric or re.search(LONG_RANGE, text))) or (named and structure):
        return "transfer"
    return ""


def gnn_signals(paper):
    if not gnn_track(paper):
        return []
    text = (paper.get("title", "") + " " + paper.get("abstract", "")).lower()
    methods = {
        "几何等变与方向信息": r"equivarian|directional|spherical harmonic|rotation|frame averag|symmetry",
        "高体阶与张量表示": r"body.order|many.body|tensor product|higher.order|irreducible",
        "远程消息与图重连": r"long.range|over[- ]?squash|graph rewiring|global attention|receptive field|bottleneck",
        "局域计算与扩展性": r"local equiv|scalab|graph coarsen|graph spars|cutoff|multi.scale|neighbor",
        "能量与力一致性": r"conservative|energy.conserv|energy gradient|energy.and.forces|smooth.cutoff",
        "几何与位置编码": r"positional encod|positional representation|directional|angular",
    }
    return list(paper.get("gnn_signals", ())) + [
        label for label, pattern in methods.items() if re.search(pattern, text) and label not in paper.get("gnn_signals", ())
    ]
