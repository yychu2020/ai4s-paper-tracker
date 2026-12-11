
"""Shared labels and matching rules for public AI-for-chemistry topics."""
import re

TOPIC_RULES = {
    "增强采样": r"enhanced.sampl|boltzmann generat|stein kerneli[sz]ed|rare.event|metadynamic|umbrella sampl|replica.exchange|collective variables",
    "生成式扩散": r"diffusion model|diffusion.generat|diffcsp|diffusion for|equivariant diffusion|score.based generat|diffusion.{0,40}(crystal|molecul|reaction|structure|materials)|score matching",
    "流匹配与生成流": r"flow.matching|normalizing flow|generative flow|bayesian flow|gflownet|continuous normalizing",
    "原子势与等变图网络": r"interatomic potential|force.field|mlip|atomistic potent|machine.learned potential|equivariant graph|message passing|equiformer|mace\b|egnn\b",
    "反应路径与催化": r"reaction path|transition.state|reaction.barrier|nudged elastic|saddle.point|cataly|adsorba|adsorption",
    "材料与分子逆向设计": r"inverse.design|de.novo design|molecular generat|materials generat|crystal structure prediction|molecular design|materials design|molecular discovery|materials discovery",
    "量子化学与电子结构": r"quantum.chem|electronic structure|hamiltonian|density.functional|wavefunction|density.matrix|self.consistent.field",
    "主动学习与不确定性": r"active learning|uncertaint|conformal|risk.control|query.by.committee|bayesian optim",
    "基础模型与化学语言模型": r"foundation model|large.language.model|chemical.language|molecular.language|chemistry.llm|reaction language",
    "反应预测与逆合成": r"retrosynthes|reaction.predict|synthesis.plann|synthesis.route|reactivity.predict|reaction condition",
    "谱学与性质预测": r"spectroscop|spectra predict|nmr|mass.spectr|property.predict|molecular propert",
    "自动化实验与闭环优化": r"autonomous lab|self.driving lab|automated.experiment|closed.loop optim|robotic.experiment|high.throughput experiment",
    "数据集与基准": r"benchmark|evaluation|dataset|leaderboard|out.of.distribution|generalization",
}
CHEMISTRY = r"chemistr|chemical|molecul|atomistic|materials|crystal|cataly|adsor|interatomic|reaction|boltzmann|quantum.chem|spectroscop"
CURATED_EXTRA = {
    "skmd": ["增强采样", "主动学习与不确定性"],
    "bsct": ["原子势与等变图网络", "数据集与基准"],
    "risk": ["主动学习与不确定性"],
    "ts": ["反应路径与催化"],
    "diffcsp": ["生成式扩散", "材料与分子逆向设计"],
    "regflow": ["增强采样", "流匹配与生成流"],
    "oareact": ["生成式扩散", "反应路径与催化"],
}


def topics_for(paper):
    body = (paper.get("title", "") + " " + paper.get("abstract", "")).lower()
    matches = CURATED_EXTRA.get(paper["id"], []) + [
        label for label, pattern in TOPIC_RULES.items() if re.search(pattern, body)
    ]
    return list(dict.fromkeys(matches))
