
import {listPapers, savePaper, savePDF, openPDF, removePapers, fetchPublicPDF, checkPDF, setReadingStatus, togglePriority, listRelevance, saveRelevance} from './library.js';
import {readRule,storeRule,runCollection,states,dayOf} from './collection.js';
import {makeArticle,copyArticle,downloadArticle} from './wechat.js';
import {openChat,connectPaperAPI} from './chat.js';
import {parseAffiliation,preferredAffiliation,savedAffiliation,saveAffiliation} from './paper-affiliation.js';

const view = document.querySelector('#view');
const message = document.querySelector('#notice');
const names = ['精读', '跨领域借鉴', '值得观察'];
const featuredTopics = ['AI4S 与科学发现','科学智能体与科研工具','增强采样','生成式扩散','流匹配与生成流','原子势与等变图网络','反应路径与催化','材料与分子逆向设计'];
const personal = new Map();
const myRatings = new Map();
const ratings = Array.from({length:10},(_,i)=>String(i+1));
const affiliationWork=new Map();
const affiliationMessages=new Map();
const autoAffiliationPreference='ai4s-auto-affiliations-v1';
const autoAffiliationOutcomes=new Map();
let affiliationQueue, autoAffiliationActive='', autoAffiliationRunning=false;

function autoAffiliationsEnabled() {
  try {return localStorage.getItem(autoAffiliationPreference)==='on';}
  catch {return false;}
}
let feed, papers = new Map(), catalog = [];
let shown = 25, query = '', pickedVenue = '', pickedTopic = '', pickedGrade = '', conferenceOnly = false;
const gnnLabels={potential:'GNN · 原子间势',transfer:'GNN · 可迁移图方法'};
let gnnOnly=false, conferenceDay='', minimumRelevance='', ordering='';
let personalQuery='', personalVenue='', personalGrade='', personalStatus='', personalPDF='', personalOrder='saved';
let rule=readRule(), collecting=false, exportDraft;
const selected=new Set();

const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const guardLink = value => {
  try { const address = new URL(value); return address.protocol === 'https:' ? escape(address.href) : ''; }
  catch { return ''; }
};
const link = (value,text,cls='under') => {
  const address=guardLink(value);
  return address ? '<a class="' + cls + '" href="' + address + '" target="_blank" rel="noopener noreferrer">' + escape(text) + '</a>' : '';
};
const paperURL = id => '#paper/' + encodeURIComponent(id);
const topicURL = topic => '#library/' + encodeURIComponent(topic);
const title = p => p.zh || p.title;
const canonical=id=>feed?.aliases?.[id]||id;
const record=id=>papers.get(canonical(id))||personal.get(id)?.paper;
const norm=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const doi=value=>String(value||'').trim().toLowerCase().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/,'');
const samePaper=(a,b)=>canonical(a.id)===canonical(b.id) ||
  !!(a.arxiv && a.arxiv===b.arxiv) || !!(doi(a.doi) && doi(a.doi)===doi(b.doi)) ||
  !!(norm(a.title) && norm(a.title)===norm(b.title));
const savedFor=paper=>[...personal.values()].filter(item=>samePaper(record(item.id)||item.paper,paper))
  .sort((a,b)=>Number(b.hasPdf)-Number(a.hasPdf)||b.savedAt.localeCompare(a.savedAt))[0];
const published=p=>p.published||p.arxiv_published||'';
const personalRating=p=>myRatings.get(canonical(p.id))??myRatings.get(p.id);
const relevanceScore=p=>personalRating(p)??p.relevance?.value??0;
const currentDay=()=>dayOf(new Date());
const eventsOn=(p,day)=>p.updates?.find(item=>item.day===day)?.labels||[];
const dateInfo=(p,full=false)=>{
  const date=published(p);
  const label=p.published ? p.date_label||'论文上线' : p.arxiv_published?'arXiv 首次发布':'';
  const address=p.published ? p.date_url : p.arxiv ? 'https://arxiv.org/abs/'+p.arxiv : '';
  const update=p.arxiv_updated||(p.venue==='arXiv'?p.updated:'');
  return '<p class="paper-dates"><span>上线 '+(date?(link(address,date) || escape(date)):'日期未公布')+'</span>'+
    (full&&label?'<span>'+escape(label)+'</span>':'')+
    (full&&p.arxiv_published&&p.arxiv_published!==date?'<span>arXiv 首发 '+escape(p.arxiv_published)+'</span>':'')+
    (full&&update&&update!==(p.arxiv_published||date)?'<span>arXiv 更新 '+escape(update)+'</span>':'')+
    (p.announced&&(!date||full)?'<span>arXiv 公告 '+escape(p.announced)+'</span>':'')+
    (p.discovered?'<span>本站收录 '+escape(p.discovered)+'</span>':'')+'</p>';
};
const english=p=>p.zh?'<p class="en" lang="en">'+escape(p.title)+(p.zh_source?'<span class="title-source"> · '+(p.zh_source==='GLM'?'AI 译名':'站内译名')+'</span>':'')+'</p>':
  (feed?.venues[p.venue]?.grade?'<p class="secondary title-source">中文题名待补</p>':'');
const topicLinks = values => values.map(topic => '<a class="chip topic" href="' + topicURL(topic) + '">' + escape(topic) + '</a>').join('');
const footer = () => '<footer class="footer">' +
  link('https://github.com/yychu2020/ai4s-paper-tracker','GitHub 项目') +
  (feed?.archiveCount?link('https://github.com/yychu2020/ai4s-paper-tracker/releases','PDF 归档 · '+feed.archiveCount+' 份'):'') +
  link(feed?.ccfHome || 'https://www.ccf.org.cn/Academic_Evaluation/By_category/','CCF 推荐目录') + '</footer>';

function notice(text) {
  message.hidden=false;
  message.textContent=text;
  clearTimeout(notice.timer);
  notice.timer=setTimeout(()=>{message.hidden=true;},6500);
}

function gradeChip(paper) {
  const {status,grade,url}=paper.ccf || {};
  if (status==='ranked') return link(url,'CCF '+grade+' · 2026 第七版','chip grade');
  if (status==='venue') return link(url,'会议 CCF '+grade+' · 论文待核实','chip soft');
  if (status==='excluded') return '<span class="chip soft">CCF 不适用</span>';
  if (status==='preprint') return '<span class="chip soft">预印本 · 无 CCF 等级</span>';
  return '<span class="chip soft">未标 CCF 等级</span>';
}

function scoreChip(paper) {
  const score=relevanceScore(paper);
  return score?'<span class="chip relevance-chip">'+(personalRating(paper)?'我的相关性':'课题相关性')+
    ' <strong>'+score+'/10</strong></span>':'';
}

function priorityButton(paper) {
  const priority=Boolean(savedFor(paper)?.priority);
  return '<button type="button" class="button priority-button" data-action="priority" data-id="'+
    escape(paper.id)+'" aria-pressed="'+priority+'">'+(priority?'★ 已重点收藏':'☆ 重点待读')+'</button>';
}

