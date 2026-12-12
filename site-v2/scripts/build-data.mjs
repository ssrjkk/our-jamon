// Собирает site-v2/data.js из прайса движка (shop/lib/catalog.json).
// Названия и цены приходят из прайса. Для проверенных фото поставщика используем артикул.
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const source = join(root, 'shop', 'lib', 'catalog.json');
const target = join(here, '..', 'data.js');
const assets = join(here, '..', 'assets');

const catalog = JSON.parse(await readFile(source, 'utf8'));
const supplierImages = JSON.parse(await readFile(join(here, 'supplier-images.json'), 'utf8'));
for (const entry of [...catalog.products, ...catalog.previews]) {
  if (!Object.hasOwn(supplierImages, entry.id)) continue;
  const name = `official-${entry.id}.webp`;
  if (!existsSync(join(assets, 'img', name))) throw new Error(`Нет фото поставщика: ${name}`);
  entry.image = name;
}

const cleanImages = new Map(
  [
    'nf-00000004',
    'nf-00000179',
    'nf-00000180',
    'nf-00000181',
    'nf-00000182',
    'nf-00000208',
    'nf-00000209',
    'nf-00000210',
    'nf-00000211',
    'nf-00000212',
    'nf-00000213',
    'nf-00000214',
    'nf-00000215',
    'nf-00000216',
    'nf-00000217',
  ].map((id) => [`${id}.webp`, `assets/img/clean/${id}.webp`]),
);

let sharp = null;
try {
  sharp = createRequire(import.meta.url)(join(root, 'shop', 'node_modules', 'sharp'));
} catch {
  sharp = null;
}

const imageNames = new Set();
for (const entry of [...catalog.products, ...catalog.previews]) {
  if (entry.image) imageNames.add(entry.image.split('/').pop());
}

const imageSize = new Map();
for (const name of imageNames) {
  const file = join(assets, 'img', name);
  if (!sharp || !existsSync(file)) continue;
  try {
    const meta = await sharp(file).metadata();
    imageSize.set(name, { width: meta.width, height: meta.height });
  } catch {
    /* битый файл считаем отсутствующим */
  }
}

const sourceName = (entry) => (entry.image ? entry.image.split('/').pop() : null);

const imageOf = (entry) => {
  const name = sourceName(entry);
  if (!name) return null;
  if (cleanImages.has(name)) return cleanImages.get(name);
  const size = imageSize.get(name);
  if (size && size.width >= 500 && size.height >= 500) return `assets/img/${name}`;
  return null;
};

const thumbOf = (entry) => {
  const image = imageOf(entry);
  if (!image) return null;
  if (image.includes('/clean/')) return image;
  const thumb = image.replace('assets/img/', 'assets/img/thumbs/');
  return existsSync(join(assets, thumb.replace('assets/', ''))) ? thumb : image;
};

const photoOf = (entry) => {
  const name = sourceName(entry);
  if (!name) return 'none';
  if (cleanImages.has(name)) return 'ok';
  const size = imageSize.get(name);
  return size && size.width >= 500 && size.height >= 500 ? 'ok' : 'lowres';
};

const round = (value) => Math.round(value / 10) * 10;

const fixTypos = (title) =>
  title
    .replace(/вяленн/gi, 'вялен')
    .replace(/нестерелизованн/gi, 'нестерилизованн')
    .replace(/думя/gi, 'двумя')
    .replace(/Азейрб/gi, 'Азерб');

const dropDuplicateTail = (text) => {
  const match = text.match(/\s*\(([^)]+)\)\s*$/u);
  if (!match || match.index == null) return text;
  const inner = match[1].trim().toLowerCase();
  const head = text.slice(0, match.index).toLowerCase();
  if (inner.length > 2 && head.includes(inner)) {
    return text.slice(0, match.index).replace(/[\s,;]+$/, '');
  }
  return text;
};

