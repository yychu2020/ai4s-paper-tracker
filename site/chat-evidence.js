const sourceCache=new Map();
const vendor=new URL('./vendor/pdfjs/',import.meta.url);
const BRAID=[
  [/通讯作者|署名机构|作者单位|通讯单位/i,'corresponding author correspondence affiliation institution university laboratory'],
  [/原子间势|机器学习势|原子势|势函数|mlip/i,'interatomic potential atomistic force field mlip'],
  [/图神经|图网络|\bgnns?\b/i,'graph neural network message passing gnn'],
  [/等变|旋转|球谐|张量/i,'equivariant rotational spherical harmonics tensor'],
  [/势垒|过渡态|反应路径|催化表面/i,'barrier transition state reaction path catalysis surface reaction'],
  [/长程|远程|图重连|过度压缩/i,'long range oversquashing graph rewiring global attention'],
  [/吸附|吸附物|催化/i,'catalysis adsorption adsorbate catalyst'],
  [/能量|力误差|精度|验证|消融/i,'energy forces accuracy benchmark evaluation ablation'],
  [/增强采样|自由能|稀有事件/i,'enhanced sampling free energy rare event'],
  [/扩散|构象|生成/i,'diffusion conformer generative'],
  [/高体阶|多体/i,'many body high order tensor product'],
];
const STOP=new Set('a an and are as by can does for from how in into is of on or paper research that the their this to used using what which with would you'.split(' '));
const normalized=text=>String(text||'').normalize('NFKC').toLowerCase();

function lex(text) {
  const source=normalized(text);
  const english=source.match(/[a-z0-9][a-z0-9+_.-]*/g)||[];
  const cjk=(source.match(/[\u3400-\u9fff]+/g)||[]).flatMap(word=>Array.from(word.slice(1),(letter,index)=>word[index]+letter));
  return [...new Set([...english.filter(word=>word.length>1&&!STOP.has(word)),...cjk])];
}

function queryTerms(question) {
  const weighted=new Map();
  for (const [when,words] of BRAID)
    if (when.test(question)) for (const value of lex(words)) weighted.set(value,0.48);
  for (const value of lex(question)) weighted.set(value,1);
  return weighted;
}

function overlap(text,terms) {
  const tokens=new Set(lex(text));
  let score=0;
  for (const [token,weight] of terms) if (tokens.has(token) || (/^[a-z]/.test(token) && tokens.has(token+'s'))) score+=weight;
  return score;
}

export function rankPapers(question,papers,index,limit=10) {
  const terms=queryTerms(question);
  const target=normalized(question);
  const gnn=/图神经|图方法|等变|消息传递|\bgnn/i.test(question);
  const interest=/原子间势|机器学习势|原子势|\bmlip|interatomic|力误差/i.test(question);
  return papers.map(paper=>{
    const head=[paper.title,paper.zh,paper.arxiv,paper.doi,paper.authors,paper.url].filter(Boolean).join(' ');
    const tags=[paper.tag,...(paper.topics||[]),...(paper.gnn_signals||[])].join(' ');
    const middle=[index[paper.id]?.abstract,paper.fact,paper.transfer,paper.experiment].filter(Boolean).join(' ');
    const short=normalized(paper.title);
    const match=overlap(head,terms)*4.2+overlap(tags,terms)*1.8+overlap(middle,terms)*1.2;
    const trackBoost=paper.gnn_track&&gnn?(interest&&paper.gnn_track==='potential'?3:1.7):0;
    const titleMatch=short.length>=12&&target.includes(short)?20:0;
    return {paper,score:match+trackBoost+titleMatch};
  }).filter(item=>item.score>0.7).sort((a,b)=>b.score-a.score||
    Number(Boolean(index[b.paper.id]?.document))-Number(Boolean(index[a.paper.id]?.document))).slice(0,limit).map(item=>item.paper);
}