function chips(paper,includeEvidence=true) {
  return '<div class="chips"><span class="chip">' + escape(paper.venue) + ' ' + escape(paper.year) + '</span>' +
    '<span class="chip soft">' + escape(paper.track) + '</span><span class="chip">' + escape(paper.tag) + '</span>' + gradeChip(paper) + scoreChip(paper) +
    topicLinks((paper.topics || []).filter(topic=>topic!==paper.tag).slice(0,3)) +
    (includeEvidence && paper.evidence ? '<span class="chip ' + (paper.kind==='已校读'?'soft':'gold')+'">'+escape(paper.kind)+'</span>' : '') + '</div>';
}

function action(name,label,id,style='') {
  return '<button type="button" class="button ' + style + '" data-action="' + name +
    '" data-id="' + escape(id) + '">' + label + '</button>';
}

function saveButton(paper,style='') {
  const saved=savedFor(paper);
  return saved ? '<a class="button '+style+'" href="#collection">已加入文献库</a>' :
    action('save','加入文献库',paper.id,style);
}

function pickCard(paper,index) {
  const detail=paperURL(paper.id);
  return '<article class="paper"><header class="paper-head"><div><div class="slot">' + names[index] +
    '</div><h3><a href="' + detail + '">' + escape(title(paper)) + '</a></h3>' +
    english(paper) + chips(paper) + dateInfo(paper) +
    '</div><div class="links"><a class="button" href="' + detail + '">阅读详情</a>'+priorityButton(paper)+'</div></header>' +
    '<div class="fields"><div class="field"><strong>先读哪一节</strong>' + link(paper.evidence,paper.place) +
    '</div><div class="field"><strong>能借鉴什么</strong><p>' + escape(paper.transfer) +
    '</p></div><div class="field"><strong>最小验证</strong><p>' + escape(paper.experiment) + '</p></div></div></article>';
}

function sources() {
  const fields=Object.entries(feed.venues).map(([name,venue])=>{
    const info=feed.sources[name];
    let status='尚待首次同步';
    if(info?.ok) status=info.checked+' · '+info.kept+' 篇候选'+(info.mode?' · '+info.mode:'');
    else if(info?.last_success) status='上次成功 '+info.last_success;
    else if(info) status=info.checked+' · 本次同步失败';
    return '<div><strong>' + link(venue.url,name) + '</strong><p>' + escape(status) + '</p></div>';
  });
  return '<details class="box sources"><summary>来源与同步状态</summary><div class="source-grid">' +
    fields.join('') + '</div><p class="secondary">GitHub Actions 每天 07:08（北京时间）启动更新。</p></details>';
}

function homeAsk() {
  return '<section class="box ask-card"><div><h2>站内论文问答</h2><p>从目录中找论文、比较方法和追问证据。</p></div>'+
    '<form class="ask-inline" id="home-ask"><input id="home-question" type="text" maxlength="2200" aria-label="对站内所有论文提问" '+
    'placeholder="哪些 GNN 改进值得迁移到表面原子势？"><button class="button primary" type="submit">打开对话</button></form></section>';
}

function renderIssue(day) {
  const issue=Object.hasOwn(feed.editions,day)?day:feed.today;
  const cards=feed.editions[issue].map(record);
  const dates=Object.keys(feed.editions).sort().reverse();
  view.innerHTML='<header class="hero"><div><p class="date">' + escape(issue) +
    ' · 北京时间</p><h1>' + (issue===feed.today?'今日必读':'往期必读') +
    '</h1><p>关注催化表面原子势、增强采样、生成模型和更广的 AI for Science 进展。</p></div>' +
    '<div class="issue-form"><label for="issue-date">阅读日期</label><select id="issue-date">' + dates.map(date=>
      '<option value="'+escape(date)+'"'+(date===issue?' selected':'')+'>'+escape(date)+'</option>'
    ).join('') + '</select></div></header><div class="topics-bar" aria-label="热门主题"><strong>热门主题</strong>' + topicLinks(featuredTopics) +
    '<a class="chip gnn" href="#gnn">GNN → 原子间势</a><a class="under" href="#conferences/today">今日会议更新</a></div>'+homeAsk()+
    '<div class="heading-row"><h2>每日三篇</h2><div class="links">'+
    action('daily-affiliations','补齐推荐单位',issue)+action('export-day','导出到公众号',issue)+'</div></div>' +
    '<div class="list">' + cards.map(pickCard).join('') + '</div>' + sources() + footer();
}

function renderArchive() {
  view.innerHTML='<header class="page-heading"><h1>往期清单</h1><p>按日期回看已发布的每日三篇。</p></header><div class="list">' +
    Object.keys(feed.editions).sort().reverse().map(day=>
      '<a class="archive-row" href="#day/' + escape(day) + '"><strong>' + escape(day) + '</strong><span>' +
      feed.editions[day].map(id=>escape(title(record(id)))).join(' · ')+'</span></a>'
    ).join('')+'</div>'+sources()+footer();
}

function graphMethods(paper) {
  if (!paper.gnn_track) return '';
  return '<div class="chips"><a class="chip gnn" href="#gnn/'+escape(paper.gnn_track)+'">'+
    escape(gnnLabels[paper.gnn_track])+'</a>'+
    (paper.gnn_signals||[]).map(value=>'<span class="chip soft">'+escape(value)+'</span>').join('')+'</div>';
}

function listRow(paper) {
  const events=conferenceDay&&conferenceOnly?eventsOn(paper,conferenceDay):[];
  const updates=events.length?'<p class="paper-dates">'+events.map(label=>'<span>'+escape(label)+'</span>').join('')+'</p>':'';
  return '<article class="box library-row"><div><h2><a href="'+paperURL(paper.id)+'">'+escape(title(paper))+'</a></h2>' +
    english(paper)+chips(paper)+dateInfo(paper)+updates+(gnnOnly?graphMethods(paper):'') +
    '</div><div class="links"><a class="button" href="'+paperURL(paper.id)+'">'+(paper.evidence?'阅读详情':'查看题录')+'</a>'+
    saveButton(paper)+priorityButton(paper)+'</div></article>';
}

function searchable(p) {
  const affiliation=activeAffiliation(p);
  return [p.zh,p.title,p.authors,p.tag,p.arxiv,p.doi,...(p.topics||[]),...(p.gnn_signals||[]),...(affiliation.institutions||[]),
    ...(affiliation.corresponding||[]).flatMap(item=>[item.name,...item.institutions])].filter(Boolean).join(' ').toLowerCase();
}

