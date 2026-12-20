// Buldum sunucusu (Cloudflare Worker)
// Gerekli ayarlar: KV baglantisi DB, gizli degisken GEMINI_KEY. Bildirim anahtarlari ilk calismada KV'de kendiliginden uretilir.
// Istege bagli: GEMINI_MODEL (varsayilan gemini-2.5-flash)

const STORES = {
  'trendyol.com': 'Trendyol',
  'hepsiburada.com': 'Hepsiburada',
  'zara.com': 'Zara',
  'bershka.com': 'Bershka',
  'pullandbear.com': 'Pull&Bear',
  'hm.com': 'H&M',
  'lcw.com': 'LC Waikiki',
  'koton.com': 'Koton',
  'defacto.com.tr': 'DeFacto',
  'nike.com': 'Nike',
  'adidas.com.tr': 'adidas',
  'boyner.com.tr': 'Boyner',
  'n11.com': 'n11',
  'amazon.com.tr': 'Amazon',
  'mavi.com': 'Mavi',
  'colins.com.tr': "Colin's",
  'network.com.tr': 'Network',
  'beymen.com': 'Beymen',
  'superstep.com.tr': 'Superstep',
  'sportive.com.tr': 'Sportive',
  'flo.com.tr': 'FLO',
  'stradivarius.com': 'Stradivarius',
  'mango.com': 'Mango',
  'massimodutti.com': 'Massimo Dutti',
  'puma.com': 'Puma',
  'newbalance.com.tr': 'New Balance',
  'skechers.com.tr': 'Skechers',
  'ipekyol.com.tr': 'İpekyol',
  'altinyildizclassics.com': 'Altınyıldız',
  'kigili.com': 'Kiğılı',
  'ramsey.com.tr': 'Ramsey',
  'jackandjones.com.tr': 'Jack & Jones',
};

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors } });

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    try {
      if (url.pathname === '/search' && req.method === 'POST') return json(await search(await req.json(), env));
      if (url.pathname === '/track' && req.method === 'POST') return json(await addTrack(await req.json(), env));
      if (url.pathname === '/track' && req.method === 'DELETE') return json(await removeTrack(await req.json(), env));
      if (url.pathname === '/track/target' && req.method === 'POST') return json(await setTarget(await req.json(), env));
      if (url.pathname === '/tracked' && req.method === 'GET') return json(await getTracked(url.searchParams.get('device'), env));
      if (url.pathname === '/subscribe' && req.method === 'POST') return json(await subscribe(await req.json(), env));
      if (url.pathname === '/refresh' && req.method === 'POST') {
        const { device } = await req.json();
        await refreshDevice(device, env);
        return json(await getTracked(device, env));
      }
      if (url.pathname === '/vapid') return json({ key: (await getVapid(env)).pub });
      if (url.pathname === '/') return json({ ok: true, name: 'Buldum', ai: !!env.GEMINI_KEY });
      return json({ error: 'Bulunamadı' }, 404);
    } catch (e) {
      return json({ error: e.message || 'Sunucu hatası' }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(refreshAll(env));
  },
};

// ---------------- Arama ----------------

