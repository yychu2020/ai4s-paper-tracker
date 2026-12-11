
const databaseName = 'ai4s-personal-papers';
const pdfLimit = 35 * 1024 * 1024;
const relevanceKey = 'ai4s-personal-relevance-v1';
let openPromise;

function database() {
  if (!openPromise) openPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('papers', {keyPath:'id'});
      request.result.createObjectStore('pdfs');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('请关闭另一个正在更新文献库的页面。'));
  }).catch(error => {
    openPromise = undefined;
    throw error;
  });
  return openPromise;
}

async function transact(stores, mode, operation) {
  const db = await database();
  return new Promise((resolve,reject) => {
    const tx = db.transaction(stores,mode);
    let value;
    tx.oncomplete = () => resolve(value);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('浏览器保存失败。'));
    operation(tx, result => {value = result;});
  });
}

export async function listPapers() {
  const entries = await transact(['papers'],'readonly',(tx,done) => {
    const all = tx.objectStore('papers').getAll();
    all.onsuccess = () => done(all.result);
  });
  return entries.sort((a,b) => b.savedAt.localeCompare(a.savedAt));
}

function updatePaper(paper,changes) {
  return transact(['papers'],'readwrite',(tx,done) => {
    const catalogue=tx.objectStore('papers');
    const current=catalogue.get(paper.id);
    current.onsuccess = () => {
      const item=current.result || {id:paper.id,savedAt:new Date().toISOString(),hasPdf:false};
      const updated={...item,paper,...changes(item)};
      catalogue.put(updated);
      done(updated);
    };
  });
}

export function savePaper(paper) {
  return updatePaper(paper,()=>({}));
}

export function togglePriority(paper) {
  return updatePaper(paper,current=>current.priority?{priority:false}:{priority:true,status:'unread'});
}

function ratingsStorage() {
  const stored=JSON.parse(localStorage.getItem(relevanceKey)||'{}');
  return new Map(Object.entries(stored||{}).filter(([,value])=>Number.isInteger(value)&&value>=1&&value<=10));
}

export async function listRelevance() {
  return [...ratingsStorage()].map(([id,value])=>({id,value}));
}

export async function saveRelevance(id,value) {
  if (value!==null && (!Number.isInteger(value)||value<1||value>10)) throw Error('请选择 1–10 分。');
  const stored=ratingsStorage();
  if (value===null) stored.delete(id); else stored.set(id,value);
  localStorage.setItem(relevanceKey,JSON.stringify(Object.fromEntries(stored)));
}

export async function checkPDF(blob) {
  if (!blob || blob.size===0) throw Error('文件为空。');
  if (blob.size>pdfLimit) throw Error('单篇 PDF 上限为 35 MB。');
  const text=await blob.slice(0,1024).text();
  if (!text.includes('%PDF-')) throw Error('收到的文件无法识别为 PDF。');
  return blob.type==='application/pdf' ? blob : blob.slice(0,blob.size,'application/pdf');
}

export async function savePDF(paper, rawBlob) {
  const blob=await checkPDF(rawBlob);
  const item=await transact(['papers','pdfs'],'readwrite',(tx,done) => {
    const catalogue=tx.objectStore('papers');
    const current=catalogue.get(paper.id);
    current.onsuccess=()=>{
      const updated={...current.result,id:paper.id,paper,hasPdf:true,pdfBytes:blob.size,
        savedAt:current.result?.savedAt || new Date().toISOString()};
      catalogue.put(updated);
      tx.objectStore('pdfs').put(blob,paper.id);
      done(updated);
    };
  });
  if (navigator.storage?.persist) navigator.storage.persist().catch(()=>{});
  return item;
}

export function openPDF(id) {
  return transact(['pdfs'],'readonly',(tx,done) => {
    const request=tx.objectStore('pdfs').get(id);
    request.onsuccess=()=>done(request.result);
  });
}

export function setReadingStatus(id,status) {
  return transact(['papers'],'readwrite',(tx,done)=>{
    const store=tx.objectStore('papers');
    const request=store.get(id);
    request.onsuccess=()=>{
      if (!request.result) return;
      const entry={...request.result,status};
      store.put(entry);
      done(entry);
    };
  });
}

export function removePapers(ids) {
  return transact(['papers','pdfs'],'readwrite', tx => {
    const catalogue=tx.objectStore('papers');
    const files=tx.objectStore('pdfs');
    for (const id of ids) {
      catalogue.delete(id);
      files.delete(id);
    }
  });
}

const knownOrigins=new Set([
  'arxiv.org','export.arxiv.org','openreview.net','proceedings.mlr.press','proceedings.iclr.cc',
  'proceedings.neurips.cc','aclanthology.org','openaccess.thecvf.com','raw.githubusercontent.com',
  'ojs.aaai.org','ijcai.org','www.ijcai.org','github.com',
]);

function candidates(paper) {
  const result=new Set();
  if (paper.archive?.url?.startsWith('https://github.com/yychu2020/ai4s-paper-tracker/releases/download/')) result.add(paper.archive.url);
  if (paper.pdf) result.add(paper.pdf);
  if (paper.arxiv && /^(?:\d{4}\.\d{4,5}|[a-z-]+\/\d{7})$/i.test(paper.arxiv)) {
    result.add('https://arxiv.org/pdf/'+paper.arxiv);
  }
  if (paper.url) {
    const pmlr=/^https:\/\/proceedings\.mlr\.press\/(v\d+)\/([a-z0-9-]+)\.html$/i.exec(paper.url);
    if (pmlr) result.add('https://raw.githubusercontent.com/mlresearch/'+pmlr[1]+'/main/assets/'+pmlr[2]+'/'+pmlr[2]+'.pdf');
  }
  return [...result];
}

async function downloadOne(address,signal) {
  const parsed=new URL(address);
  if (parsed.protocol!=='https:' || parsed.username || parsed.password || !knownOrigins.has(parsed.hostname)) return null;
  const response=await fetch(parsed,{credentials:'omit',mode:'cors',signal});
  if (!response.ok || !response.body) return null;
  if (Number(response.headers.get('Content-Length'))>pdfLimit) {
    await response.body.cancel();
    return null;
  }
  const stream=response.body.getReader();
  const parts=[];
  let size=0;
  try {
    for (;;) {
      const part=await stream.read();
      if (part.done) break;
      size+=part.value.length;
      if (size>pdfLimit) {
        await stream.cancel();
        return null;
      }
      parts.push(part.value);
    }
  } finally {
    stream.releaseLock();
  }
  return checkPDF(new Blob(parts,{type:'application/pdf'}));
}

export async function fetchPublicPDFRecord(paper,timeout=9000) {
  for (const candidate of candidates(paper)) {
    try {
      const blob=await downloadOne(candidate,AbortSignal.timeout(timeout));
      if (blob) return {blob,href:candidate};
    } catch { /* The source may require opening the PDF in a separate tab. */ }
  }
  return null;
}

export async function fetchPublicPDF(paper) {
  return (await fetchPublicPDFRecord(paper))?.blob||null;
}
