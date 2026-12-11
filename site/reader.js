
'use strict';

const view = document.querySelector('#view');
const names = ['精读', '跨领域借鉴', '值得观察'];
const sourceLinks = {
  ICLR:'https://iclr.cc/Downloads/',
  ICML:'https://icml.cc/Downloads/',
  NeurIPS:'https://neurips.cc/Downloads/',
  arXiv:'https://info.arxiv.org/help/api/index.html'
};
let feed;
let shown = 25;
let query = '';
let pickedVenue = '';
let pickedTopic = '';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const guardLink = value => {
  try { const address = new URL(value); return address.protocol === 'https:' ? escape(address.href) : ''; }
  catch { return ''; }
};
const link = (value, text, cls='under') => {
  const address = guardLink(value);
  return address ? '<a class="' + cls + '" href="' + address + '" target="_blank" rel="noopener noreferrer">' + escape(text) + '</a>' : '';
};
const paperURL = id => '#paper/' + encodeURIComponent(id);
const topicURL = topic => '#library/' + encodeURIComponent(topic);
const featuredTopics = ['AI4S 与科学发现','科学智能体与科研工具','增强采样','生成式扩散','流匹配与生成流','原子势与等变图网络','反应路径与催化','材料与分子逆向设计'];
const topicLinks = values => values.map(topic => '<a class="chip topic" href="' + topicURL(topic) + '">' + escape(topic) + '</a>').join('');
const title = p => p.zh || p.title;
const record = id => Object.hasOwn(feed.cards,id) ? feed.cards[id] : undefined;
const footer = () => '<footer class="footer">' +
  link('https://github.com/yychu2020/ai4s-paper-tracker','GitHub 项目') +
  link('https://www.ccf.org.cn/Academic_Evaluation/By_category/','CCF 推荐目录') + '</footer>';