export function paperMeta(paper,index) {
  const title=paper.zh||paper.title;
  const summary=index[paper.id]?.abstract;
  const metadata=[paper.title,paper.authors,paper.venue,paper.year,paper.track,paper.arxiv,
    paper.published||paper.arxiv_published,...(paper.topics||[]),...(paper.gnn_signals||[])].filter(Boolean).join(' · ');
  const sources=[{title,label:'题录',text:metadata,href:paper.url||paper.pdf}];
  if (summary) sources.push({title,label:'公开摘要',text:summary,href:paper.url||paper.pdf});
  if (paper.fact||paper.transfer) {
    const comments=[paper.fact&&'站内阅读笔记：'+paper.fact,paper.transfer&&'迁移假设：'+paper.transfer,
      paper.experiment&&'最小验证建议：'+paper.experiment].filter(Boolean).join('\n');
    sources.push({title,label:'站内研读笔记',text:comments,href:paper.evidence||paper.url||paper.pdf});
  }
  return sources;
}

export function pageEvidence(document,paper,question,limit=7) {
  const phrases=queryTerms(question);
  const exact=/第\s*(\d+)\s*页|\bpage\s*(\d+)\b/i.exec(question);
  const pageNumber=exact?Number(exact[1]||exact[2]):0;
  const candidates=[];
  for (const [page,value] of document.pages) {
    const text=String(value||'');
    for(let start=0;start<text.length;start+=970) {
      const passage=text.slice(start,start+1160);
      if (passage.length<40 && start) continue;
      const relevance=overlap(passage,phrases)+(page===pageNumber?60:0);
      candidates.push({page,passage,relevance,start});
    }
  }
  candidates.sort((a,b)=>b.relevance-a.relevance||a.page-b.page||a.start-b.start);
  const selected=[], byPage=new Map();
  for (const item of candidates) {
    if (selected.length===limit) break;
    const count=byPage.get(item.page)||0;
    if (count>=(item.page===pageNumber?3:2)) continue;
    byPage.set(item.page,count+1);
    selected.push(item);
  }
  return selected.map(({page,passage})=>({
    title:paper.zh||paper.title,label:'PDF 第 '+page+' 页',text:passage,
    href:document.href?document.href.split('#')[0]+'#page='+page:'',page,
  }));
}

export async function publicDocument(paper,index) {
  const key=index[paper.id]?.document;
  if (!/^[0-9a-f]{64}$/.test(key||'')) return null;
  if (!sourceCache.has(key)) sourceCache.set(key,
    fetch(new URL('./qa-documents/'+key+'.json',import.meta.url),{signal:AbortSignal.timeout(8000)})
      .then(async response=>{
        if(!response.ok) return null;
        const data=await response.json();
        return Array.isArray(data.pages)&&data.pages.length?{...data,href:data.original}:null;
      }).catch(()=>null)
  );
  const doc=await sourceCache.get(key);
  if (!doc) sourceCache.delete(key);
  return doc;
}

export async function parsePDF(blob,href,progress=()=>{},{firstPages=180,lastPages=0}={}) {
  const pdfjs=await import(new URL('pdf.min.mjs',vendor).href);
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',vendor).href;
  const task=pdfjs.getDocument({
    data:new Uint8Array(await blob.arrayBuffer()),
    cMapUrl:new URL('cmaps/',vendor).href,cMapPacked:true,
    standardFontDataUrl:new URL('standard_fonts/',vendor).href,
    wasmUrl:new URL('wasm/',vendor).href,isEvalSupported:false,enableXfa:false,
    disableFontFace:true,stopAtErrors:false,
  });
  try {
    const doc=await task.promise;
    const pages=[];
    const first=Math.min(doc.numPages,firstPages);
    const indexes=Array.from({length:first},(_,index)=>index+1);
    for(let page=Math.max(first+1,doc.numPages-lastPages+1);page<=doc.numPages;page++) indexes.push(page);
    for (const [index,page] of indexes.entries()) {
      const item=await doc.getPage(page);
      try {
        const parts=await item.getTextContent();
        const value=parts.items.map(token=>token.str||'').join(' ').replace(/\s+/g,' ').trim();
        if(value.length>=12) pages.push([page,value.slice(0,9000)]);
      } finally {item.cleanup();}
      if (index+1===indexes.length || (index+1)%6===0) progress(index+1,indexes.length);
    }
    if (!pages.length) throw new Error('没有读到可检索文本。扫描版请先做 OCR，再选择 PDF。');
    return {pages,href,limit:indexes.length,totalPages:doc.numPages};
  } finally {await task.destroy();}
}
