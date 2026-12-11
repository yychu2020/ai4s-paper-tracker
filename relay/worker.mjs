const PAGE_ORIGIN = 'https://yychu2020.github.io';
const UPSTREAM = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const LIMIT = 57000;

function headers() {
  return {
    'Access-Control-Allow-Origin': PAGE_ORIGIN,
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-AI4S-Key',
    'Access-Control-Max-Age': '600',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=UTF-8',
    'Vary': 'Origin',
  };
}

function json(value, status=200) {
  return new Response(JSON.stringify(value),{status,headers:headers()});
}

async function readBounded(request) {
  if (+request.headers.get('Content-Length') > LIMIT || !request.body) return null;
  const reader=request.body.getReader();
  const decoder=new TextDecoder();
  let length=0, text='';
  try {
    for (;;) {
      const part=await reader.read();
      if (part.done) return JSON.parse(text+decoder.decode());
      length+=part.value.byteLength;
      if (length > LIMIT) {
        await reader.cancel();
        return null;
      }
      text+=decoder.decode(part.value,{stream:true});
    }
  } finally {reader.releaseLock();}
}

export default {
  async fetch(request) {
    const {pathname}=new URL(request.url);
    if (request.method==='GET' && (pathname==='/' || pathname==='/health')) {
      return json({service:'ai4s-paper-dialog',status:'ok'});
    }
    if (pathname!=='/chat') return json({error:'路由不存在。'},404);
    if (request.headers.get('Origin')!==PAGE_ORIGIN) return json({error:'请从研图 AI4S 网站调用。'},403);
    if (request.method==='OPTIONS') return new Response(null,{status:204,headers:headers()});
    if (request.method!=='POST') return json({error:'请使用 POST。'},405);
    const key=request.headers.get('X-AI4S-Key')||'';
    if (!/^[A-Za-z0-9_.-]{12,220}$/.test(key)) return json({error:'请输入有效的智谱 API Key。'},401);
    let input;
    try {input=await readBounded(request);}
    catch {return json({error:'请求格式无效。'},400);}
    const roles=new Set(['system','user','assistant']);
    if (!input || typeof input.model!=='string' || !/^glm-[a-z0-9.-]{1,60}$/i.test(input.model) ||
        !Array.isArray(input.messages) || input.messages.length<2 || input.messages.length>12 ||
        input.messages.some(item=>!item || !roles.has(item.role) || typeof item.content!=='string' || item.content.length>35000)) {
      return json({error:'问题或证据的格式无效，或超过长度限制。'},400);
    }
    try {
      const requestBody={
        model:input.model, messages:input.messages.map(({role,content})=>({role,content})),
        max_tokens:1650, temperature:0.2, thinking:{type:'disabled'}, stream:false,
      };
      const response=await fetch(UPSTREAM,{
        method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        redirect:'manual',body:JSON.stringify(requestBody),signal:AbortSignal.timeout(55000),
      });
      if (response.status>=300 && response.status<400) return json({error:'智谱接口返回了重定向。'},502);
      if (!response.ok) {
        const statuses={
          400:'智谱未能处理请求，请检查模型名称或缩短问题。',
          401:'智谱未接受该 API Key。',403:'这个 API Key 无法使用所选模型。',
          429:'智谱请求已达限额或频率上限，请稍后重试。',
        };
        return json({error:statuses[response.status]||'智谱服务暂时不可用，请重试。'},
          response.status<500?response.status:502);
      }
      const payload=await response.json();
      const choice=payload.choices?.[0];
      if (typeof choice?.message?.content!=='string' || !choice.message.content.trim())
        return json({error:'模型没有返回正文，试试缩短问题或更换模型。'},502);
      return json({content:choice.message.content.slice(0,14000),truncated:choice.finish_reason==='length'});
    } catch {
      return json({error:'连接智谱服务超时或失败，请稍后重试。'},502);
    }
  },
};