function updateLibrary() {
  const rows = catalog.filter(p =>
    (!conferenceOnly || Boolean(feed.venues[p.venue]?.grade)) && (!gnnOnly || p.gnn_track) &&
    (!pickedVenue || pickedVenue===p.venue) &&
    (!pickedTopic || (p.topics||[]).includes(pickedTopic)) &&
    (!pickedGrade || (pickedGrade==='none' ? p.ccf?.status!=='ranked' : p.ccf?.status==='ranked'&&p.ccf.grade===pickedGrade)) &&
    (!conferenceOnly || !conferenceDay || eventsOn(p,conferenceDay).length>0) &&
    (!minimumRelevance || relevanceScore(p)>=Number(minimumRelevance)) &&
    (!query || searchable(p).includes(query)));
  if (ordering==='relevance') rows.sort((a,b)=>relevanceScore(b)-relevanceScore(a));
  const calendar=document.querySelector('#conference-day');
  if (calendar) calendar.value=conferenceDay;
  const target=document.querySelector('#library-list');
  target.innerHTML=rows.slice(0,shown).map(listRow).join('')||'<p class="loading">没有符合条件的论文。</p>';
  if(rows.length>shown) target.insertAdjacentHTML('beforeend','<p><button class="button" type="button" id="more">加载更多</button></p>');
  document.querySelector('#library-count').textContent=rows.length+' 篇'+
    (conferenceOnly&&conferenceDay?' · '+conferenceDay:'');
}

function options(values,current,placeholder) {
  return '<option value="">'+placeholder+'</option>'+values.map(value=>{
    const [key,label]=Array.isArray(value)?value:[value,value];
    return '<option value="'+escape(key)+'"'+(key===current?' selected':'')+'>'+escape(label)+'</option>';
  }).join('');
}

function conferenceDirectory() {
  const groups=['A','B','C'].map(grade=>{
    const buttons=Object.entries(feed.venues).filter(([,venue])=>venue.grade===grade).map(([name,venue])=>
      '<a class="chip topic" href="#conferences/'+encodeURIComponent(name)+'"'+(name===pickedVenue?' aria-current="true"':'')+'>'+
      escape(name)+' <span class="count">'+venue.total+'</span></a>'
    ).join('');
    return '<div><strong>CCF '+grade+'</strong><div class="chips">'+buttons+'</div></div>';
  }).join('');
  return '<div class="box conference-groups">'+groups+'</div>';
}

function conferenceCalendar() {
  return '<div class="box conference-calendar"><label>更新日期 <input id="conference-day" type="date" max="'+
    escape(currentDay())+'" value="'+escape(conferenceDay)+'"></label><div class="links">'+
    action('conference-today','今天','','primary')+action('conference-all','全部日期','')+'</div>'+
    '<p>按北京时间筛选本站新收录、来源上线和题录更新。</p></div>';
}

function gnnDirectory() {
  const count=track=>catalog.filter(p=>p.gnn_track===track).length;
  return '<section class="box gnn-directory"><h2>GNN → 原子间势</h2>'+
    '<p>直接训练或评估原子势的论文单列。等变性、高体阶、长程消息和几何编码等方法可作为迁移候选。</p>'+
    '<div class="links"><a class="button" href="#gnn">全部 GNN</a>'+
    Object.entries(gnnLabels).map(([id,name])=>'<a class="button'+(pickedTopic===name?' primary':'')+'" href="#gnn/'+id+'">'+
      escape(name.replace('GNN · ',''))+' '+count(id)+' 篇</a>').join('')+'</div></section>';
}

function renderLibrary() {
  const venues=Object.entries(feed.venues).filter(([,v])=>!conferenceOnly||v.grade).map(([name,v])=>[name,v.grade?name+' · '+v.grade:name]);
  view.innerHTML='<header class="page-heading"><h1>'+(conferenceOnly?'会议 AI4S':gnnOnly?'GNN 论文筛选':'论文目录')+
    '</h1><p>'+(conferenceOnly?'按科学主题筛选各会议论文。CCF 等级引用 2026 第七版，按已核实的论文轨道显示。':'查找校读卡和近期采集到的公开题录。')+'</p></header>'+
    (conferenceOnly?conferenceDirectory()+conferenceCalendar():gnnDirectory())+
    '<div class="filters full"><label>关键词<input id="query" type="search" placeholder="论文名、方法、作者、单位或 DOI" value="'+escape(query)+'"></label>'+
    '<label>来源<select id="venue">'+options(venues,pickedVenue,'全部来源')+'</select></label>'+
    '<label>主题<select id="topic">'+options(feed.topics,pickedTopic,'全部主题')+'</select></label>'+
    '<label>CCF 等级<select id="grade">'+options(['A','B','C',['none','无适用或待核实']],pickedGrade,'全部等级')+'</select></label></div>'+
    '<div class="catalog-scores"><label>最低相关性 <select id="minimum-relevance">'+
    options(ratings.map(value=>[value,value+' 分']),minimumRelevance,'不限')+'</select></label>'+
    '<label>排序 <select id="catalog-order">'+options([['relevance','相关性从高到低']],ordering,'默认顺序')+'</select></label></div>'+
    '<div class="heading-row"><h2>论文</h2><span id="library-count"></span></div><div class="list" id="library-list"></div>'+
    (conferenceOnly?sources():'')+footer();
  updateLibrary();
}

function savedGroups() {
  const groups=[];
  for (const item of personal.values()) {
    const paper=record(item.id)||item.paper;
    const found=groups.filter(group=>group.entries.some(entry=>samePaper(record(entry.id)||entry.paper,paper)));
    const entries=[item,...found.flatMap(group=>group.entries)].sort((a,b)=>
      Number(b.hasPdf)-Number(a.hasPdf)||b.savedAt.localeCompare(a.savedAt));
    for (const group of found) groups.splice(groups.indexOf(group),1);
    const primary=entries[0];
    groups.push({paper:record(primary.id)||primary.paper,entry:primary,entries});
  }
  return groups;
}

function collectionRows() {
  return savedGroups().filter(({entry,paper})=>
    (!personalQuery||searchable(paper).includes(personalQuery)) &&
    (!personalVenue||personalVenue===paper.venue) &&
    (!personalGrade||(personalGrade==='none'?paper.ccf?.status!=='ranked':
      paper.ccf?.status==='ranked'&&paper.ccf.grade===personalGrade)) &&
    (!personalStatus||(personalStatus==='priority'?entry.priority:personalStatus===(entry.status||'unread'))) &&
    (!personalPDF||personalPDF===(entry.hasPdf?'local':paper.archive?'github':'missing'))
  ).sort((a,b)=>Number(Boolean(b.entry.priority))-Number(Boolean(a.entry.priority)) ||
    (personalOrder==='relevance'?relevanceScore(b.paper)-relevanceScore(a.paper):0) ||
    (personalOrder==='published'?published(b.paper).localeCompare(published(a.paper)):0) ||
    b.entry.savedAt.localeCompare(a.entry.savedAt));
}

