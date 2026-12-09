const http = require('node:http');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 3000);
const ALLOWED = new Set(['al3sk.online', 'www.al3sk.online', 's.3sk.media', 'u.3seq.com', 'u.3seq.cam', 'wwv.3seq.com']);
const TARGET = 'https://u.3seq.com/sep/';
const PREFIX = '/tunnel';

function safeTarget(raw) {
  let u;
  try { u = new URL(raw, TARGET); } catch { return null; }
  if (u.protocol !== 'https:' || !ALLOWED.has(u.hostname) || u.username || u.password) return null;
  return u;
}
function proxyPath(u) {
  if (u.hostname === 'al3sk.online' || u.hostname === 'www.al3sk.online')
    return PREFIX + u.pathname + u.search + u.hash;
  return PREFIX + '/_host/' + u.hostname + u.pathname + u.search + u.hash;
}
function rewriteUrl(raw, base) {
  if (!raw || /^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(raw.trim())) return raw;
  const value = raw.trim();
  if (value.startsWith(PREFIX + '/') || value === PREFIX) return raw;
  const u = safeTarget(new URL(value, base).href);
  return u ? proxyPath(u) : raw;
}
function rewriteHtml(html, base) {
  const baseHref = proxyPath(new URL('.', base));
  return html
    .replace(/\b(href|src|action|poster|data-src|data-url|data-original|data-img|srcset)=(['"])(.*?)\2/gi, (m,a,q,v) => {
      if (a.toLowerCase() === 'srcset') {
        const rewritten = v.split(',').map(part => {
          const bits = part.trim().split(/\s+/);
          bits[0] = rewriteUrl(bits[0], base);
          return bits.join(' ');
        }).join(', ');
        return a+'='+q+rewritten+q;
      }
      return a+'='+q+rewriteUrl(v,base)+q;
    })
    .replace(/url\((['"]?)(.*?)\1\)/gi, (m,q,v) => 'url('+q+rewriteUrl(v,base)+q+')')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<head(\s[^>]*)?>/i, m => m+'<base href="'+baseHref+'">');
}
function rewriteCss(css, base) {
  return css.replace(/url\((['"]?)(.*?)\1\)/gi, (m,q,v) => 'url('+q+rewriteUrl(v,base)+q+')')
    .replace(/@import\s+(['"])(.*?)\1/gi, (m,q,v) => '@import '+q+rewriteUrl(v,base)+q);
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
    return res.end(JSON.stringify({ok:true,service:'MO Tunnel',mode:'restricted-source-proxy',allowed:[...ALLOWED]}));
  }
  if (req.url === '/' || req.url === '/tunnel') {
    res.writeHead(302,{location:PREFIX+'/'});
    return res.end();
  }
  if (!req.url.startsWith(PREFIX+'/')) {
    res.writeHead(404); return res.end('Not found');
  }
  const incoming = req.url.slice(PREFIX.length);
  let target;
  if (incoming === '/') target = safeTarget('https://u.3seq.com/sep/');
  if (!target && incoming.startsWith('/_host/')) {
    const rest = incoming.slice('/_host/'.length);
    const slash = rest.indexOf('/');
    if (slash < 1) { res.writeHead(400); return res.end('Bad host route'); }
    const host = rest.slice(0,slash);
    if (!ALLOWED.has(host)) { res.writeHead(403); return res.end('Host not allowed'); }
    target = safeTarget('https://' + host + rest.slice(slash));
  } else if (!target) {
    target = safeTarget(new URL(incoming, 'https://u.3seq.com/').href);
  }
  if (!target) { res.writeHead(403); return res.end('Target not allowed'); }
  try {
    const headers = {};
    for (const k of ['accept','accept-language','content-type','range','if-none-match','if-modified-since','user-agent']) {
      if (req.headers[k]) headers[k]=req.headers[k];
    }
    headers['user-agent'] = req.headers['user-agent'] || 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
    if (req.headers.cookie && target.hostname !== 's.3sk.media') headers.cookie=req.headers.cookie;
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
    if(setCookie.length && target.hostname !== 's.3sk.media')
      outHeaders['set-cookie']=setCookie.map(c=>c.replace(/;\s*Domain=[^;]+/ig,'').replace(/;\s*SameSite=None/ig,'; SameSite=Lax'));
    const location=upstream.headers.get('location');
    if(location) {
      const next=safeTarget(new URL(location,target).href);
      if(next) outHeaders.location=proxyPath(next);
    }
    const type=upstream.headers.get('content-type') || '';
    res.writeHead(upstream.status,outHeaders);
    if(req.method==='HEAD' || [204,304].includes(upstream.status)) return res.end();
    if(type.includes('text/html')) {
      res.end(rewriteHtml(await upstream.text(),target));
    } else if(type.includes('text/css')) {
      res.end(rewriteCss(await upstream.text(),target));
    } else if(type.includes('mpegurl')) {
      res.end(rewritePlaylist(await upstream.text(),target));
    } else if(type.includes('javascript')) {
      let body=await upstream.text();
      body=body.replace(/([\"'])https:\/\/(?:www\.)?al3sk\.online([^\"']*)\1/g,(m,q,p)=>q+PREFIX+p+q);
      body=body.replace(/([\"'])https:\/\/s\.3sk\.media([^\"']*)\1/g,(m,q,p)=>q+PREFIX+'/_host/s.3sk.media'+p+q);
      res.end(body);
    } else {
      if(!upstream.body) return res.end();
      const {Readable}=require('node:stream');
      Readable.fromWeb(upstream.body).pipe(res);
    }
  } catch(e) {
    console.error('proxy error',target.href,e.message);
    if(!res.headersSent) res.writeHead(502,{'content-type':'text/plain; charset=utf-8'});
    res.end('MO Tunnel upstream error: '+e.message);
  }
});
server.listen(PORT,'0.0.0.0',()=>console.log('MO Tunnel listening on '+PORT));