async function search(body, env) {
  const query = String(body.query || '').trim().slice(0, 400);
  if (!query) throw new Error('Boş istek');
  if (!env.GEMINI_KEY) throw new Error('Sunucuda Gemini anahtarı yok');
  const history = Array.isArray(body.history) ? body.history.slice(-4) : [];
  const profile = body.profile || {};
  const exclude = new Set((body.exclude || []).map(normUrl));

  const prompt = buildPrompt(query, history, profile);
  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.4 },
    }),
  });
  if (r.status === 429) { let m = ''; try { m = (await r.json()).error?.message || ''; } catch {} throw new Error('Arama kotası doldu: ' + m.slice(0, 300)); }
  if (!r.ok) { let m = ''; try { m = (await r.json()).error?.message || ''; } catch {} throw new Error('Arama yapılamadı (' + r.status + ') ' + m.slice(0, 200)); }
  const data = await r.json();
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || []).map((p) => p.text || '').join('');
  const parsed = parseJson(text) || {};
  const items = Array.isArray(parsed.products) ? parsed.products : [];

  // Modelin verdigi linkler + Google arama kaynaklari
  const seen = new Set();
  const candidates = [];
  for (const it of items) {
    const u = cleanUrl(it.url);
    if (!u || seen.has(normUrl(u)) || exclude.has(normUrl(u))) continue;
    seen.add(normUrl(u));
    candidates.push({ ...it, url: u });
  }
  const chunks = (cand?.groundingMetadata?.groundingChunks || []).map((c) => c.web?.uri).filter(Boolean);
  if (candidates.length < 8 && chunks.length) {
    const resolved = await Promise.all(chunks.slice(0, 10).map(resolveRedirect));
    for (const u0 of resolved) {
      const u = cleanUrl(u0);
      if (!u || seen.has(normUrl(u)) || exclude.has(normUrl(u))) continue;
      seen.add(normUrl(u));
      candidates.push({ url: u });
    }
  }

  const checked = await Promise.all(candidates.slice(0, 14).map((c) => verify(c)));
  const products = checked.filter(Boolean).slice(0, 10);
  return { title: parsed.title || query, products };
}

function buildPrompt(query, history, profile) {
  const p = [];
  if (profile.gender && profile.gender !== 'farketmez') p.push(`Cinsiyet: ${profile.gender}`);
  if (profile.top) p.push(`Üst beden: ${profile.top}`);
  if (profile.bottom) p.push(`Alt beden: ${profile.bottom}`);
  if (profile.shoe) p.push(`Ayakkabı numarası: ${profile.shoe}`);
  if (profile.styles?.length) p.push(`Sevdiği tarz: ${profile.styles.join(', ')}`);
  if (profile.budget) p.push(`Genel bütçe üst sınırı: ${profile.budget} TL`);
  const hist = history
    .map((h, i) => `${i + 1}. istek: "${h.query}"${h.shown?.length ? `\n   Gösterilenler: ${h.shown.slice(0, 6).join(' | ')}` : ''}`)
    .join('\n');
  return `Türkiye'deki online mağazalardan kıyafet, ayakkabı ve aksesuar bulan bir alışveriş aracısın. Kullanıcı sokak ağzıyla, kısa ve gündelik yazar; ne istediğini doğru anla.

Kullanıcı bilgisi:
${p.join('\n') || 'Belirtilmedi'}

${hist ? `Bu aramanın önceki adımları (yeni istek bunların devamı olabilir, örn. "bunun açık renklisi", "daha ucuzu"):\n${hist}\n` : ''}
Yeni istek: "${query}"

Görev: Google araması yap ve isteğe uyan, şu an satışta olan gerçek ürünleri bul. Sadece şu sitelerdeki TEK ÜRÜN sayfalarını kullan (kategori, arama veya kampanya sayfası olmaz): ${Object.keys(STORES).join(', ')}.
Farklı mağazalardan ve farklı markalardan çeşit sun. Fiyat bütçeyi aşmasın. Önceki adımlarda gösterilen ürünleri tekrar verme.

Cevabın SADECE şu JSON olsun, başka hiçbir yazı olmasın:
{"title":"isteğin 2-5 kelimelik düzgün Türkçe özeti","products":[{"brand":"Marka","name":"Ürün adı (model + renk)","price":1299.99,"store":"Mağaza","url":"https://..."}]}
En fazla 10 ürün ver. Emin olmadığın linki yazma.`;
}