function updateCollection() {
  const rows=collectionRows();
  document.querySelector('#collection-count').textContent=rows.length+' 篇';
  const exportButton=document.querySelector('#export-selection');
  exportButton.textContent=selected.size?'导出所选 '+selected.size+' 篇':'导出当前列表';
  exportButton.disabled=!rows.length && !selected.size;
  document.querySelector('#collection-list').innerHTML=rows.map(({entry,paper,entries})=>{
    const available=entries.filter(value=>value.hasPdf);
    const status='<select class="reading-status" data-entry="'+escape(entry.id)+'" aria-label="阅读状态">'+
      options(states,entry.status||'unread','阅读状态')+'</select>';
    const copies=available.map((value,index)=>action('pdf',available.length>1?'本地 PDF '+(index+1):'本地 PDF',value.id));
    return '<article class="saved-row"><div class="saved-check"><label><input type="checkbox" data-select="'+escape(entry.id)+
      '" aria-label="选择 '+escape(title(paper))+'"'+(selected.has(entry.id)?' checked':'')+'></label></div>'+
      '<div class="saved-main"><h3><a href="'+paperURL(paper.id)+'">'+escape(title(paper))+'</a></h3>'+english(paper)+
      '<div class="saved-meta"><span>'+escape([paper.venue,paper.year].filter(Boolean).join(' '))+'</span>'+gradeChip(paper)+
      '<span>'+escape(paper.tag)+'</span>'+scoreChip(paper)+'</div>'+dateInfo(paper)+
      '<p class="paper-dates">加入文献库 '+escape(dayOf(new Date(entry.savedAt)))+'</p></div>'+
      '<div class="saved-controls"><div class="links">'+copies.join('')+
      (paper.archive?link(paper.archive.url,'GitHub PDF','button'):'')+
      (!entry.hasPdf?action('attach','添加 PDF',entry.id):'')+
      (!entry.hasPdf&&paper.pdf?link(paper.pdf,'原文','button'):'')+'</div>'+
      '<div class="links">'+priorityButton(paper)+status+action('remove','移除',entry.id,'quiet')+'</div></div></article>';
  }).join('')||'<p class="loading">'+(personal.size?'没有符合条件的收藏。':'从论文详情收藏，或导入已有的 PDF。')+'</p>';
}

function renderCollection() {
  const groups=savedGroups();
  const withPDF=groups.filter(({entry})=>entry.hasPdf).length;
  const mirrored=groups.filter(({entry,paper})=>!entry.hasPdf&&paper.archive).length;
  const allVenues=[...new Set(groups.map(({paper})=>paper.venue))].filter(Boolean).sort();
  const venues=Object.keys(feed?.venues||{});
  view.innerHTML='<header class="page-heading"><h1>我的文献库</h1><p>题录、阅读状态和导入的文件保存在当前浏览器。</p></header>'+
    '<div class="collection-layout"><section class="box collection-main"><header class="collection-top"><div><h2>收藏论文</h2>'+
    '<p class="secondary">'+groups.length+' 篇收藏 · '+groups.filter(({entry})=>entry.priority).length+
    ' 篇重点 · '+withPDF+' 篇有本地 PDF · '+mirrored+' 篇可从 GitHub 获取</p></div>'+
    '<div class="links">'+action('priority-affiliations','解析重点收藏单位','')+action('new','导入本地 PDF','','primary')+
    '<button type="button" id="export-selection" class="button" data-action="export-collection">导出当前列表</button></div></header>'+
    '<div class="collection-filters"><label class="collection-search">搜索文献<input id="personal-query" type="search" placeholder="中英文题名、主题、DOI" value="'+escape(personalQuery)+'"></label>'+
    '<label>来源<select id="personal-venue">'+options(allVenues,personalVenue,'全部来源')+'</select></label>'+
    '<label>CCF<select id="personal-grade">'+options(['A','B','C',['none','无等级或待核实']],personalGrade,'全部等级')+'</select></label>'+
    '<label>状态<select id="personal-status">'+options([['priority','重点收藏'],...states],personalStatus,'全部状态')+'</select></label>'+
    '<label>原文<select id="personal-pdf">'+options([['local','本地 PDF'],['github','有 GitHub PDF'],['missing','待补 PDF']],personalPDF,'全部原文')+'</select></label>'+
    '<label>排序<select id="personal-order">'+options([['saved','最近加入'],['published','最近上线'],
      ['relevance','相关性从高到低']],personalOrder,'默认顺序')+'</select></label>'+
    '</div><div class="collection-list-count" id="collection-count"></div><div id="collection-list"></div></section>'+
    '<aside class="box collection-rule"><section class="collection-affiliation-settings" aria-labelledby="auto-affiliation-title">'+
    '<h2 id="auto-affiliation-title">通讯单位</h2><label class="auto-affiliation-switch">'+
    '<input id="auto-affiliation" type="checkbox" role="switch"'+(autoAffiliationsEnabled()?' checked':'')+'>'+
    '自动补齐通讯单位</label><p>打开本站时处理重点收藏，未读优先。</p>'+
    '<p id="auto-affiliation-status" class="secondary" role="status" hidden></p>'+
    '<button class="button" type="button" data-action="auto-affiliation-connect" hidden>连接智谱继续</button></section>'+
    '<h2>定期收录</h2><p>按研究主题或来源，把最新题录加入文献库。公开目录每日检查更新，打开本站后自动补收。</p>'+
    '<form id="rule-form"><label>频率<select name="frequency">'+options([['daily','每天'],['weekly','每周']],rule.frequency,'关闭自动收录')+'</select></label>'+
    '<label>主题<select name="topic">'+options(feed?.topics||[],rule.topic,'全部主题')+'</select></label>'+
    '<label>来源<select name="venue">'+options(venues,rule.venue,'全部来源')+'</select></label>'+
    '<label>CCF 等级<select name="grade">'+options(['A','B','C'],rule.grade,'全部等级')+'</select></label>'+
    '<div class="links"><button class="button primary" type="submit"'+(!feed?' disabled':'')+'>保存规则</button>'+
    action('collect','收录当前匹配','','')+'</div></form>'+
    '<p class="secondary">'+(rule.lastRun?'上次收录 '+escape(rule.lastDay)+' · 新增 '+Number(rule.lastCount||0)+' 篇':'自动收录保存题录，可从论文行打开已归档的 PDF。')+'</p></aside></div>'+footer();
  updateCollection();
  updateAutoAffiliationStatus();
}

async function collect({manual=false,batch=false,settings=rule}={}) {
  if (collecting || !feed) return;
  collecting=true;
  try {
    const result=await runCollection(settings, feed, catalog, savedFor, {
      manual,batch,onSaved:entry=>personal.set(entry.id,entry),
    });
    if (!result) return;
    const current=readRule();
    const unchanged=['frequency','venue','grade','topic'].every(key=>(current[key]||'')===(settings[key]||''));
    if (unchanged) rule=storeRule({...current,lastDay:result.lastDay,lastCount:result.lastCount,lastRun:result.lastRun});
    if (manual||result.count) notice('定期收录新增 '+result.count+' 篇。');
    if(location.hash==='#collection') renderCollection();
  } catch (error) {notice(error.message||'自动收录暂未完成，稍后可重试。');}
  finally {collecting=false;}
}

function ruleFrom(form) {
  const fields=new FormData(form);
  return Object.fromEntries(['frequency','topic','venue','grade'].map(name=>[name,fields.get(name)||'']));
}

function showExport(title,items,intro='') {
  if (!items.length) {notice('请选择要导出的论文。');return;}
  exportDraft={title,items,intro};
  const dialog=document.querySelector('#export-dialog');
  dialog.querySelector('#export-title-input').value=title;
  dialog.querySelector('#export-ai').checked=true;
  dialog.querySelector('#export-status').textContent='';
  previewExport();
  dialog.showModal();
}

