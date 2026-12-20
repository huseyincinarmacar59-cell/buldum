// Buldum sunucusu (Cloudflare Worker)
// Gerekli ayarlar: KV baglantisi DB ve Workers AI baglantisi AI. Bildirim anahtarlari ilk calismada KV'de kendiliginden uretilir.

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
      if (url.pathname === '/debug') return json(await debugSearch(url.searchParams.get('q') || 'siyah kargo pantolon'));
      if (url.pathname === '/vapid') return json({ key: (await getVapid(env)).pub });
      if (url.pathname === '/') return json({ ok: true, name: 'Buldum', ai: !!env.AI });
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

const KNOWN_BRANDS = ['nike', 'adidas', 'puma', 'new balance', 'converse', 'vans', 'skechers', 'reebok', 'under armour', 'jordan', 'asics', 'fila', 'kappa', 'umbro', 'hummel', 'lescon', 'kinetix', 'slazenger', 'lumberjack', 'champion', 'salomon', 'merrell', 'hoka', 'crocs', 'dr. martens', 'ugg', 'timberland', 'the north face', 'columbia', 'jack wolfskin', 'levi\'s', 'levis', 'lee', 'wrangler', 'mustang', 'diesel', 'guess', 'gant', 'lacoste', 'tommy hilfiger', 'tommy jeans', 'calvin klein', 'hugo', 'boss', 'armani exchange', 'emporio armani', 'michael kors', 'superdry', 'nautica', 'u.s. polo assn.', 'us polo assn', 'u.s. polo', 'fred perry', 'pierre cardin', 'cacharel', 'mavi', 'colin\'s', 'colins', 'ltb', 'lc waikiki', 'lcw', 'koton', 'defacto', 'mudo', 'network', 'ipekyol', 'twist', 'machka', 'vakko', 'beymen', 'altınyıldız classics', 'altinyildiz classics', 'kiğılı', 'kigili', 'ramsey', 'damat', 'tween', 'avva', 'sarar', 'süvari', 'kip', 'cross', 'dockers', 'jack & jones', 'jack&jones', 'only & sons', 'selected', 'vero moda', 'only', 'mango', 'zara', 'bershka', 'pull&bear', 'pull & bear', 'stradivarius', 'massimo dutti', 'oysho', 'h&m', 'penti', 'suwen', 'hotiç', 'derimod', 'greyder', 'marcomen', 'polaris', 'flo', 'in street', 'trendyol man', 'trendyolmilla', 'trendyol collection', 'grimelange', 'jump', 'quechua', 'decathlon', 'benetton', 'united colors of benetton', 'marks & spencer', 'tom tailor', 's.oliver', 'replay', 'antony morato', 'napapijri', 'helly hansen', 'karl lagerfeld', 'dkny', 'desigual', 'lufian', 'sportive', 'xint', 'ottomoda', 'ellesse', 'sketchers'];

const MASS_BRANDS = ['LC Waikiki', 'Koton', 'DeFacto', 'Mavi', 'Bershka', 'Pull & Bear', 'Jack & Jones', 'Colin\'s', 'Network', 'Mudo'];

const normBrand = (b) => trLower(b).replace(/\s+/g, ' ').trim();
const isKnownBrand = (b) => {
  const n = normBrand(b);
  return !!n && KNOWN_BRANDS.some((k) => n === k || n.startsWith(k + ' '));
};

async function search(body, env) {
  const query = String(body.query || '').trim().slice(0, 400);
  if (!query) throw new Error('Boş istek');
  const history = Array.isArray(body.history) ? body.history.slice(-4) : [];
  const profile = body.profile || {};
  const exclude = new Set((body.exclude || []).map(normUrl));
  const plan = await understand(query, history, profile, env);

  // Devam istekleri: onceki aramanin ustune kurulur.
  const last = history[history.length - 1];
  const t = trLower(query);
  const excludeBrands = new Set();
  if (last) {
    const prices = (last.prices || []).map(num).filter(Boolean).sort((a, b) => a - b);
    if (/ucuz/.test(t) && prices.length) {
      const mid = prices[Math.floor(prices.length / 2)];
      const cap = Math.floor(mid * 0.85);
      plan.max = plan.max ? Math.min(plan.max, cap) : cap;
    }
    if (/pahal|kaliteli|daha iyi|premium/.test(t) && prices.length) plan.min = Math.max(plan.min || 0, Math.floor(prices[Math.floor(prices.length / 2)]));
    if (/başka marka|baska marka|farklı marka|farkli marka|başka markalar/.test(t)) (last.brands || []).forEach((b) => excludeBrands.add(normBrand(b)));
    if (!plan.qs.length && last.searched) plan.qs = [last.searched];
  }

  const seen = new Set();
  const products = [];
  const merge = (lists) => {
    for (let i = 0; products.length < 12 && lists.some((l) => l.length > i); i++) {
      for (const l of lists) {
        const p = l[i];
        if (p && !seen.has(p.url)) { seen.add(p.url); products.push(p); }
      }
    }
  };
  merge(await Promise.all(plan.qs.map((q) => trendyolSearch(q, plan, profile, exclude, excludeBrands))));
  if (products.length < 8 && plan.auto) {
    const base = plan.qs[plan.qs.length - 1];
    const used = new Set(plan.qs.map((q) => normBrand(q)));
    const extra = MASS_BRANDS.filter((b) => !excludeBrands.has(normBrand(b)) && ![...used].some((u) => u.startsWith(normBrand(b)))).slice(0, 4);
    merge(await Promise.all(extra.map((b) => trendyolSearch(`${b} ${base}`, plan, profile, exclude, excludeBrands))));
  }
  return { title: plan.title || query, q: plan.qs[plan.qs.length - 1], min: plan.min ?? null, max: plan.max ?? null, products: products.slice(0, 12) };
}

