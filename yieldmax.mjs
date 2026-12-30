// Netlify Function: 抓取 YieldMax 最新 Group 2 每週配息公告並解析
// 網址：/.netlify/functions/yieldmax        （自動找最新一則）
//       /.netlify/functions/yieldmax?url=…  （指定 globenewswire 公告網址）

// ---- YieldMax release parser (shared by backend and web page) ----
var YM_MONTHS = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
function ymDecode(s) {
  return String(s).replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/&reg;|&#174;/g,'')
    .replace(/&#36;/g,'$').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&#39;|&apos;/g,"'").replace(/&quot;/g,'"')
    .replace(/[\u00ae\u00a0]/g,' ');
}
function ymISO(y,m,d){ return y+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0'); }
function ymFindDate(text, labelRe) {
  var m = text.match(labelRe);
  if (!m) return null;
  var tail = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
  var a = tail.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (a && YM_MONTHS[a[1].slice(0,3).toLowerCase()]) return ymISO(+a[3], YM_MONTHS[a[1].slice(0,3).toLowerCase()], +a[2]);
  var b = tail.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (b) return ymISO(+b[3], +b[1], +b[2]);
  return null;
}
function parseRelease(src) {
  src = String(src || '');
  var isHtml = /<tr[\s>]/i.test(src);
  var plain = ymDecode(src.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/[ \t]+/g,' ');
  var exDate  = ymFindDate(plain, /\bEx\b[.\-\s&]*(?:Record\s*)?(?:Date)?[^A-Za-z0-9]{0,6}(?:Record\s*)?Date\W{0,6}/i)
             || ymFindDate(plain, /\bEx\b[\s\S]{0,25}?Date\W{0,6}/i);
  var payDate = ymFindDate(plain, /Pay(?:ment)?\s*Date\W{0,6}/i);
  var rows;
  if (isHtml) {
    rows = src.split(/<\/tr>/i).map(function(r){
      return r.split(/<\/t[dh]>/i).map(function(c){ return ymDecode(c.replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim(); }).filter(Boolean);
    });
  } else {
    rows = ymDecode(src).split(/\r?\n/).map(function(l){
      return l.split(/\t|\s*\|\s*/).map(function(s){ return s.replace(/\s+/g,' ').trim(); }).filter(Boolean);
    });
  }
  var rates = {};
  rows.forEach(function(cells) {
    if (!cells.length) return;
    var first = cells[0].split(' ');
    var t = first[0].match(/^([A-Z]{3,5})\*{0,2}$/);
    if (!t) return;
    var rest = first.slice(1).concat(cells.slice(1).reduce(function(a,c){ return a.concat(c.split(' ')); }, []));
    var amt = null;
    for (var i = 0; i < rest.length; i++) {
      var m = rest[i].match(/^\$(\d+\.\d{2,6})$/);
      if (m) { amt = parseFloat(m[1]); break; }
    }
    if (amt === null && rest.length === 1 && /^\d+\.\d{2,6}$/.test(rest[0])) amt = parseFloat(rest[0]);
    if (amt !== null && rates[t[1]] === undefined) rates[t[1]] = amt;
  });
  var week = null;
  if (exDate) week = Math.min(5, Math.ceil(parseInt(exDate.slice(8,10),10) / 7));
  return { exDate: exDate, payDate: payDate, week: week, rates: rates };
}
// ---- end parser ----

export { parseRelease };

const UA = 'Mozilla/5.0 (compatible; family-etf-tracker/1.0)';
const KEYWORD = encodeURIComponent('YieldMax Weekly Distributions Group 2 ETFs');
const LISTINGS = [
  'https://www.globenewswire.com/RssFeed/keyword/' + KEYWORD,
  'https://www.globenewswire.com/search/keyword/' + KEYWORD,
  'https://www.globenewswire.com/en/search/keyword/' + KEYWORD,
];
const LINK_RE = /(?:https?:\/\/www\.globenewswire\.com)?(\/news-release\/\d{4}\/\d{2}\/\d{2}\/(\d+)\/0\/en\/[^"'<>\s]*?group-2-etfs\.html)/gi;

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xml,*/*' }, redirect: 'follow' });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' @ ' + url);
  return r.text();
}

async function findLatestUrl(tried) {
  let best = null;
  for (const u of LISTINGS) {
    try {
      const body = await get(u);
      for (const m of body.matchAll(LINK_RE)) {
        const id = parseInt(m[2], 10);
        if (!best || id > best.id) best = { id, url: 'https://www.globenewswire.com' + m[1] };
      }
      tried.push({ url: u, ok: true, found: !!best });
      if (best) break;
    } catch (e) { tried.push({ url: u, ok: false, error: String(e.message || e) }); }
  }
  return best ? best.url : null;
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

export default async (req) => {
  const tried = [];
  try {
    const q = new URL(req.url).searchParams.get('url');
    let target = q;
    if (target) {
      const u = new URL(target);
      if (u.hostname !== 'www.globenewswire.com') return json({ ok: false, error: '只接受 www.globenewswire.com 的網址' }, 400);
    } else {
      target = await findLatestUrl(tried);
      if (!target) return json({ ok: false, error: '找不到最新的 Group 2 公告', tried }, 502);
    }
    const html = await get(target);
    const p = parseRelease(html);
    if (!Object.keys(p.rates).length) return json({ ok: false, error: '公告已取得但解析不到配息表格', url: target }, 502);
    return json({ ok: true, url: target, ...p });
  } catch (e) {
    return json({ ok: false, error: String(e.message || e), tried }, 502);
  }
};
