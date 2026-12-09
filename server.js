const http = require('node:http');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 3000);
const ALLOWED = new Set(['al3sk.online', 'www.al3sk.online']);
const TARGET = 'https://al3sk.online';
const PREFIX = '/tunnel';

function safeTarget(raw) {
  let u;
  try { u = new URL(raw, TARGET); } catch { return null; }
  if (u.protocol !== 'https:' || !ALLOWED.has(u.hostname) || u.username || u.password) return null;
  return u;
}
function rewriteUrl(raw, base) {
  if (!raw || /^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(raw.trim())) return raw;
  const u = safeTarget(new URL(raw, base).href);
  return u ? PREFIX + u.pathname + u.search + u.hash : raw;
}
function rewriteHtml(html, base) {
  return html
    .replace(/\b(href|src|action|poster|data-src|data-url)=(["'])(.*?)\2/gi, (m,a,q,v) => a+'='+q+rewriteUrl(v,base)+q)
    .replace(/url\((['"]?)(.*?)\1\)/gi, (m,q,v) => 'url('+q+rewriteUrl(v,base)+q+')')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<head(\s[^>]*)?>/i, m => m+'<base href="'+PREFIX+'/">');
}
function rewriteCss(css, base) {
  return css.replace(/url\((['"]?)(.*?)\1\)/gi, (m,q,v) => 'url('+q+rewriteUrl(v,base)+q+')')
    .replace(/@import\s+(["'])(.*?)\1/gi, (m,q,v) => '@import '+q+rewriteUrl(v,base)+q);
}
function rewritePlaylist(text, base) {
  return text.split(/\r?\n/).map(line => {
    const t=line.trim();
    if (!t) return line;
    if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (m,v) => 'URI="'+rewriteUrl(v,base)+'"');
    return rewriteUrl(t,base);
  }).join('\n');
}
const server = http.createServer(async (req,res) => {
  if (req.url === '/health') {
    res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'});
    return res.end(JSON.stringify({ok:true,service:'MO Tunnel',mode:'restricted-source-proxy'}));
  }
  if (req.url === '/' || req.url === '/tunnel' || req.url === '/tunnel/') {
    res.writeHead(302,{location:PREFIX+'/'});
    return res.end();
  }
  if (!req.url.startsWith(PREFIX+'/')) {
    res.writeHead(404); return res.end('Not found');
  }
  const incoming = req.url.slice(PREFIX.length);
  const target = safeTarget(new URL(incoming, TARGET).href);
  if (!target) { res.writeHead(403); return res.end('Target not allowed'); }
  try {
    const headers = {};
    for (const k of ['accept','accept-language','content-type','range','if-none-match','if-modified-since','user-agent']) {
      if (req.headers[k]) headers[k]=req.headers[k];
    }
    headers['user-agent'] = req.headers['user-agent'] || 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
    if (req.headers.cookie) headers.cookie=req.headers.cookie;
    const upstream = await fetch(target, {
      method:req.method, headers,
      body:['GET','HEAD'].includes(req.method) ? undefined : req,
      redirect:'manual', signal:AbortSignal.timeout(45000),
      duplex:['GET','HEAD'].includes(req.method) ? undefined : 'half'
    });
    const outHeaders = {};
    for (const k of ['content-type','content-length','content-range','accept-ranges','etag','last-modified','cache-control']) {
      const v=upstream.headers.get(k); if(v) outHeaders[k]=v;
    }
    const setCookie=upstream.headers.getSetCookie?.() || [];
    if(setCookie.length) outHeaders['set-cookie']=setCookie.map(c=>c.replace(/;\s*Domain=[^;]+/ig,'').replace(/;\s*SameSite=None/ig,'; SameSite=Lax'));
    const location=upstream.headers.get('location');
    if(location) {
      const next=safeTarget(new URL(location,target).href);
      if(next) outHeaders.location=PREFIX+next.pathname+next.search+next.hash;
    }
    const type=upstream.headers.get('content-type') || '';
    res.writeHead(upstream.status,outHeaders);
    if(req.method==='HEAD' || [204,304].includes(upstream.status)) return res.end();
    if(type.includes('text/html') || type.includes('javascript') || type.includes('text/css') || type.includes('mpegurl')) {
      let body=await upstream.text();
      if(type.includes('text/html')) body=rewriteHtml(body,target);
      else if(type.includes('text/css')) body=rewriteCss(body,target);
      else if(type.includes('mpegurl')) body=rewritePlaylist(body,target);
      else body=body.replace(/(["'])https:\/\/(?:www\.)?al3sk\.online([^"']*)\1/g,(m,q,p)=>q+PREFIX+p+q);
      res.end(body);
    } else {
      if(!upstream.body) return res.end();
      const {Readable}=require('node:stream');
      Readable.fromWeb(upstream.body).pipe(res);
    }
  } catch(e) {
    console.error('proxy error',e.message);
    if(!res.headersSent) res.writeHead(502,{'content-type':'text/plain; charset=utf-8'});
    res.end('MO Tunnel upstream error: '+e.message);
  }
});
server.listen(PORT,'0.0.0.0',()=>console.log('MO Tunnel listening on '+PORT));