const displayTitleOf = (title) =>
  dropDuplicateTail(
    fixTypos(title)
      .replace(/\s*\d+(?:[.,]\d+)?\s*(?:гр|г|мл|л|шт)\.?(?![а-яё])\s*/giu, ' ')
      .replace(/\s*\/\s*Atelier[^)]*\)?\s*$/i, '')
      .replace(/\s*\/\s*(?:№\s*)?\d+(?:[.,]\d+)?(?=\s*\(|\s*$)/giu, '')
      .replace(/\s+(выдержка)/gi, ', $1')
      .replace(/\.\s*,/g, ',')
      .replace(/\s*,\s*,/g, ',')
      .replace(/\s+([,.;])/g, '$1')
      .replace(/,(\s*\))/g, '$1')
      .replace(/,\s*\(/g, ' (')
      .replace(/\s*\(/g, ' (')
      .replace(/\.\s*(?=\()/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/[\s,;]+$/, '')
      .trim(),
  );

const cleanText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const monthWord = (n) => {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return 'месяцев';
  if (last === 1) return 'месяц';
  if (last >= 2 && last <= 4) return 'месяца';
  return 'месяцев';
};
const clipList = (value, limit = 110) => {
  const text = cleanText(value).replace(/[.;,]+$/, '');
  if (text.length <= limit) return text;
  return `${text.slice(0, limit).replace(/[,;\s]+\S*$/, '')}…`;
};
const endSentence = (value) => {
  const text = cleanText(value).replace(/[.…]+$/, '');
  return text ? `${text}.` : '';
};

const compositionOf = (entry) => {
  const text = cleanText(entry.description);
  if (!text) return '';
  const match = text.match(/(?:Состав|Ингредиенты):\s*(.+?)(?=\.\s*(?:Пищевая|Энергетическая|Хранить|Срок|Масса|Белки|Жиры|Углеводы)|$)/iu);
  return match ? cleanText(match[1]).replace(/[.;,]+$/, '') : '';
};

const agingOf = (product) => {
  if (product.aging) return Number(product.aging);
  const match = product.title.match(/(\d+)\s*мес/iu);
  return match ? Number(match[1]) : null;
};

const descriptionOf = (product, entry) => {
  const raw = cleanText(entry.description);
  const title = product.title;
  const shown = product.displayTitle.replace(/[.,;]+$/, '');
  const label = product.label && product.label !== 'по запросу' ? product.label : '';
  const age = agingOf(product);
  const composition = compositionOf(entry);
  const noSugar = /без сахара/iu.test(`${title} ${raw}`);
  const a2 = /МОЛОКА А2|молока A2|А2 джерсейск/iu.test(raw);
  const variety = (raw.match(/сорта\s+([А-Яа-яЁёA-Za-z-]+)/u) || [])[1] || '';
  const country = ['Россия', 'Италия', 'Испания', 'Франция', 'Португалия', 'Греция', 'Турция', 'Армения', 'Сербия', 'Грузия']
    .find((name) => title.includes(name));
  const material = /дуб/iu.test(title) ? 'дуб' : (/сосна/iu.test(title) ? 'сосна' : '');
  const dims = (title.match(/\d+\s*[х×]\s*\d+\s*см/iu) || [])[0] || '';
  const noData = !raw;
  const serving = [
    'К хамону и сыру.',
    'На стол — без готовки.',
    'К хлебу и разговору.',
  ];
  const index = Number(String(product.id).replace(/\D/g, '')) || 0;
  let first = '';
  let second = '';
  const month = age ? `${age} ${monthWord(age)}` : '';
  const gapVariants = [
    'Состав и происхождение уточним в лавке.',
    'Состав в источнике не указан — спросим в лавке.',
    'Данных о составе нет; уточним в лавке.',
  ];
  const quoteVariants = [
    'Цену и наличие уточним в Telegram.',
    'Цену и вес подскажем в Telegram.',
    'Стоимость и наличие — в Telegram.',
  ];

  if (product.cat === 'piece') {
    const boneless = /без кости/iu.test(title);
    first = `Хамон${month ? ` ${month}` : ''}, цельный кусок${boneless ? ' без кости' : ''}.`;
    second = 'Цена за килограмм: нарезаем от 50 г, вес и сумму подтвердим при взвешивании.';
  } else if (product.cat === 'leg') {
    first = `Целый окорок${month ? ` ${month}` : ''}.`;
    second = 'Цена за килограмм; вес и итоговую сумму подтвердим при взвешивании.';
  } else if (product.cat === 'sliced') {
    if (/хамон/iu.test(title)) {
      first = `Хамон${month ? ` ${month}` : ''}, нарезан и упакован в вакуум.`;
      second = label ? `Порция ${label} — открыл и на стол.` : 'Открыл — и на стол.';
    } else {
      first = `${shown}${label ? `, ${label}` : ''}.`;
      second = 'Готовая нарезка в вакууме.';
    }
  } else if (product.cat === 'cheese') {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    second = a2 ? 'Из молока A2 джерсейских коров, в вакууме.' : 'В вакуумной упаковке.';
  } else if (product.cat === 'olives') {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    second = serving[index % serving.length];
  } else if (product.cat === 'snacks') {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    if (/конфитюр|варенье|желе/iu.test(title)) second = 'К сыру, мясу и хлебу.';
    else if (/брускетт/iu.test(title)) second = 'На подсушенный хлеб — и готово.';
    else second = 'Готовая закуска: открыл и на стол.';
  } else if (product.cat === 'sweets') {
    first = `${shown}${label ? `, ${label}` : ''}${noSugar ? ', без сахара' : ''}.`;
    second = country ? `${country}, к чаю.` : 'К чаю или в дорогу.';
  } else if (product.cat === 'chocolate') {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    second = 'KREOLA, к кофе.';
  } else if (product.cat === 'oils') {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    second = variety ? `Сорт ${variety}, для салатов и готовых блюд.` : 'Для салатов и готовых блюд.';
  } else if (product.cat === 'spices') {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    second = /соль/iu.test(title) ? 'Для готовых блюд и гриля.' : 'Для мяса, овощей и гриля.';
  } else if (product.cat === 'extras') {
    first = `${shown}${dims ? `, ${dims}` : ''}.`;
    if (/нож/iu.test(title)) second = 'Для нарезки хамона дома.';
    else if (/хамонер/iu.test(title)) second = `${material ? `Материал — ${material}. ` : ''}Держит окорок, пока режете.`;
    else if (/сумк|шоппер/iu.test(title)) second = 'Для покупок и подарков.';
    else second = 'Для подачи хамона и закусок.';
  } else if (product.cat === 'certificate') {
    first = 'Подарочный сертификат.';
    second = 'Номинал и условия — в лавке.';
  } else {
    first = `${shown}${label ? `, ${label}` : ''}.`;
    second = 'К столу.';
  }

  if (['olives', 'snacks'].includes(product.cat) && composition) {
    second = `В составе: ${clipList(composition)}.`;
  }
  if (product.cat === 'sweets' && composition && !noSugar) {
    second = `В составе: ${clipList(composition)}.`;
  }
  if (['piece', 'leg', 'sliced'].includes(product.cat) && composition) {
    first = `${first} Состав: ${clipList(composition)}.`;
  }
  if (product.cat === 'oils' && raw && !composition) {
    second = `${clipList(raw, 240)}.`;
  }
  if (product.kind === 'quote') {
    second = product.cat === 'leg'
      ? 'Цену, вес и наличие уточним в Telegram.'
      : quoteVariants[index % quoteVariants.length];
  }
  if (noData && product.kind !== 'quote') {
    second = product.cat === 'extras'
      ? 'Материал и размеры уточним в лавке.'
      : gapVariants[index % gapVariants.length];
  }

  return {
    desc: `${endSentence(first)} ${endSentence(second)}`.trim(),
    needData: noData,
    dataNote: noData
      ? (product.cat === 'extras' ? 'нет описания/материала и размеров' : 'нет описания/состава')
      : '',
  };
};

const productOf = (entry) => {
  const packs = entry.packs ?? [];
  const pack = packs[0] ?? null;
  const perKg = Number(entry.pricePerKg) || 0;
  const base = {
    id: entry.id,
    title: fixTypos(entry.title),
    displayTitle: displayTitleOf(entry.title),
    cat: entry.category,
    aging: entry.agingMonths ?? null,
    image: imageOf(entry),
    thumb: thumbOf(entry),
    photo: photoOf(entry),
    sourceImage: sourceName(entry) ? `assets/img/${sourceName(entry)}` : null,
  };

  let product;
  if (pack && pack.price > 0) {
    product = {
      ...base,
      price: pack.price,
      label: pack.label || 'за шт.',
      grams: pack.weightG || null,
      kind: 'pack',
      perKg: perKg || null,
    };
  } else if (perKg > 0) {
    product = {
      ...base,
      price: null,
      label: 'от 50 г',
      grams: null,
      kind: 'weight',
      perKg,
    };
  } else {
    product = {
      ...base,
      price: null,
      label: 'по запросу',
      grams: null,
      kind: 'quote',
      perKg: null,
    };
  }

  return { ...product, ...descriptionOf(product, entry) };
};

const seen = new Set();
const products = [];
for (const entry of [...catalog.products, ...catalog.previews]) {
  if (seen.has(entry.id)) continue;
  seen.add(entry.id);
  products.push(productOf(entry));
}

const blurbs = {
  self: 'Восемь, четырнадцать и двадцать два месяца. Три нарезки — сравнить и выбрать свою.',
  evening: 'Нарезка 14 месяцев, оливки Gordal и хлебные палочки. Ужин без готовки.',
  gift: 'Хамон 24 месяца, сыр «Сальково» и вяленые томаты. Подарок, который съедят.',
};

const kitArt = {
  self: 'assets/brand/scenarios/self.webp',
  evening: 'assets/brand/scenarios/evening.webp',
  gift: 'assets/brand/scenarios/gift.webp',
};

const byId = new Map([...catalog.products, ...catalog.previews].map((entry) => [entry.id, entry]));

const kits = catalog.kits.map((kit) => {
  const items = kit.items.map(({ productId, packIdx }) => {
    const entry = byId.get(productId);
    if (!entry) throw new Error(`kit ${kit.id}: unknown product ${productId}`);
    const pack = entry.packs?.[packIdx];
    const price = pack ? pack.price : round(((entry.pricePerKg || 0) * 300) / 1000);
    if (!price) throw new Error(`kit ${kit.id}: no price for ${productId}`);
    return {
      id: entry.id,
      title: fixTypos(entry.title),
      displayTitle: displayTitleOf(entry.title),
      label: pack ? pack.label : '300 г',
      price,
      image: imageOf(entry),
      thumb: thumbOf(entry),
      approx: !pack,
    };
  });

  return {
    id: kit.id,
    label: kit.label,
    title: kit.title,
    blurb: blurbs[kit.id] ?? kit.description,
    image: kitArt[kit.id] ?? null,
    items,
    total: items.reduce((sum, item) => sum + item.price, 0),
  };
});

const categories = catalog.categories.map((category) => ({
  cat: category.cat,
  title: category.title,
  short: category.short,
  count: products.filter((product) => product.cat === category.cat).length,
}));

const data = { categories, kits, products };
await writeFile(target, `window.SITE_DATA=${JSON.stringify(data)};\n`, 'utf8');

const fixed = products.filter((product) => product.price !== null).length;
const weight = products.filter((product) => product.kind === 'weight').length;
const quote = products.filter((product) => product.kind === 'quote').length;
const noPhoto = products.filter((product) => product.photo !== 'ok').length;
console.log(
  `products ${products.length} (fixed ${fixed}, weight ${weight}, quote ${quote}), ` +
    `without normal photo ${noPhoto}, categories ${categories.length}, kits ${kits.length}`,
);
console.log(kits.map((kit) => `${kit.id}: ${kit.total} ₽`).join(' | '));