function chips(paper, includeEvidence=true) {
  const ccf = paper.ccf ? link(paper.ccf.url,'CCF ' + paper.ccf.grade + ' · ' + paper.ccf.edition,'chip grade') : '';
  return '<div class="chips"><span class="chip">' + escape(paper.venue) + ' ' + escape(paper.year) + '</span>' +
    '<span class="chip soft">' + escape(paper.track) + '</span><span class="chip">' + escape(paper.tag) + '</span>' + ccf +
    topicLinks((paper.topics || []).filter(topic => topic !== paper.tag).slice(0,3)) +
    (includeEvidence && paper.evidence ? '<span class="chip ' + (paper.kind === '已校读' ? 'soft' : 'gold') + '">' + escape(paper.kind) + '</span>' : '') + '</div>';
}
function pickCard(paper, index) {
  const detail = paperURL(paper.id);
  return '<article class="paper"><header class="paper-head"><div><div class="slot">' + names[index] +
    '</div><h3><a href="' + detail + '">' + escape(title(paper)) + '</a></h3>' +
    (paper.zh ? '<p class="en" lang="en">' + escape(paper.title) + '</p>' : '') + chips(paper) +
    '</div><div class="links"><a class="button" href="' + detail + '">阅读详情</a></div></header>' +
    '<div class="fields"><div class="field"><strong>先读哪一节</strong>' + link(paper.evidence,paper.place) +
    '</div><div class="field"><strong>能借鉴什么</strong><p>' + escape(paper.transfer) +
    '</p></div><div class="field"><strong>最小验证</strong><p>' + escape(paper.experiment) + '</p></div></div></article>';
}
function sources() {
  const fields = Object.entries(sourceLinks).map(([name, url]) => {
    const info = feed.sources[name];
    let status = '尚待首次同步';
    if (info?.ok) status = info.checked + ' · ' + info.kept + ' 篇候选';
    else if (info?.last_success) status = '上次成功 ' + info.last_success;
    else if (info) status = info.checked + ' · 本次同步失败';
    const target = name === 'arXiv' ? url : url + feed.today.slice(0,4);
    return '<div><strong>' + link(target,name) + '</strong><p>' + escape(status) + '</p></div>';
  });
  return '<details class="box sources"><summary>来源与同步状态</summary><div class="source-grid">' +
    fields.join('') + '</div><p class="secondary">GitHub Actions 每天 07:08（北京时间）启动更新。来源暂时不可用时，清单会补入已校读的回溯选读。</p></details>';
}
function renderIssue(day) {
  const issue = Object.hasOwn(feed.editions,day) ? day : feed.today;
  const papers = feed.editions[issue].map(record);
  const dates = Object.keys(feed.editions).sort().reverse();
  view.innerHTML = '<header class="hero"><div><p class="date">' + escape(issue) +
    ' · 北京时间</p><h1>' + (issue === feed.today ? '今日必读' : '往期必读') +
    '</h1><p>关注催化表面原子势、增强采样、生成模型和更广的 AI for Science 进展。</p></div>' +
    '<div class="issue-form"><label for="issue-date">阅读日期</label><select id="issue-date">' + dates.map(date =>
      '<option value="' + escape(date) + '"' + (date===issue?' selected':'') + '>' + escape(date) + '</option>'
    ).join('') + '</select></div></header><div class="topics-bar" aria-label="热门主题"><strong>热门主题</strong>' + topicLinks(featuredTopics) +
    '<a class="under" href="#library">全部主题</a></div><div class="heading-row"><h2>每日三篇</h2><span>原文证据 · 迁移方法 · 实验卡</span></div>' +
    '<div class="list">' + papers.map(pickCard).join('') + '</div>' + sources() + footer();
}
function renderArchive() {
  view.innerHTML = '<header class="page-heading"><h1>往期清单</h1><p>按日期回看已发布的每日三篇。</p></header><div class="list">' +
    Object.keys(feed.editions).sort().reverse().map(day =>
      '<a class="archive-row" href="#day/' + escape(day) + '"><strong>' + escape(day) + '</strong><span>' +
      feed.editions[day].map(id => escape(title(record(id)))).join(' · ') + '</span></a>'
    ).join('') + '</div>' + sources() + footer();
}
function listRow(paper) {
  const hasCard = Boolean(record(paper.id));
  const heading = hasCard ? '<a href="' + paperURL(paper.id) + '">' + escape(title(paper)) + '</a>' :
    link(paper.url,title(paper));
  return '<article class="box library-row"><div><h2>' + heading + '</h2>' +
    (paper.zh ? '<p class="en" lang="en">' + escape(paper.title) + '</p>' : '') + chips(paper) +
    '</div>' + (hasCard ? '<a class="button" href="' + paperURL(paper.id) + '">阅读详情</a>' :
      link(paper.url,'原文题录','button')) + '</article>';
}
function updateLibrary() {
  const selectedIds = feed.editions[feed.today];
  const priority = new Map(selectedIds.map((id,index) => [id,index]));
  const cards = Object.values(feed.cards).sort((a,b) =>
    (priority.get(a.id) ?? 4) - (priority.get(b.id) ?? 4) ||
    (b.kind === '已校读') - (a.kind === '已校读') ||
    (b.year || 0) - (a.year || 0));
  const combined = new Map(cards.map(p => [p.id,p]));
  for (const paper of feed.catalog) {
    if (!combined.has(paper.id)) combined.set(paper.id,paper);
  }
  const rows = [...combined.values()].filter(p => (!pickedVenue || pickedVenue === p.venue) &&
    (!pickedTopic || (p.topics || []).includes(pickedTopic)) &&
    (!query || [p.zh,p.title,p.authors,p.tag,p.arxiv,...(p.topics || [])].some(field => String(field || '').toLowerCase().includes(query))));
  const found = document.querySelector('#library-list');
  found.innerHTML = rows.slice(0,shown).map(listRow).join('') ||
    '<p class="loading">没有符合条件的论文。</p>';
  if (rows.length > shown) found.insertAdjacentHTML('beforeend','<p><button class="button" type="button" id="more">加载更多</button></p>');
  document.querySelector('#library-count').textContent = rows.length + ' 篇';
}
function renderLibrary() {
  view.innerHTML = '<header class="page-heading"><h1>论文目录</h1><p>查找校读卡和近期采集到的公开题录。</p></header>' +
    '<div class="filters"><label>关键词<input id="query" type="search" placeholder="论文名、方法、作者或 arXiv ID" value="' + escape(query) +
    '"></label><label>来源<select id="venue"><option value="">全部来源</option>' + Object.keys(sourceLinks).map(name =>
    '<option' + (name===pickedVenue?' selected':'') + '>' + name + '</option>').join('') +
    '</select></label><label>主题<select id="topic"><option value="">全部主题</option>' + feed.topics.map(name =>
    '<option' + (name===pickedTopic?' selected':'') + '>' + escape(name) + '</option>').join('') +
    '</select></label></div><div class="heading-row"><h2>论文</h2><span id="library-count"></span></div><div class="list" id="library-list"></div>' + footer();
  updateLibrary();
}
function panel(label, body) {
  return '<section class="box article-box"><h2>' + label + '</h2><p>' + escape(body) + '</p></section>';
}
function aiPanel(paper) {
  const ai = paper.ai;
  if (!ai) return '<section class="box article-box"><h2>GLM 分析</h2><p class="secondary">这篇暂未生成 GLM 分析，可先查看原文定位和实验卡。</p></section>';
  const sections = [['方法与证据','method'],['可迁移假设','transfer'],['最小对照实验','validation'],['适用条件','limits']];
  return '<section class="box article-box ai-box"><h2>GLM 分析</h2><p class="secondary">' +
    escape(ai.model + ' · ' + ai.basis + ' · ' + ai.date) + '</p>' +
    sections.map(([label,key]) => '<p><strong class="label">' + label + '</strong>' + escape(ai[key]) + '</p>').join('') +
    '<div class="links">' + ai.sources.map(s => link(s.url,s.label,'button')).join('') + '</div></section>';
}

