
import {listPapers, savePaper, savePDF, openPDF, removePaper, fetchPublicPDF, checkPDF} from './library.js';

const view = document.querySelector('#view');
const message = document.querySelector('#notice');
const names = ['精读', '跨领域借鉴', '值得观察'];
const featuredTopics = ['AI4S 与科学发现','科学智能体与科研工具','增强采样','生成式扩散','流匹配与生成流','原子势与等变图网络','反应路径与催化','材料与分子逆向设计'];
const personal = new Map();
let feed, papers = new Map(), catalog = [];
let shown = 25, query = '', pickedVenue = '', pickedTopic = '', pickedGrade = '', conferenceOnly = false;
let personalQuery = '';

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
const record = id => papers.get(id) || personal.get(id)?.paper;
const topicLinks = values => values.map(topic => '<a class="chip topic" href="' + topicURL(topic) + '">' + escape(topic) + '</a>').join('');
const footer = () => '<footer class="footer">' +
  link('https://github.com/yychu2020/ai4s-paper-tracker','GitHub 项目') +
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

function chips(paper,includeEvidence=true) {
  return '<div class="chips"><span class="chip">' + escape(paper.venue) + ' ' + escape(paper.year) + '</span>' +
    '<span class="chip soft">' + escape(paper.track) + '</span><span class="chip">' + escape(paper.tag) + '</span>' + gradeChip(paper) +
    topicLinks((paper.topics || []).filter(topic=>topic!==paper.tag).slice(0,3)) +
    (includeEvidence && paper.evidence ? '<span class="chip ' + (paper.kind==='已校读'?'soft':'gold')+'">'+escape(paper.kind)+'</span>' : '') + '</div>';
}

function action(name,label,id,style='') {
  return '<button type="button" class="button ' + style + '" data-action="' + name +
    '" data-id="' + escape(id) + '">' + label + '</button>';
}

function saveButton(paper,style='') {
  const saved=personal.get(paper.id);
  return saved ? '<a class="button '+style+'" href="#collection">已加入文献库</a>' :
    action('save','加入文献库',paper.id,style);
}

function pickCard(paper,index) {
  const detail=paperURL(paper.id);
  return '<article class="paper"><header class="paper-head"><div><div class="slot">' + names[index] +
    '</div><h3><a href="' + detail + '">' + escape(title(paper)) + '</a></h3>' +
    (paper.zh ? '<p class="en" lang="en">' + escape(paper.title) + '</p>' : '') + chips(paper) +
    '</div><div class="links"><a class="button" href="' + detail + '">阅读详情</a></div></header>' +
    '<div class="fields"><div class="field"><strong>先读哪一节</strong>' + link(paper.evidence,paper.place) +
    '</div><div class="field"><strong>能借鉴什么</strong><p>' + escape(paper.transfer) +
    '</p></div><div class="field"><strong>最小验证</strong><p>' + escape(paper.experiment) + '</p></div></div></article>';
}

function sources() {
  const fields=Object.entries(feed.venues).map(([name,venue])=>{
    const info=feed.sources[name];
    let status='尚待首次同步';
    if(info?.ok) status=info.checked+' · '+info.kept+' 篇候选';
    else if(info?.last_success) status='上次成功 '+info.last_success;
    else if(info) status=info.checked+' · 本次同步失败';
    return '<div><strong>' + link(venue.url,name) + '</strong><p>' + escape(status) + '</p></div>';
  });
  return '<details class="box sources"><summary>来源与同步状态</summary><div class="source-grid">' +
    fields.join('') + '</div><p class="secondary">GitHub Actions 每天 07:08（北京时间）启动更新。</p></details>';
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
    '<a class="under" href="#conferences">会议 AI4S</a></div><div class="heading-row"><h2>每日三篇</h2><span>原文证据 · 迁移方法 · 实验卡</span></div>' +
    '<div class="list">' + cards.map(pickCard).join('') + '</div>' + sources() + footer();
}

