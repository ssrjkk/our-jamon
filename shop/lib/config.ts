// Отсутствие SHOP_MODE — это live, а не демо. Забынная переменная в продакшен-контейнере
// раньше включала поддельную оплату: кнопка «Оплатить демо» переводила заказ в paid,
// деньги не списывались, а покупатель ждал хамон. Демо теперь только по явному слову.
export function isDemoMode(): boolean {
  const mode = process.env.SHOP_MODE;
  if (mode === undefined || mode === '') return false;
  if (mode !== 'demo' && mode !== 'live') throw new Error('SHOP_MODE must be demo or live');
  return mode === 'demo';
}

// SHOP_URL задаёт единственный разрешённый адрес витрины. Если он не выставлен, сравниваем
// источник с Host самого запроса: req.nextUrl.origin в standalone-сервере всегда рисует localhost,
// и витрина по IP или домену без SHOP_URL отбивала бы кнопку оплаты у реального покупателя.
export function requestOriginAllowed(origin: string | null, host: string | null, fallbackOrigin: string): boolean {
  if (!origin) return true;
  try {
    if (process.env.SHOP_URL?.trim()) return origin === new URL(process.env.SHOP_URL).origin;
    return new URL(origin).host === (host || new URL(fallbackOrigin).host);
  } catch {
    return false;
  }
}

export function configuredAmount(name: string): number | null {
  const raw = process.env[name];
  if (!raw?.trim()) return null;
  const amount = Number(raw);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error(`Invalid amount configuration: ${name}`);
  return amount;
}

export function configuredOneCUrl(): URL | null {
  const raw = process.env.ONEC_API_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('ONEC_API_URL must be an absolute HTTPS URL'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('ONEC_API_URL must be an absolute HTTPS URL without credentials');
  return url;
}

// metadataBase, sitemap и robots печатают один адрес: переезд на домен — это одна
// SHOP_URL, а не три fallback-строки, где пропущенная продолжает отдавать GitHub Pages.
// Хвостовая косая черта срезается: иначе из «https://домен/» собирается «https://домен//catalog».
const PAGES_URL = 'https://ssrjkk.github.io/our-jamon';

export function siteUrl(path = ''): string {
  const configured = process.env.SHOP_URL?.trim();
  return `${(configured || PAGES_URL).replace(/\/+$/, '')}${path}`;
}