const chemlensEntry = 'https://www.smartcat.autos:48443/?ai4sImport=1';
function importLink(paper) {
  if (!paper.pdf || !guardLink(paper.pdf)) return '';
  const handoff = new URLSearchParams({pdf:paper.pdf, title:paper.title, source:paper.url || paper.pdf});
  return link(chemlensEntry + '#ai4s-import?' + handoff.toString(), '加入研图文献库', 'button primary');
}
function renderPaper(id) {
  const p = record(id);
  if (!p) {
    view.innerHTML = '<p class="loading">未找到该阅读卡。<a class="under" href="#library">查看论文目录</a></p>';
    return;
  }
  const related = (p.related || []).map(record).filter(Boolean);
  const details = '<section class="box article-box"><h2>研读原文</h2>' +
    '<p class="evident">' + escape(p.kind) + '</p><p>' + link(p.evidence,p.place) + '</p>' +
    '<p>' + escape(p.fact) + '</p><div class="links">' +
    importLink(p) + link(p.url,'来源题录','button') + link(p.pdf,'打开 PDF','button') +
    (p.arxiv ? link('https://arxiv.org/abs/' + encodeURI(p.arxiv),'arXiv 版本','button') : '') + '</div>' +
    (p.pdf ? '<details id="preview"><summary>在本站预览 PDF</summary><div id="frame"></div></details>' : '') +
    (p.authors ? '<p class="muted">' + escape(p.authors) + '</p>' : '') +
    (p.pdf ? '<p class="muted">在研图登录并确认后保存原文 PDF。</p>' : '') + '</section>';
  view.innerHTML = '<div class="links"><a class="button" href="#today">返回每日清单</a></div>' +
    '<header class="page-heading"><h1>' + escape(title(p)) + '</h1>' + (p.zh ? '<p class="en" lang="en">' + escape(p.title) + '</p>' : '') + chips(p) + '</header>' +
    '<div class="detail">' + details + '<div class="stack">' + panel('迁移假设',p.transfer) + panel('适配难点',p.caveat) +
    panel('最小验证',p.experiment) + aiPanel(p) + panel('继续验证的条件',p.decision) +
    (related.length ? '<section class="box article-box"><h2>相近工作</h2><ul>' + related.map(item =>
      '<li><a class="under" href="' + paperURL(item.id) + '">' + escape(title(item)) + '</a><p class="secondary">' +
      escape(item.fact) + '</p></li>').join('') + '</ul></section>' : '') + '</div></div>' + footer();
  document.querySelector('#preview')?.addEventListener('toggle', event => {
    const frame = document.querySelector('#frame');
    if (!event.target.open || frame.firstChild) return;
    const pdf = guardLink(p.pdf);
    if (pdf) frame.innerHTML = '<iframe title="论文 PDF" src="' + pdf + '" loading="lazy" referrerpolicy="no-referrer"></iframe>';
  });
}
function render() {
  if (!feed) return;
  const [kind, param] = location.hash.slice(1).split('/');
  let key = '';
  try { key = decodeURIComponent(param || ''); } catch { key = ''; }
  const route = ({archive:'archive',library:'library',paper:'library'})[kind] || 'today';
  for (const item of document.querySelectorAll('[data-route]')) {
    if (item.dataset.route === route) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  if (kind === 'library') {
    pickedTopic = feed.topics.includes(key) ? key : '';
    shown = 25;
    renderLibrary();
  }
  else if (kind === 'archive') renderArchive();
  else if (kind === 'paper') renderPaper(key);
  else renderIssue(kind === 'day' ? key : feed.today);
}
view.addEventListener('change', event => {
  if (event.target.id === 'issue-date') location.hash = '#day/' + event.target.value;
  else if (event.target.id === 'venue') { pickedVenue = event.target.value; shown = 25; updateLibrary(); }
  else if (event.target.id === 'topic') location.hash = event.target.value ? topicURL(event.target.value) : '#library';
});
view.addEventListener('input', event => {
  if (event.target.id === 'query') { query = event.target.value.toLowerCase().trim(); shown = 25; updateLibrary(); }
});
view.addEventListener('click', event => {
  if (event.target.closest('#more')) { shown += 25; updateLibrary(); }
});
window.addEventListener('hashchange', () => {
  render();
  if (location.hash === '#main') document.querySelector('#main').focus();
  else window.scrollTo(0,0);
});
fetch('./digest.json',{cache:'no-cache'}).then(response => {
  if (!response.ok) throw Error('Digest request failed');
  return response.json();
}).then(value => { feed = value; render(); }).catch(() => {
  view.innerHTML = '<p class="loading">暂时无法载入清单。<button class="button" type="button" id="retry">重试</button></p>';
  document.querySelector('#retry').addEventListener('click',() => location.reload());
});