function draftArticle() {
  const name=document.querySelector('#export-title-input').value.trim()||exportDraft.title;
  return makeArticle(name,exportDraft.items,{intro:exportDraft.intro,includeAI:document.querySelector('#export-ai').checked});
}

function previewExport() {
  document.querySelector('#export-preview').innerHTML=draftArticle().html;
}

function panel(label,body) {
  return '<section class="box article-box"><h2>'+label+'</h2><p>'+escape(body)+'</p></section>';
}

function aiPanel(paper) {
  const ai=paper.ai;
  if(!ai) return panel('GLM 分析','这篇暂未生成 GLM 分析，可先查看原文定位和实验卡。');
  const sections=[['方法与证据','method'],['可迁移假设','transfer'],['最小对照实验','validation'],['适用条件','limits']];
  const analysis=sections.map(([label,key])=>'<div class="paper-ai-topic"><h3>'+label+'</h3><p>'+
    escape(ai[key])+'</p></div>').join('');
  return '<section class="box article-box ai-box"><h2>GLM 分析</h2><p class="secondary">'+
    escape(ai.model+' · '+ai.basis+' · '+ai.date)+'</p><div class="paper-ai-grid">'+analysis+'</div>'+
    '<div class="links">'+(ai.sources||[]).map(s=>link(s.url,s.label,'button')).join('')+'</div></section>';
}

function paperOverview(paper,saved) {
  const primary=action('chat-paper','与论文对话',paper.id,'primary')+link(paper.pdf,'打开原文 PDF','button')+
    saveButton(paper)+priorityButton(paper)+(saved?.hasPdf?action('pdf','打开已保存 PDF',saved.id):
      saved?action('attach','添加 PDF',saved.id):'');
  const sources=link(paper.url,'来源题录')+(paper.archive?link(paper.archive.url,'GitHub PDF'):'')+
    (paper.arxiv?link('https://arxiv.org/abs/'+encodeURI(paper.arxiv),'arXiv 版本'):'')+
    action('export-paper','导出到公众号',paper.id,'quiet');
  return '<section class="box article-box paper-overview"><div><h2>研读原文</h2>'+
    (paper.evidence?'<p class="paper-reading"><span>建议先读</span>'+link(paper.evidence,paper.place)+'</p>':'')+
    (paper.fact?'<p>'+escape(paper.fact)+'</p>':'')+
    (paper.authors?'<p class="muted">'+escape(paper.authors)+'</p>':'')+
    '</div><div class="paper-tools"><div class="links">'+primary+'</div><div class="links paper-sources">'+sources+'</div>'+
    (paper.archive?'<p class="secondary">'+link(paper.archive.source,'归档版本')+' · '+
      link(paper.archive.license_url,paper.archive.license)+'</p>':'')+'</div></section>';
}

function paperRating(paper) {
  const system=paper.relevance;
  return '<div class="paper-rating"><label>我的相关性评分 <select id="paper-rating" data-paper="'+escape(paper.id)+'">'+
    options(ratings.map(value=>[value,value+' / 10']),String(personalRating(paper)||''),system?'使用系统分':'未评分')+
    '</select></label>'+(system?'<details><summary>系统分 '+escape(system.value)+'/10</summary><p>'+
      escape('催化表面 MLIP · '+system.basis+' · '+system.reasons.join('；'))+'</p></details>':'')+'</div>';
}


function activeAffiliation(paper) {
  return preferredAffiliation(paper,savedAffiliation(paper.id))||{};
}

function affiliationPanel(paper) {
  const item=activeAffiliation(paper);
  const authors=item.corresponding||[];
  const busy=affiliationWork.has(paper.id);
  const status=item.status==='confirmed'?'已核对 · '+authors.map(author=>author.name).join('、'):
    item.status==='institutions'?'已找到作者署名机构 · 通讯关系待核实':
    item.status==='unknown'?'暂未找到足够证据':'待解析';
  const rows=item.status==='confirmed'?authors.map(author=>{
    const pages=author.pages||[];
    const bibliography=author.evidence?.length?'<p class="secondary">'+author.evidence.map(escape).join(' · ')+'</p>':'';
    const references=pages.map(page=>item.localId?
      '<button class="button quiet" type="button" data-action="affiliation-source" data-id="'+escape(item.localId)+'" data-page="'+
      escape(page)+'">本地 PDF 第 '+escape(page)+' 页</button>':
      item.url?link(item.url.split('#')[0]+'#page='+page,'PDF 第 '+page+' 页'):'').join(' ');
    return '<li><strong>'+escape(author.name)+'</strong><span>'+escape(author.institutions.join('；'))+
      '</span>'+bibliography+(references?'<div class="affiliation-links">'+references+'</div>':'')+'</li>';
  }).join(''):(item.institutions||[]).map(name=>'<li>'+escape(name)+'</li>').join('');
  const localSource=item.localId?'<button class="button quiet" type="button" data-action="affiliation-source" data-id="'+
    escape(item.localId)+'" data-page="'+escape(item.page||1)+'">本地 PDF 第 '+escape(item.page||1)+' 页</button>':'';
  const source=link(item.url,item.source||'核对原文来源')||localSource;
  const format=item.checkedAt?'已保存 · '+dayOf(new Date(item.checkedAt)):'';
  const note=affiliationMessages.get(paper.id)||(busy?'正在检查原文作者栏和 PDF…':'');
  return '<section class="box article-box affiliation-card" data-paper="'+escape(paper.id)+'"><div class="affiliation-top">'+
    '<div><h2>通讯作者单位</h2><p class="secondary affiliation-state">'+escape(status)+(format?' · '+escape(format):'')+'</p></div>'+
    '<div class="links"><button type="button" class="button primary" data-action="parse-affiliation" data-id="'+escape(paper.id)+
    '"'+(busy?' disabled':'')+'>'+(busy?'解析中…':'立即解析')+'</button>'+action('affiliation-pdf','选 PDF 并解析',paper.id)+'</div></div>'+
    (note?'<p class="affiliation-note secondary" role="status">'+escape(note)+'</p>':'')+
    (rows||source?'<details class="affiliation-panel"'+(item.checkedAt?' open':'')+'><summary>单位与来源</summary>'+
      (rows?'<ul>'+rows+'</ul>':'')+(source?'<p class="affiliation-source">'+source+'</p>':'')+'</details>':'')+'</section>';
}

function refreshAffiliation(paper) {
  const section=document.querySelector('.affiliation-card');
  if (section?.dataset.paper===paper.id) section.outerHTML=affiliationPanel(paper);
}

function queueNotice(text) {
  if (text) notice(text);
}

