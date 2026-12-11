const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[char]));
const safeURL=value=>{
  try {const url=new URL(value);return url.protocol==='https:'?url.href:'';}
  catch {return '';}
};
const labels=[['原文怎么读','place'],['可借鉴方法','transfer'],['最小验证','experiment'],['适配条件','caveat']];
const bodyStyle='font-family:Arial,"PingFang SC","Microsoft Yahei",sans-serif;color:#24374b;line-height:1.7;font-size:15px;';
const line=(text)=>'<p style="margin:6px 0 10px;">'+esc(text)+'</p>';
const urlLink=(value,text)=>{
  const url=safeURL(value);
  return url?'<a href="'+esc(url)+'" style="color:#28588b;text-decoration:underline;">'+esc(text)+'</a>':'';
};

export function makeArticle(title, papers, {includeAI=true, intro=''}={}) {
  const parts=[title];
  if (intro) parts.push(intro);
  const cards=papers.map(paper=>{
    const heading=paper.zh||paper.title;
    const source=[paper.venue,paper.year,paper.track,paper.ccf?.status==='ranked'&&'CCF '+paper.ccf.grade].filter(Boolean).join(' · ');
    const dates=[paper.published&&'论文上线 '+paper.published,paper.arxiv_published&&paper.arxiv_published!==paper.published&&'arXiv '+paper.arxiv_published,
      paper.discovered&&'本站收录 '+paper.discovered].filter(Boolean).join(' · ');
    parts.push(heading,...[paper.zh&&paper.title,source,dates,paper.authors].filter(Boolean));
    let html='<section style="margin:22px 0;padding:15px 16px;background-color:#f3f7fc;border-left:3px solid #6087b1;">'+
      '<h2 style="font-size:18px;color:#194979;margin:0 0 7px;">'+esc(heading)+'</h2>'+
      [paper.zh&&paper.title,source,dates,paper.authors].filter(Boolean).map(line).join('');
    for (const [label,key] of labels) {
      if (!paper[key]) continue;
      parts.push(label+'　'+paper[key]+(key==='place'&&safeURL(paper.evidence)?' '+safeURL(paper.evidence):''));
      html+='<p style="margin:12px 0 5px;"><strong style="color:#194979;">'+label+'</strong><br>'+
        (key==='place' ? urlLink(paper.evidence,paper[key])||esc(paper[key]) : esc(paper[key]))+'</p>';
    }
    if (includeAI && paper.ai) {
      const explanation=[['方法',paper.ai.method],['迁移假设',paper.ai.transfer],['验证',paper.ai.validation],['限制',paper.ai.limits]].filter(([,v])=>v);
      parts.push('GLM 分析 · '+paper.ai.model,...explanation.map(([label,value])=>label+'　'+value));
      html+=line('GLM 分析 · '+paper.ai.model)+explanation.map(([label,value])=>line(label+'　'+value)).join('');
      const sources=(paper.ai.sources||[]).filter(entry=>safeURL(entry.url));
      parts.push(...sources.map(entry=>entry.label+' '+safeURL(entry.url)));
      html+='<p>'+sources.map(entry=>urlLink(entry.url,entry.label)).join(' · ')+'</p>';
    }
    const links=[['来源题录',paper.url],['原文 PDF',paper.pdf],['GitHub PDF',paper.archive?.url]].filter(([,url])=>safeURL(url));
    parts.push(...links.map(([label,url])=>label+' '+safeURL(url)),'');
    return html+'<p style="margin:12px 0 0;">'+links.map(([label,url])=>urlLink(url,label)).join(' · ')+'</p></section>';
  }).join('');
  const html='<section style="'+bodyStyle+'"><h1 style="font-size:24px;color:#173b63;">'+esc(title)+'</h1>'+
    (intro?line(intro):'')+cards+'</section>';
  return {title,html,text:parts.join('\n')};
}

export async function copyArticle(article, rich=true) {
  if (rich) {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html':new Blob([article.html],{type:'text/html'}),
      'text/plain':new Blob([article.text],{type:'text/plain'}),
    })]);
  } else await navigator.clipboard.writeText(article.text);
}

export function downloadArticle(article) {
  const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>'+esc(article.title)+'</title>'+
    '<body style="max-width:740px;margin:24px auto;padding:0 16px;">'+article.html+'</body></html>';
  const anchor=document.createElement('a');
  anchor.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=UTF-8'}));
  anchor.download=article.title.replace(/[\\/:*?"<>|]+/g,'-').slice(0,65)+'.html';
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),60000);
}