function parseJson(text) {
  if (!text) return null;
  const s = text.replace(/```json|```/g, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}

function storeOf(u) {
  try {
    const h = new URL(u).hostname.replace(/^www\d?\./, '').replace(/^m\./, '');
    for (const d of Object.keys(STORES)) if (h === d || h.endsWith('.' + d)) return STORES[d];
  } catch {}
  return null;
}

function cleanUrl(u) {
  if (!u || typeof u !== 'string') return null;
  try {
    const x = new URL(u.trim());
    if (x.protocol !== 'https:' && x.protocol !== 'http:') return null;
    if (!storeOf(x.href)) return null;
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'srsltid'].forEach((k) => x.searchParams.delete(k));
    x.hash = '';
    return x.href;
  } catch {
    return null;
  }
}
const normUrl = (u) => {
  try {
    const x = new URL(u);
    return (x.hostname.replace(/^www\d?\./, '') + x.pathname).replace(/\/$/, '').toLowerCase();
  } catch {
    return String(u);
  }
};

function looksLikeProductUrl(u) {
  const p = new URL(u).pathname.toLowerCase();
  if (/\/(sr|search|arama|ara|kategori|category|c)\/?$/.test(p) || /[?&](q|query|search)=/.test(u)) return false;
  return /-p-\d+|-pm-|\/dp\/|-p\d{5,}|\/p\/|\/urun\/|\.html$|-\d{6,}/.test(p);
}

async function resolveRedirect(u) {
  try {
    const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': UA } });
    return r.headers.get('location') || u;
  } catch {
    return null;
  }
}

async function fetchPage(u) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(u, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': UA, 'Accept-Language': 'tr-TR,tr;q=0.9', Accept: 'text/html,application/xhtml+xml' },
    });
    if (r.status === 404 || r.status === 410) return { dead: true };
    if (!r.ok) return { blocked: true };
    const html = (await r.text()).slice(0, 1_500_000);
    return { html, finalUrl: r.url };
  } catch {
    return { blocked: true };
  } finally {
    clearTimeout(t);
  }
}

// Urun sayfasini acip gercek bilgileri okur. Olu link veya tukenmis urun ise null doner.
async function verify(c) {
  const store = storeOf(c.url);
  if (!store) return null;
  const page = await fetchPage(c.url);
  if (page.dead) return null;
  if (page.blocked) {
    // Site otomatik okumayi engelliyor: link sekli urun sayfasiysa ve model bilgi verdiyse goster, takip edilemez.
    if (!looksLikeProductUrl(c.url) || !c.name) return null;
    return {
      url: c.url, store, brand: c.brand || store, name: c.name,
      price: num(c.price), currency: 'TRY', image: null, trackable: false, verified: false,
    };
  }
  const info = extract(page.html);
  const finalUrl = cleanUrl(page.finalUrl) || c.url;
  if (!info.isProduct && !looksLikeProductUrl(finalUrl)) return null;
  if (info.outOfStock) return null;
  const price = info.price ?? num(c.price);
  if (!info.isProduct && price == null) return null;
  return {
    url: finalUrl,
    store,
    brand: info.brand || c.brand || store,
    name: tidyName(info.name || c.name || '', info.brand || c.brand),
    price,
    currency: 'TRY',
    image: absolutize(info.image, finalUrl),
    trackable: info.price != null,
    verified: true,
  };
}

function num(v) {
  if (v == null) return null;
  if (typeof v === 'number') return isFinite(v) && v > 0 ? v : null;
  let s = String(v).replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  else if (/\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return isFinite(n) && n > 0 ? n : null;
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .trim();
}

function meta(html, key) {
  const re1 = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${key}["'][^>]*content=["']([^"']*)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${key}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? decodeHtml(m[1]) : null;
}