async function resolveAffiliation(paper,{uploaded}={}) {
  if (affiliationWork.has(paper.id)) return {running:true};
  const saved=savedFor(paper);
  const options={uploaded,savedId:saved?.id||''};
  affiliationMessages.delete(paper.id);
  const work=parseAffiliation(paper,options);
  affiliationWork.set(paper.id,work);
  refreshAffiliation(paper);
  try {
    const outcome=await work;
    if (outcome.result) {
      const before=activeAffiliation(paper);
      const best=preferredAffiliation({affiliation:before},outcome.result);
      if (best===outcome.result) saveAffiliation(paper.id,best);
    }
    const result=activeAffiliation(paper);
    const message=outcome.needsAPI?'已读取原文。连接 API 后会继续核对。':
      outcome.needsPDF?'已检查可读取的来源。可选择本地 PDF 继续核对。':
      result.status==='confirmed'?'已保存通讯作者、单位和来源。':
      result.status==='institutions'?'已保存原文署名单位。通讯关系待核实。':'已完成核对，原文片段中缺少明确的通讯标记。';
    affiliationMessages.set(paper.id,message);
    return {needsAPI:outcome.needsAPI,needsPDF:outcome.needsPDF,status:result.status,message};
  } catch (error) {
    const message=error.message||'解析暂时失败，请重试。';
    affiliationMessages.set(paper.id,message);
    return {status:'failed',message};
  } finally {
    affiliationWork.delete(paper.id);
    refreshAffiliation(paper);
    updateAutoAffiliationStatus();
    runAutoAffiliations();
  }
}

async function parseOne(paper,options) {
  const done=await resolveAffiliation(paper,options);
  if (done.needsAPI) {
    connectPaperAPI(()=>parseOne(paper,options));
    return;
  }
  if (done.message&&!document.querySelector('.affiliation-card')) notice(done.message);
}

function showAffiliationQueue(task,index=task.index) {
  const button=document.querySelector('button[data-action="'+task.action+'"]');
  if (button) {
    button.disabled=affiliationQueue===task;
    button.textContent='单位解析 '+index+'/'+task.items.length;
  }
}

async function runAffiliationQueue(task) {
  if (affiliationQueue||autoAffiliationActive) {queueNotice('已有一批论文正在解析。');return;}
  affiliationQueue=task;
  showAffiliationQueue(task);
  try {
    for (;task.index<task.items.length;task.index++) {
      const outcome=await resolveAffiliation(task.items[task.index]);
      if (outcome.needsAPI) {
        queueNotice('连接 API 后继续解析剩余论文。');
        connectPaperAPI(()=>runAffiliationQueue(task));
        return;
      }
      if (outcome.status==='confirmed') task.confirmed++;
      if (outcome.status==='institutions') task.institutions++;
      queueNotice('已核对 '+(task.index+1)+'/'+task.items.length+' 篇。');
      showAffiliationQueue(task,task.index+1);
    }
    queueNotice('已核对 '+task.items.length+' 篇。通讯单位已确认 '+task.confirmed+' 篇，找到署名单位 '+task.institutions+' 篇。');
  } finally {
    affiliationQueue=undefined;
    const button=document.querySelector('button[data-action="'+task.action+'"]');
    if (button) {button.disabled=false;button.textContent=task.label;}
    runAutoAffiliations();
  }
}

function startAffiliationQueue(papers,action,label) {
  const items=papers.filter(Boolean).filter(paper=>activeAffiliation(paper).status!=='confirmed');
  if (!items.length) {notice('这组论文中没有待补的通讯作者单位。');return;}
  runAffiliationQueue({items,action,label,index:0,confirmed:0,institutions:0});
}

function priorityAffiliationPapers() {
  return savedGroups().filter(({entry})=>entry.priority).sort((a,b)=>
    Number((a.entry.status||'unread')!=='unread')-Number((b.entry.status||'unread')!=='unread'))
    .map(({paper})=>paper);
}

function pendingAutoAffiliations() {
  return priorityAffiliationPapers().filter(paper=>activeAffiliation(paper).status!=='confirmed');
}

function updateAutoAffiliationStatus() {
  const checkbox=document.querySelector('#auto-affiliation');
  if (!checkbox) return;
  const enabled=autoAffiliationsEnabled();
  checkbox.checked=enabled;
  const status=document.querySelector('#auto-affiliation-status');
  const connect=document.querySelector('[data-action=auto-affiliation-connect]');
  const pending=enabled?pendingAutoAffiliations():[];
  const counts={queued:0,api:0,pdf:0,failed:0,checked:0};
  for (const paper of pending) counts[autoAffiliationOutcomes.get(paper.id)||'queued']++;
  status.hidden=!enabled;
  connect.hidden=!counts.api;
  if (!enabled) return;
  const parts=[];
  if (autoAffiliationActive) parts.push('正在核对 1 篇');
  if (counts.queued>Number(Boolean(autoAffiliationActive))) parts.push('排队 '+(counts.queued-Number(Boolean(autoAffiliationActive)))+' 篇');
  if (counts.api) parts.push(counts.api+' 篇待连接 API');
  if (counts.pdf) parts.push(counts.pdf+' 篇待补 PDF');
  if (counts.failed) parts.push(counts.failed+' 篇可在详情重试');
  if (counts.checked) parts.push(counts.checked+' 篇的通讯关系待核实');
  status.textContent=parts.join(' · ')||'重点收藏中的通讯单位已补齐。';
}

async function runAutoAffiliations() {
  if (!autoAffiliationsEnabled()||autoAffiliationRunning||affiliationQueue) return;
  autoAffiliationRunning=true;
  const drain=async()=>{
    while (autoAffiliationsEnabled()&&!affiliationQueue) {
      const next=pendingAutoAffiliations().find(paper=>
        !autoAffiliationOutcomes.has(paper.id)&&!affiliationWork.has(paper.id));
      if (!next) break;
      autoAffiliationActive=next.id;
      updateAutoAffiliationStatus();
      const outcome=await resolveAffiliation(next);
      if (outcome.status==='confirmed') autoAffiliationOutcomes.delete(next.id);
      else autoAffiliationOutcomes.set(next.id,outcome.needsAPI?'api':outcome.needsPDF?'pdf':
        outcome.status==='failed'?'failed':'checked');
      autoAffiliationActive='';
      updateAutoAffiliationStatus();
    }
  };
  try {
    if (navigator.locks) await navigator.locks.request(autoAffiliationPreference,drain);
    else await drain();
  } catch (error) {
    notice(error.message||'自动核对暂时中断。');
  } finally {
    autoAffiliationActive='';
    autoAffiliationRunning=false;
    updateAutoAffiliationStatus();
  }
}

function chooseAffiliationPDF(paper) {
  const input=document.querySelector('#pdf-picker');
  input.value='';
  input.onchange=async()=>{
    const file=input.files[0];
    if (!file) return;
    try {
      const old=savedFor(paper);
      const target=old&&old.id!==paper.id?{...paper,id:old.id}:paper;
      personal.set(target.id,await savePDF(target,file));
      await parseOne(paper,{uploaded:file});
      updateAutoAffiliationStatus();
    } catch (error) {notice(error.message||'无法读取此 PDF。');}
  };
  input.click();
}