// Kullanicinin sokak agziyla yazdigini Trendyol aramalarina ve fiyat araligina cevirir (Cloudflare Workers AI).
async function understand(query, history, profile, env) {
  const last = history[history.length - 1];
  const cleaned = query.replace(/\d[\d.]*\s*(tl|lira)?/gi, '').replace(/\s+/g, ' ').trim();
  const fallback = { auto: true, qs: [/^(bunun|daha|başka|baska|farklı)\b/i.test(cleaned) && last?.searched ? last.searched : cleaned || query], title: query, ...priceFrom(query) };
  if (!env.AI) return fallback;
  const hist = history.map((h, i) => `${i + 1}. istek: ${h.query}${h.searched ? ' | aranan: ' + h.searched : ''}${h.max ? ' | ust fiyat: ' + h.max : ''}${h.brands?.length ? ' | gosterilen markalar: ' + h.brands.slice(0, 6).join(', ') : ''}`).join('\n');
  const sys = 'Turkce kiyafet alisveris asistanisin. Kullanicinin istegini Trendyol arama kutusuna yazilacak aramalara cevir. Sadece JSON dondur: {"qs":["arama 1","arama 2"],"brands":["marka"],"title":"2-5 kelimelik duzgun Turkce baslik","min":null,"max":null}. brands: kullanici marka soylemediyse bu urun ve butce icin Turkiyede bilinen 4 marka sec (ornek: LC Waikiki, Koton, DeFacto, Mavi, Colin\'s, Jack & Jones, Bershka, Pull & Bear, Nike, adidas, Puma, Skechers, Kiğılı, Altınyıldız Classics, Avva); kullanici marka soylediyse brands bos olsun. "baska marka" istenirse onceki adimda gosterilen markalari secme. Kurallar: her arama 2-4 kelime olsun ve su sirayla yazilsin: renk, marka, kesim, urun turu (ornek: "siyah baggy kargo pantolon", "beyaz nike sneaker", "lacivert takim elbise"). "ciddi", "guzel", "sik", "kaliteli" gibi Trendyol aramasinda ise yaramayan sifatlari yazma; bunlari uygun kesim ya da modele cevir (ciddi mont -> "kaban" veya "yun kaban"). Birden fazla marka istenirse her marka icin ayri arama yaz. En fazla 3 arama. Fiyat yazma; "1500u gecmesin", "1500 alti" gibi ifadeleri max yap. ONEMLI: "daha ucuzu", "baska renk", "baska marka", "bunun ... olani", "daha bol", "kapsonlusu" gibi kisa istekler HER ZAMAN onceki aramanin devamidir. Onceki aramadaki urun turunu ve diger ozellikleri koru, sadece istenen seyi degistir (ornek: onceki "siyah baggy kargo pantolon", istek "bunun beji" -> "bej baggy kargo pantolon"). Baslik da ayni urunu anlatsin.';
  const user = `${hist ? 'Onceki adimlar:\n' + hist + '\n' : ''}Cinsiyet: ${profile.gender || 'belirtilmedi'}${profile.budget ? ', genel butce ust siniri ' + profile.budget + ' TL' : ''}\nYeni istek: ${query}`;
  try {
    const r = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
      max_tokens: 250,
      temperature: 0.2,
    });
    const out = typeof r.response === 'string' ? parseJson(r.response) : r.response;
    const qs = (Array.isArray(out?.qs) ? out.qs : out?.q ? [out.q] : []).map((q) => String(q).trim().slice(0, 80)).filter(Boolean).slice(0, 3);
    if (!qs.length) return fallback;
    const brands = (Array.isArray(out.brands) ? out.brands : []).map((b) => String(b).trim()).filter(isKnownBrand).slice(0, 4);
    const plan = { auto: !(Array.isArray(out.brands) && out.brands.length === 0 && qs.some((q) => isKnownBrand(q.split(' ')[0]))), qs: brands.length ? [...brands.map((b) => `${b} ${qs[0]}`), qs[0]] : qs, title: String(out.title || qs[0]).slice(0, 60), min: num(out.min), max: num(out.max) };
    const pf = priceFrom(query);
    if (plan.max == null && pf.max != null) plan.max = pf.max;
    if (plan.max == null && last?.max && !/pahal|kaliteli|premium/i.test(query)) plan.max = num(last.max);
    if (plan.max == null && profile.budget) plan.max = num(profile.budget);
    return plan;
  } catch {
    return fallback;
  }
}