function renderArchive() {
  view.innerHTML='<header class="page-heading"><h1>往期清单</h1><p>按日期回看已发布的每日三篇。</p></header><div class="list">' +
    Object.keys(feed.editions).sort().reverse().map(day=>
      '<a class="archive-row" href="#day/' + escape(day) + '"><strong>' + escape(day) + '</strong><span>' +
      feed.editions[day].map(id=>escape(title(record(id)))).join(' · ')+'</span></a>'
    ).join('')+'</div>'+sources()+footer();
}

function listRow(paper) {
  return '<article class="box library-row"><div><h2><a href="'+paperURL(paper.id)+'">'+escape(title(paper))+'</a></h2>' +
    (paper.zh?'<p class="en" lang="en">'+escape(paper.title)+'</p>':'')+chips(paper) +
    '</div><div class="links"><a class="button" href="'+paperURL(paper.id)+'">'+(paper.evidence?'阅读详情':'查看题录')+'</a>'+
    saveButton(paper)+'</div></article>';
}

function searchable(p) {
  return [p.zh,p.title,p.authors,p.tag,p.arxiv,p.doi,...(p.topics||[])].filter(Boolean).join(' ').toLowerCase();
}

function updateLibrary() {
  const rows = catalog.filter(p =>
    (!conferenceOnly || Boolean(feed.venues[p.venue]?.grade)) &&
    (!pickedVenue || pickedVenue===p.venue) &&
    (!pickedTopic || (p.topics||[]).includes(pickedTopic)) &&
    (!pickedGrade || (pickedGrade==='none' ? p.ccf?.status!=='ranked' : p.ccf?.status==='ranked'&&p.ccf.grade===pickedGrade)) &&
    (!query || searchable(p).includes(query)));
  const target=document.querySelector('#library-list');
  target.innerHTML=rows.slice(0,shown).map(listRow).join('')||'<p class="loading">没有符合条件的论文。</p>';
  if(rows.length>shown) target.insertAdjacentHTML('beforeend','<p><button class="button" type="button" id="more">加载更多</button></p>');
  document.querySelector('#library-count').textContent=rows.length+' 篇';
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

function renderLibrary() {
  const venues=Object.entries(feed.venues).filter(([,v])=>!conferenceOnly||v.grade).map(([name,v])=>[name,v.grade?name+' · '+v.grade:name]);
  view.innerHTML='<header class="page-heading"><h1>'+(conferenceOnly?'会议 AI4S':'论文目录')+
    '</h1><p>'+(conferenceOnly?'按科学主题筛选各会议论文。CCF 等级引用 2026 第七版，按已核实的论文轨道显示。':'查找校读卡和近期采集到的公开题录。')+'</p></header>'+
    (conferenceOnly?conferenceDirectory():'')+
    '<div class="filters full"><label>关键词<input id="query" type="search" placeholder="论文名、方法、作者或 DOI" value="'+escape(query)+'"></label>'+
    '<label>来源<select id="venue">'+options(venues,pickedVenue,'全部来源')+'</select></label>'+
    '<label>主题<select id="topic">'+options(feed.topics,pickedTopic,'全部主题')+'</select></label>'+
    '<label>CCF 等级<select id="grade">'+options(['A','B','C',['none','无适用或待核实']],pickedGrade,'全部等级')+'</select></label></div>'+
    '<div class="heading-row"><h2>论文</h2><span id="library-count"></span></div><div class="list" id="library-list"></div>'+
    (conferenceOnly?sources():'')+footer();
  updateLibrary();
}

function updateCollection() {
  const rows=[...personal.values()].filter(item=>!personalQuery||searchable(record(item.id)).includes(personalQuery));
  document.querySelector('#collection-count').textContent=rows.length+' 篇';
  document.querySelector('#collection-list').innerHTML=rows.map(item=>{
    const p=record(item.id);
    return '<article class="box library-row"><div><h2><a href="'+paperURL(p.id)+'">'+escape(title(p))+'</a></h2>'+
      chips(p,false)+'<p class="secondary">'+(item.hasPdf?'原文 PDF 已保存在此浏览器':'题录已收藏 · 可添加原文')+'</p></div><div class="links">'+
      (item.hasPdf?action('pdf','打开已保存 PDF',p.id,'primary'):action('attach','添加 PDF',p.id,'primary'))+
      (!item.hasPdf&&p.pdf?link(p.pdf,'原文 PDF','button'):'')+action('remove','移除',p.id,'quiet')+'</div></article>';
  }).join('')||'<p class="loading">'+(personal.size?'没有符合条件的收藏。':'在论文详情点「加入文献库」，也可导入已有 PDF。')+'</p>';
}

function renderCollection() {
  view.innerHTML='<header class="page-heading"><h1>我的文献库</h1><p>题录和 PDF 保存在当前浏览器。更换设备或清除站点数据时，文件需要重新导入。</p></header>'+
    '<div class="collection-tools"><label>搜索文献<input id="personal-query" type="search" value="'+escape(personalQuery)+'"></label>'+
    action('new','导入本地 PDF','','primary')+'</div><div class="heading-row"><h2>收藏论文</h2><span id="collection-count"></span></div>'+
    '<div id="collection-list" class="list"></div>'+footer();
  updateCollection();
}

function panel(label,body) {
  return '<section class="box article-box"><h2>'+label+'</h2><p>'+escape(body)+'</p></section>';
}

function aiPanel(paper) {
  const ai=paper.ai;
  if(!ai) return panel('GLM 分析','这篇暂未生成 GLM 分析，可先查看原文定位和实验卡。');
  const sections=[['方法与证据','method'],['可迁移假设','transfer'],['最小对照实验','validation'],['适用条件','limits']];
  return '<section class="box article-box ai-box"><h2>GLM 分析</h2><p class="secondary">' +
    escape(ai.model+' · '+ai.basis+' · '+ai.date)+'</p>'+sections.map(([label,key])=>'<p><strong class="label">'+label+'</strong>'+
    escape(ai[key])+'</p>').join('')+'<div class="links">'+ai.sources.map(s=>link(s.url,s.label,'button')).join('')+'</div></section>';
}

function renderPaper(id) {
  const p=record(id);
  if(!p) {
    view.innerHTML='<p class="loading">未找到这篇论文。<a class="under" href="#library">查看论文目录</a></p>';
    return;
  }
  const saved=personal.get(id);
  const related=(p.related||[]).map(record).filter(Boolean);
  const details='<section class="box article-box"><h2>研读原文</h2>'+
    (p.evidence?'<p class="evident">'+escape(p.kind)+'</p><p>'+link(p.evidence,p.place)+'</p><p>'+escape(p.fact)+'</p>':'')+
    '<div class="links">'+saveButton(p,'primary')+
    (saved?.hasPdf?action('pdf','打开已保存 PDF',p.id):saved?action('attach','添加 PDF',p.id):'')+
    link(p.url,'来源题录','button')+link(p.pdf,'打开原文 PDF','button')+
    (p.arxiv?link('https://arxiv.org/abs/'+encodeURI(p.arxiv),'arXiv 版本','button'):'')+'</div>'+
    (p.authors?'<p class="muted">'+escape(p.authors)+'</p>':'')+'</section>';
  const analysis=p.evidence?'<div class="stack">'+panel('迁移假设',p.transfer)+panel('适配难点',p.caveat)+
    panel('最小验证',p.experiment)+aiPanel(p)+panel('继续验证的条件',p.decision)+
    (related.length?'<section class="box article-box"><h2>相近工作</h2><ul>'+related.map(item=>
      '<li><a class="under" href="'+paperURL(item.id)+'">'+escape(title(item))+'</a><p class="secondary">'+
      escape(item.fact)+'</p></li>').join('')+'</ul></section>':'')+'</div>':'';
  view.innerHTML='<div class="links"><a class="button" href="#library">论文目录</a><a class="button" href="#collection">我的文献库</a></div>'+
    '<header class="page-heading"><h1>'+escape(title(p))+'</h1>'+(p.zh?'<p class="en" lang="en">'+escape(p.title)+'</p>':'')+
    chips(p)+'</header><div class="detail">'+details+analysis+'</div>'+footer();
}

function render() {
  const [kind,param]=location.hash.slice(1).split('/');
  if(!feed && kind!=='collection' && kind!=='paper') return;
  let key='';
  try {key=decodeURIComponent(param||'');} catch{}
  const route=({archive:'archive',library:'library',conferences:'conferences',collection:'collection',paper:'library'})[kind]||'today';
  for(const item of document.querySelectorAll('[data-route]')) {
    if(item.dataset.route===route) item.setAttribute('aria-current','page'); else item.removeAttribute('aria-current');
  }
  if(kind==='library'||kind==='conferences') {
    conferenceOnly=kind==='conferences';
    if(conferenceOnly) {
      pickedVenue=feed.venues[key]?.grade?key:'';
      pickedTopic='';
    } else {
      pickedTopic=feed.topics.includes(key)?key:'';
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
  const {id,value}=event.target;
  if(id==='issue-date') {location.hash='#day/'+value;return;}
  if(id==='venue') pickedVenue=value;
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
  if(job==='new'||job==='attach') {filePicker(paper);return;}
  if(job==='pdf') {
    // Open the tab in the click gesture, before the asynchronous browser-storage read.
    const tab=window.open('about:blank','_blank');
    if(!tab) {notice('请允许此站点打开 PDF 标签页。');return;}
    tab.opener=null;
    try{
      const blob=await openPDF(id);
      if(!blob) throw Error('浏览器中没有找到这个 PDF。');
      const address=URL.createObjectURL(blob);
      tab.location.replace(address);
      setTimeout(()=>URL.revokeObjectURL(address),5*60*1000);
    }catch(error){tab.close();notice(error.message);}
    return;
  }
  if(job==='remove'&&!window.confirm('移除这篇论文及当前浏览器保存的 PDF？')) return;
  button.disabled=true;
  try {
    if(job==='remove') {
      await removePaper(id);
      personal.delete(id);
      notice('已从我的文献库移除。');
      render();
    } else if(job==='save'&&paper) {
      personal.set(id,await savePaper(paper));
      notice('题录已收藏，正在尝试保存公开 PDF。');
      const original=await fetchPublicPDF(paper);
      if(original) {
        personal.set(id,await savePDF(paper,original));
        notice('题录和原文 PDF 已保存在我的文献库。');
      } else {
        notice('题录已收藏。可打开原文下载后，在文献库点「添加 PDF」。');
      }
      render();
    }
  }catch(error){notice(error.message||'浏览器未能完成操作。');}
  finally{button.disabled=false;}
});

window.addEventListener('hashchange',()=>{
  render();
  if(location.hash==='#main') document.querySelector('#main').focus();
  else window.scrollTo(0,0);
});

const savedRequest=listPapers().then(rows=>rows.forEach(entry=>personal.set(entry.id,entry))).catch(()=>{});
fetch('./digest.json',{cache:'no-cache'}).then(response=>{
  if(!response.ok) throw Error('Digest request failed');
  return response.json();
}).then(async value=>{
  feed=value;
  const ranked=Object.values(feed.cards);
  const priority=new Map(feed.editions[feed.today].map((id,index)=>[id,index]));
  ranked.sort((a,b)=>(priority.get(a.id)??4)-(priority.get(b.id)??4)||
    (b.kind==='已校读')-(a.kind==='已校读')||(b.year||0)-(a.year||0));
  papers=new Map(ranked.map(p=>[p.id,p]));
  for(const item of feed.catalog) if(!papers.has(item.id)) papers.set(item.id,item);
  catalog=[...papers.values()];
  await savedRequest;
  render();
}).catch(async()=>{
  await savedRequest;
  if(location.hash==='#collection'||location.hash.startsWith('#paper/')) {
    render();
    return;
  }
  view.innerHTML='<p class="loading">暂时无法载入清单。<a class="under" href="#collection">打开我的文献库</a></p>';
});