function renderPaper(id) {
  const p=record(id);
  if(!p) {
    view.innerHTML='<p class="loading">未找到这篇论文。<a class="under" href="#library">查看论文目录</a></p>';
    return;
  }
  const related=(p.related||[]).map(record).filter(Boolean);
  const analysis=p.evidence?'<div class="paper-guide">'+panel('迁移假设',p.transfer)+panel('适配难点',p.caveat)+
    panel('最小验证',p.experiment)+panel('继续验证的条件',p.decision)+'</div>'+aiPanel(p):'';
  const relatedWork=related.length?'<section class="box article-box paper-related"><h2>相近工作</h2><ul>'+
    related.map(item=>'<li><a class="under" href="'+paperURL(item.id)+'">'+escape(title(item))+'</a>'+
      (item.fact?'<p class="secondary">'+escape(item.fact)+'</p>':'')+'</li>').join('')+'</ul></section>':'';
  view.innerHTML='<div class="links"><a class="button" href="#library">论文目录</a><a class="button" href="#collection">我的文献库</a></div>'+
    '<header class="page-heading paper-heading"><h1>'+escape(title(p))+'</h1>'+english(p)+
    chips(p)+dateInfo(p,true)+graphMethods(p)+'</header><div class="paper-detail">'+
    paperOverview(p,savedFor(p))+paperRating(p)+affiliationPanel(p)+analysis+relatedWork+'</div>'+footer();
}

function render() {
  const [kind,param]=location.hash.slice(1).split('/');
  if(!feed && kind!=='collection' && kind!=='paper') return;
  let key='';
  try {key=decodeURIComponent(param||'');} catch{}
  const route=({archive:'archive',library:'library',conferences:'conferences',gnn:'library',collection:'collection',paper:'library'})[kind]||'today';
  for(const item of document.querySelectorAll('[data-route]')) {
    if(item.dataset.route===route) item.setAttribute('aria-current','page'); else item.removeAttribute('aria-current');
  }
  if(kind==='library'||kind==='conferences'||kind==='gnn') {
    conferenceOnly=kind==='conferences';
    gnnOnly=kind==='gnn';
    if(conferenceOnly) {
      if (key==='today') conferenceDay=currentDay();
      pickedVenue=feed.venues[key]?.grade?key:'';
      pickedTopic='';
    } else {
      pickedTopic=gnnOnly?gnnLabels[key]||'':feed.topics.includes(key)?key:'';
      pickedVenue='';
    }
    pickedGrade='';
    shown=25;
    renderLibrary();
  } else if(kind==='archive') renderArchive();
  else if(kind==='collection') renderCollection();
  else if(kind==='paper') renderPaper(key);
  else renderIssue(kind==='day'?key:feed.today);
}

async function importSelection(file,paper) {
  if(!file) return;
  const blob=await checkPDF(file);
  if(!paper) {
    const hash=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    const id='local-'+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
    const base=file.name.replace(/\.pdf$/i,'').trim()||'本地 PDF';
    paper={id,title:base,venue:'本地文献',track:'本地导入',tag:'原文 PDF',topics:[],ccf:{status:'unranked'}};
  }
  personal.set(paper.id,await savePDF(paper,blob));
  notice('PDF 已保存在我的文献库。');
  render();
}

function filePicker(paper) {
  const input=document.querySelector('#pdf-picker');
  input.value='';
  input.onchange=()=>{
    importSelection(input.files[0],paper).catch(error=>notice(error.message||'无法保存此 PDF。'));
  };
  input.click();
}

view.addEventListener('change',event=>{
  const {id,value,dataset}=event.target;
  if (dataset.select) {
    if (event.target.checked) selected.add(dataset.select); else selected.delete(dataset.select);
    document.querySelector('#export-selection').textContent=selected.size?'导出所选 '+selected.size+' 篇':'导出当前列表';
    return;
  }
  if (dataset.entry) {
    setReadingStatus(dataset.entry,value).then(entry=>{
      if (!entry) return;
      personal.set(entry.id,entry);
      if(location.hash==='#collection') updateCollection();
    }).catch(error=>notice(error.message));
    return;
  }
  if (id==='auto-affiliation') {
    try {
      localStorage.setItem(autoAffiliationPreference,event.target.checked?'on':'off');
      updateAutoAffiliationStatus();
      runAutoAffiliations();
    } catch {
      updateAutoAffiliationStatus();
      notice('当前浏览器无法保存自动补齐开关。');
    }
    return;
  }
  if(id.startsWith('personal-')&&id!=='personal-query') {
    if(id==='personal-venue') personalVenue=value;
    else if(id==='personal-grade') personalGrade=value;
    else if(id==='personal-status') personalStatus=value;
    else if(id==='personal-pdf') personalPDF=value;
    else if(id==='personal-order') personalOrder=value;
    updateCollection();
    return;
  }
  if(id==='issue-date') {location.hash='#day/'+value;return;}
  if (id==='paper-rating') {
    const paper=record(dataset.paper);
    if (!paper) return;
    const key=canonical(paper.id);
    const score=value?Number(value):null;
    saveRelevance(key,score).then(()=>{
      if (score===null) myRatings.delete(key); else myRatings.set(key,score);
      notice(score===null?'已恢复系统评分。':'已保存我的相关性评分。');
      if(location.hash.startsWith('#paper/')&&document.querySelector('#paper-rating')?.dataset.paper===paper.id){
        renderPaper(paper.id);
        document.querySelector('#paper-rating').focus();
      }
    }).catch(error=>notice(error.message));
    return;
  }
  if(id==='conference-day') conferenceDay=value;
  else if(id==='minimum-relevance') minimumRelevance=value;
  else if(id==='catalog-order') ordering=value;
  else if(id==='venue') pickedVenue=value;
  else if(id==='topic') pickedTopic=value;
  else if(id==='grade') pickedGrade=value;
  else return;
  shown=25;
  updateLibrary();
});

view.addEventListener('input',event=>{
  if(event.target.id==='query') {query=event.target.value.toLowerCase().trim();shown=25;updateLibrary();}
  if(event.target.id==='personal-query') {personalQuery=event.target.value.toLowerCase().trim();updateCollection();}
});