function extract(html) {
  const out = { isProduct: false };
  const blocks = html.match(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const b of blocks) {
    const raw = b.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '');
    let d;
    try { d = JSON.parse(raw.trim()); } catch { continue; }
    const list = [];
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) return x.forEach(walk);
      const t = x['@type'];
      if (t === 'Product' || t === 'ProductGroup' || (Array.isArray(t) && t.includes('Product'))) list.push(x);
      if (x['@graph']) walk(x['@graph']);
      if (x.hasVariant) walk(x.hasVariant);
    };
    walk(d);
    for (const p of list) {
      out.isProduct = true;
      out.name = out.name || decodeHtml(p.name);
      const br = p.brand;
      out.brand = out.brand || decodeHtml(typeof br === 'string' ? br : br?.name || '');
      const img = Array.isArray(p.image) ? p.image[0] : p.image;
      out.image = out.image || (typeof img === 'string' ? img : img?.url || img?.contentUrl);
      let offers = p.offers;
      if (Array.isArray(offers)) offers = offers[0];
      if (offers) {
        const price = num(offers.price ?? offers.lowPrice ?? offers.priceSpecification?.price);
        if (price != null && out.price == null) {
          out.price = price;
          out.currency = offers.priceCurrency || 'TRY';
        }
        if (/OutOfStock|SoldOut|Discontinued/i.test(String(offers.availability || ''))) out.outOfStock = true;
      }
    }
  }
  const ogType = meta(html, 'og:type');
  if (ogType && /product/i.test(ogType)) out.isProduct = true;
  out.name = out.name || meta(html, 'og:title');
  out.image = out.image || meta(html, 'og:image') || meta(html, 'twitter:image');
  const mp = num(meta(html, 'product:price:amount') || meta(html, 'og:price:amount'));
  if (out.price == null && mp != null) {
    out.price = mp;
    out.currency = meta(html, 'product:price:currency') || meta(html, 'og:price:currency') || 'TRY';
    out.isProduct = true;
  }
  if (out.price == null) {
    const m = html.match(/itemprop=["']price["'][^>]*content=["']([\d.,]+)["']/i);
    if (m) { out.price = num(m[1]); out.isProduct = true; }
  }
  const av = meta(html, 'product:availability') || meta(html, 'og:availability');
  if (av && /out ?of ?stock|oos|tükendi/i.test(av)) out.outOfStock = true;
  if (out.currency && !/^(TRY|TL)$/i.test(out.currency)) out.price = null;
  return out;
}

function absolutize(img, base) {
  if (!img) return null;
  try {
    const u = new URL(img, base);
    return u.href.replace(/^http:/, 'https:');
  } catch {
    return null;
  }
}

function tidyName(name, brand) {
  let n = decodeHtml(name).replace(/\s*[|\-–]\s*(Trendyol|Hepsiburada|Zara Türkiye|ZARA|Bershka|H&M|n11|Amazon\.com\.tr|Boyner|Koton|LC Waikiki|DeFacto|FLO|Superstep|Nike TR|Mavi).*$/i, '');
  n = n.replace(/\s+Fiyatı.*$/i, '');
  if (brand && n.toLowerCase().startsWith(brand.toLowerCase() + ' ')) n = n.slice(brand.length + 1);
  return n.trim().slice(0, 140);
}

// ---------------- Fiyat takibi ----------------

const idOf = (u) => normUrl(u);

async function getList(device, env) {
  if (!device || !/^[a-z0-9-]{8,64}$/i.test(device)) throw new Error('Cihaz bilgisi yok');
  return (await env.DB.get('track:' + device, 'json')) || [];
}
const putList = (device, list, env) => env.DB.put('track:' + device, JSON.stringify(list));

async function getTracked(device, env) {
  return { items: await getList(device, env) };
}

async function addTrack({ device, product, target }, env) {
  const list = await getList(device, env);
  const url = cleanUrl(product?.url);
  if (!url) throw new Error('Geçersiz ürün');
  const id = idOf(url);
  if (list.find((x) => x.id === id)) return { items: list };
  if (list.length >= 40) throw new Error('En fazla 40 ürün takip edebilirsin');
  const page = await fetchPage(url);
  let price = null;
  if (page.html) price = extract(page.html).price;
  if (price == null) throw new Error('Bu mağazanın fiyatı otomatik okunamıyor');
  const now = Date.now();
  list.unshift({
    id, url, store: product.store, brand: product.brand, name: product.name, image: product.image,
    target: num(target), price, first: price, lowest: price, history: [{ t: now, p: price }], checked: now, added: now,
  });
  await putList(device, list, env);
  return { items: list };
}

async function removeTrack({ device, id }, env) {
  const list = (await getList(device, env)).filter((x) => x.id !== id);
  await putList(device, list, env);
  return { items: list };
}

async function setTarget({ device, id, target }, env) {
  const list = await getList(device, env);
  const it = list.find((x) => x.id === id);
  if (it) it.target = num(target);
  await putList(device, list, env);
  return { items: list };
}

async function subscribe({ device, subscription }, env) {
  await getList(device, env);
  if (!subscription?.endpoint || !subscription?.keys) throw new Error('Eksik bilgi');
  await env.DB.put('sub:' + device, JSON.stringify(subscription));
  return { ok: true };
}

async function refreshAll(env) {
  let cursor;
  do {
    const res = await env.DB.list({ prefix: 'track:', cursor });
    for (const k of res.keys) await refreshDevice(k.name.slice(6), env).catch(() => {});
    cursor = res.list_complete ? null : res.cursor;
  } while (cursor);
}

async function refreshDevice(device, env) {
  const list = await getList(device, env);
  if (!list.length) return;
  const alerts = [];
  for (const it of list) {
    const page = await fetchPage(it.url);
    const now = Date.now();
    if (page.dead) { it.gone = true; it.checked = now; continue; }
    if (!page.html) continue;
    const info = extract(page.html);
    it.outOfStock = !!info.outOfStock;
    if (info.price == null) continue;
    const old = it.price;
    const p = info.price;
    it.checked = now;
    const last = it.history[it.history.length - 1];
    if (!last || last.p !== p || now - last.t > 86400000) it.history.push({ t: now, p });
    if (it.history.length > 120) it.history = it.history.slice(-120);
    it.price = p;
    it.lowest = Math.min(it.lowest ?? p, p);
    const hitTarget = it.target && p <= it.target && !(old <= it.target);
    const dropped = p < old * 0.99;
    if (hitTarget) alerts.push({ title: 'Hedef fiyata indi', body: `${it.brand} ${it.name}: ${fmt(p)}`, url: it.url });
    else if (dropped) alerts.push({ title: 'Fiyat düştü', body: `${it.brand} ${it.name}: ${fmt(old)} yerine ${fmt(p)}`, url: it.url });
  }
  await putList(device, list, env);
  if (alerts.length) {
    const sub = await env.DB.get('sub:' + device, 'json');
    if (sub) {
      for (const a of alerts.slice(0, 5)) {
        const res = await sendPush(sub, a, env).catch(() => null);
        if (res && (res.status === 404 || res.status === 410)) { await env.DB.delete('sub:' + device); break; }
      }
    }
  }
}

const fmt = (p) => new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 }).format(p) + ' TL';

// ---------------- Web Push (RFC 8291 + VAPID) ----------------

const te = new TextEncoder();
const b64u = {
  enc(buf) {
    const b = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  },
};
const concat = (...arrs) => {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};

async function getVapid(env) {
  let v = await env.DB.get('vapid', 'json');
  if (v) return v;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = b64u.enc(await crypto.subtle.exportKey('raw', kp.publicKey));
  v = { pub, jwk };
  await env.DB.put('vapid', JSON.stringify(v));
  return v;
}

async function vapidAuth(endpoint, env) {
  const v = await getVapid(env);
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u.enc(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u.enc(te.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || 'https://huseyincinarmacar59-cell.github.io/buldum/',
  })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u.enc(sig)}, k=${v.pub}`;
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

async function sendPush(sub, payload, env) {
  const uaPub = b64u.dec(sub.keys.p256dh);
  const auth = b64u.dec(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(te.encode(JSON.stringify(payload)), new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));
  const rs = new Uint8Array([0, 0, 0x10, 0]);
  const bodyBytes = concat(salt, rs, new Uint8Array([asPub.length]), asPub, cipher);
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuth(sub.endpoint, env),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'normal',
    },
    body: bodyBytes,
  });
}
