import {savePaper} from './library.js';

const settingsKey='ai4s-collection-rule-v1';
export const states=[['unread','待读'],['reading','在读'],['done','已读']];
export const dayOf=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(date);
const dayOffset=(day,amount)=>{
  const date=new Date(day+'T12:00:00+08:00');
  date.setUTCDate(date.getUTCDate()+amount);
  return dayOf(date);
};

export function readRule() {
  try {return JSON.parse(localStorage.getItem(settingsKey))||{};}
  catch {return {};}
}

export function storeRule(value) {
  localStorage.setItem(settingsKey,JSON.stringify(value));
  return value;
}

export function matches(paper,{topic,venue,grade}) {
  return (!topic || (paper.topics||[]).includes(topic)) &&
    (!venue || venue===paper.venue) &&
    (!grade || (paper.ccf?.status==='ranked' && grade===paper.ccf.grade));
}

export async function runCollection(rule,feed,items,isSaved,{manual=false,batch=false,onSaved}={}) {
  if (!feed?.today) return null;
  const day=feed.today;
  const last=rule.lastDay||'';
  const gap=rule.frequency==='weekly'?7:1;
  if (!manual && (!rule.frequency || last && day<dayOffset(last,gap))) return null;
  const coverage=dayOffset(day,1-(feed.collectionDays||90));
  const from=batch ? coverage : last ? [coverage,dayOffset(last,1)].sort().at(-1) : day;
  const selected=items.filter(paper=>{
    return paper.url && paper.discovered>=from && paper.discovered<=day && matches(paper,rule);
  });
  let count=0;
  for (const paper of selected) {
    if (isSaved(paper)) continue;
    const entry=await savePaper(paper);
    onSaved(entry);
    count++;
  }
  return {day,from,count,lastDay:day,lastCount:count,lastRun:new Date().toISOString()};
}