view.addEventListener('click',async event=>{
  if(event.target.closest('#more')) {shown+=25;updateLibrary();return;}
  const button=event.target.closest('button[data-action]');
  if(!button) return;
  const {action:job,id}=button.dataset;
  const paper=record(id);
  if(job==='export-day' && feed?.editions[id]) {
    showExport('研图 AI4S 每日三篇 · '+id,feed.editions[id].map(record),'阅读定位、方法借鉴和最小验证。');
    return;
  }
  if(job==='conference-today'||job==='conference-all') {
    conferenceDay=job==='conference-today'?currentDay():'';
    shown=25;
    updateLibrary();
    return;
  }
  if(job==='chat-paper'&&paper) {openChat({paper,catalog,savedId:savedFor(paper)?.id});return;}
  if(job==='parse-affiliation'&&paper) {await parseOne(paper);return;}
  if(job==='affiliation-pdf'&&paper) {chooseAffiliationPDF(paper);return;}
  if(job==='daily-affiliations'&&feed?.editions[id]) {
    startAffiliationQueue(feed.editions[id].map(record),job,'补齐推荐单位');return;
  }
  if(job==='priority-affiliations') {
    startAffiliationQueue(priorityAffiliationPapers(),job,'解析重点收藏单位');return;
  }
  if(job==='auto-affiliation-connect') {connectPaperAPI();return;}
  if(job==='export-paper' && paper) {showExport(title(paper),[paper]);return;}
  if(job==='export-collection') {
    const rows=selected.size?savedGroups().filter(({entry})=>selected.has(entry.id)):collectionRows();
    showExport('研图 AI4S · 文献清单',rows.map(({paper})=>paper));
    return;
  }
  if(job==='collect') {
    await collect({manual:true,batch:true,settings:ruleFrom(document.querySelector('#rule-form'))});
    return;
  }
  if(job==='new'||job==='attach') {filePicker(job==='attach'&&paper?{...paper,id}:paper);return;}
  if(job==='pdf'||job==='affiliation-source') {
    // Open the tab in the click gesture, before the asynchronous browser-storage read.
    const tab=window.open('about:blank','_blank');
    if(!tab) {notice('请允许此站点打开 PDF 标签页。');return;}
    tab.opener=null;
    try{
      const blob=await openPDF(id);
      if(!blob) throw Error('浏览器中没有找到这个 PDF。');
      const address=URL.createObjectURL(blob);
      tab.location.replace(address+(button.dataset.page?'#page='+encodeURIComponent(button.dataset.page):''));
      setTimeout(()=>URL.revokeObjectURL(address),5*60*1000);
    }catch(error){tab.close();notice(error.message);}
    return;
  }
  if(job==='remove'&&!window.confirm('移除这篇论文及当前浏览器保存的 PDF？')) return;
  button.disabled=true;
  try {
    if(job==='priority'&&paper) {
      const saved=savedFor(paper);
      const entry=await togglePriority(saved&&saved.id!==paper.id?{...paper,id:saved.id}:paper);
      personal.set(entry.id,entry);
      autoAffiliationOutcomes.delete(paper.id);
      notice(entry.priority?(autoAffiliationsEnabled()&&activeAffiliation(paper).status!=='confirmed'?
        '已标为重点收藏，通讯单位已加入核对队列。':'已加入文献库并标为重点待读。'):'已取消重点收藏。');
      runAutoAffiliations();
      if (document.querySelector('#library-list')) updateLibrary();
      else render();
    } else if(job==='remove') {
      const group=savedGroups().find(({entries})=>entries.some(entry=>entry.id===id));
      const ids=group?group.entries.map(entry=>entry.id):[id];
      await removePapers(ids);
      for (const key of ids) {personal.delete(key);selected.delete(key);}
      notice('已从我的文献库移除。');
      render();
    } else if(job==='save'&&paper) {
      if (savedFor(paper)) {notice("这篇论文已在文献库。");return;}
      personal.set(paper.id,await savePaper(paper));
      if (location.hash.startsWith("#paper/")) render();
      notice('题录已收藏，正在尝试保存公开 PDF。');
      const original=await fetchPublicPDF(paper);
      if(original) {
        if (personal.has(paper.id)) personal.set(paper.id,await savePDF(paper,original));
        notice('题录和原文 PDF 已保存在我的文献库。');
      } else {
        notice('题录已收藏。可打开原文下载后，在文献库点「添加 PDF」。');
      }
      if(location.hash.startsWith("#paper/")||location.hash==="#collection") render();
    }
  }catch(error){notice(error.message||'浏览器未能完成操作。');}
  finally{button.disabled=false;}
});

document.addEventListener('paper-api-connected',()=>{
  for (const [id,status] of autoAffiliationOutcomes) {
    if (status==='api'||status==='failed') autoAffiliationOutcomes.delete(id);
  }
  runAutoAffiliations();
});
window.addEventListener('online',()=>{
  for (const [id,status] of autoAffiliationOutcomes) {
    if (status==='failed') autoAffiliationOutcomes.delete(id);
  }
  runAutoAffiliations();
});
window.addEventListener('storage',event=>{
  if (event.key===autoAffiliationPreference) {
    updateAutoAffiliationStatus();
    runAutoAffiliations();
  }
});

window.addEventListener('hashchange',()=>{
  render();
  if(location.hash==='#main') document.querySelector('#main').focus();
  else window.scrollTo(0,0);
});

view.addEventListener('submit',async event=>{
  if (event.target.id==='home-ask') {
    event.preventDefault();
    openChat({catalog,draft:document.querySelector('#home-question').value.trim()});
    return;
  }
  if (event.target.id!=='rule-form') return;
  event.preventDefault();
  try {
    const settings=ruleFrom(event.target);
    const similar=['frequency','venue','grade','topic'].every(key=>(settings[key]||'')===(rule[key]||''));
    rule=storeRule(similar?{...rule,...settings}:settings);
    notice(settings.frequency?'定期收录规则已保存。':'自动收录已关闭。');
    renderCollection();
    if (settings.frequency) await collect();
  } catch (error) {notice(error.message);}
});

const exportDialog=document.querySelector('#export-dialog');
exportDialog.addEventListener('input',previewExport);
exportDialog.addEventListener('click',async event=>{
  const button=event.target.closest('[data-export]');
  if (!button) return;
  const article=draftArticle();
  const status=document.querySelector('#export-status');
  try {
    if (button.dataset.export==='html') {
      downloadArticle(article);
      status.textContent='已下载 HTML 文件。';
    } else {
      await copyArticle(article,button.dataset.export==='rich');
      status.textContent='已复制，可粘贴至微信公众平台编辑器。';
    }
  } catch {
    status.textContent='浏览器未允许写入剪贴板，可以下载 HTML。';
  }
});

const savedRequest=Promise.allSettled([
  listPapers().then(rows=>rows.forEach(entry=>personal.set(entry.id,entry))),
  listRelevance().then(rows=>rows.forEach(entry=>myRatings.set(entry.id,entry.value))),
]);

async function loadFeed() {
  const response=await fetch('./digest.json',{cache:'no-cache'});
  if (!response.ok) throw Error('Digest request failed');
  feed=await response.json();
  const ranked=Object.values(feed.cards);
  const priority=new Map(feed.editions[feed.today].map((id,index)=>[id,index]));
  ranked.sort((a,b)=>(priority.get(a.id)??4)-(priority.get(b.id)??4)||
    (b.kind==='已校读')-(a.kind==='已校读')||(b.year||0)-(a.year||0));
  papers=new Map(ranked.map(p=>[p.id,p]));
  for (const item of feed.catalog) if (!papers.has(item.id)) papers.set(item.id,item);
  catalog=[...papers.values()];
}

loadFeed().then(async()=>{
  await savedRequest;
  render();
  runAutoAffiliations();
  await collect();
}).catch(async()=>{
  await savedRequest;
  runAutoAffiliations();
  if(location.hash==='#collection'||location.hash.startsWith('#paper/')) {render();return;}
  view.innerHTML='<p class="loading">暂时无法载入清单。<a class="under" href="#collection">打开我的文献库</a></p>';
});

setInterval(async()=>{
  rule=readRule();
  if (!rule.frequency) return;
  try {await loadFeed();await collect();}
  catch { /* Keep the last successfully loaded feed until the next refresh. */ }
}, 20*60*1000);