function priceFrom(text) {
  const t = text.toLowerCase();
  const m = t.match(/(\d[\d.]*)\s*(?:tl|lira)?\s*(?:'?[uüiıea]?\s*)?(?:alt[ıi]|ge[cç]mesin|ge[cç]meyen|max|maksimum|kadar|civar)/);
  if (m) return { max: num(m[1]) };
  const r = t.match(/(\d[\d.]*)\s*[-–]\s*(\d[\d.]*)/);
  if (r) return { min: num(r[1]), max: num(r[2]) };
  return {};
}

const TY_CDN = 'https://cdn.dsmcdn.com';
function trLower(s) { return String(s || '').toLocaleLowerCase('tr-TR'); }

async function trendyolSearch(query, plan, profile, exclude, excludeBrands) {
  const q = encodeURIComponent(query);
  const g = profile.gender === 'erkek' ? 2 : profile.gender === 'kadın' ? 1 : 0;
  const prc = plan.min != null || plan.max != null ? `&prc=${Math.floor(plan.min || 0)}-${Math.ceil(plan.max || 999999)}` : '';
  const base = `https://www.trendyol.com/sr?q=${q}${g ? '&wg=' + g : ''}${prc}`;
  const pages = await Promise.all([fetchPage(base), fetchPage(base + '&pi=2')]);
  const list = pages.flatMap((pg) => (pg.html ? productsFromHtml(pg.html) : []));
  const words = trLower(query).split(/\s+/).filter((w) => w.length > 2 && !['erkek', 'kadın', 'unisex', 'çocuk'].includes(w) && !KNOWN_BRANDS.includes(w));
  const out = [];
  const seen = new Set();
  for (const p of list) {
    const brand = (typeof p.brand === 'string' ? p.brand : p.brand?.name) || '';
    if (!isKnownBrand(brand) || excludeBrands.has(normBrand(brand))) continue;
    const url = p.url ? new URL(p.url, 'https://www.trendyol.com').href.split('?')[0] : null;
    if (!url || seen.has(url) || exclude.has(normUrl(url))) continue;
    const name = trLower(p.name) + ' ' + trLower(p.category?.name) + ' ' + trLower(brand);
    if (words.length && !name.includes(words[words.length - 1].slice(0, Math.max(4, words[words.length - 1].length - 2)))) continue;
    if (/çocuk|bebek|kız çocuk|erkek çocuk/.test(trLower(p.name)) && !/çocuk|bebek/.test(trLower(query))) continue;
    const price = num(p.price?.current ?? p.price?.discountedPrice ?? p.price?.sellingPrice ?? p.price?.originalPrice ?? p.price);
    if (plan.max && price && price > plan.max * 1.05) continue;
    if (plan.min && price && price < plan.min * 0.95) continue;
    const img = Array.isArray(p.images) ? p.images[0] : p.image;
    seen.add(url);
    out.push({
      url, store: 'Trendyol', brand, name: tidyName(p.name || '', brand),
      price, currency: 'TRY', image: img ? (img.startsWith('http') ? img : TY_CDN + img) : null, trackable: true, verified: true,
    });
    if (out.length >= 12) break;
  }
  return out;
}

function productsFromHtml(html) {
  const m = html.match(/window\["__single-search-result__PROPS"\]\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/);
  if (!m) return [];
  try {
    const d = JSON.parse(m[1]);
    return d.data?.products || d.products || [];
  } catch {
    return [];
  }
}

async function debugSearch(q) {
  const res = {};
  const e = encodeURIComponent(q);
  try {
    const r = await fetch(`https://public.trendyol.com/discovery-web-searchgateway-service/api/infinite-scroll/sr?q=${e}&qt=${e}&st=${e}&os=1&pi=1&culture=tr-TR&pId=0`, { headers: { 'User-Agent': UA, Accept: 'application/json', Origin: 'https://www.trendyol.com', Referer: 'https://www.trendyol.com/' } });
    const t = await r.text();
    res.api = { status: r.status, len: t.length, head: t.slice(0, 300) };
  } catch (err) { res.api = { error: String(err) }; }
  try {
    const r = await fetch(`https://www.trendyol.com/sr?q=${e}`, { headers: { 'User-Agent': UA, 'Accept-Language': 'tr-TR' } });
    const t = await r.text();
    res.html = { status: r.status, len: t.length, found: productsFromHtml(t).length, marker: t.indexOf('INITIAL_STATE') };
  } catch (err) { res.html = { error: String(err) }; }
  return res;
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
