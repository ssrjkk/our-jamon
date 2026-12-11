import { createBankCheckout, normalizeCheckoutPhone, validWeight } from './assets/checkout.js';

(() => {
  'use strict';

  const data = window.SITE_DATA;
  if (!data) return;

  const CART_KEY = 'hamon_v2_cart';
  const GROUP_PAGE = 6;
  const GROUP_STEP = 12;
  const money = new Intl.NumberFormat('ru-RU');
  const priceText = (value) => `${money.format(value)}\u00A0₽`;
  const perKgText = (value) => `${priceText(value)}/кг`;
  const displayTitleOf = (product) => product.displayTitle ?? product.title;
  const isWeight = (product) => product.kind === 'weight';

  const byId = new Map(data.products.map((product) => [product.id, product]));
  const categoryTitle = new Map(data.categories.map((category) => [category.cat, category.title]));
  const categoryShort = new Map(data.categories.map((category) => [category.cat, category.short]));
  const categoryOrder = new Map(data.categories.map((category, index) => [category.cat, index]));

  const categoryBlurbs = {
    piece: 'Цельный кусок. Режем под заказ и упаковываем в вакуум.',
    sliced: 'Нарезано и упаковано. Открыли — и на стол.',
    leg: 'Окорок целиком. Для тех, кто режет сам.',
    cheese: 'К хамону: солёное, сливочное, ореховое.',
    olives: 'Банки, брускетты и антипасти.',
    snacks: 'Паштеты, рийеты и хлебные палочки.',
    oils: 'Оливковое масло — финальный штрих.',
    spices: 'Соль, перец и смеси для гриля.',
    sweets: 'Вяленые фрукты и орехи к чаю.',
    chocolate: 'KREOLA. Плитка к кофе.',
    extras: 'Ножи, доски и хамонеры.',
    certificate: 'Пусть выбирает тот, кому дарите.',
  };

  const featuredIds = [
    'nf-00000212',
    'nf-00000004',
    'nf-00000179',
    'nf-00000208',
    'nf-00000217',
    'nf-00000180',
    'nf-00000181',
    'nf-00000182',
  ];

  const el = {
    head: document.querySelector('[data-head]'),
    menuBtn: document.querySelector('[data-menu-btn]'),
    mobileNav: document.querySelector('[data-mobile-nav]'),
    navCatalog: document.querySelectorAll('[data-nav="catalog"]'),
    scenarios: document.querySelector('[data-scenarios]'),
    featured: document.querySelector('[data-featured]'),
    chips: document.querySelector('[data-chips]'),
    search: document.querySelector('[data-search]'),
    groups: document.querySelector('[data-groups]'),
    catalogStatus: document.querySelector('[data-catalog-status]'),
    catalogEmpty: document.querySelector('[data-catalog-empty]'),
    catalogLede: document.querySelector('[data-catalog-lede]'),
    kit: document.querySelector('[data-kit]'),
    kitTitle: document.querySelector('[data-kit-title]'),
    kitBlurb: document.querySelector('[data-kit-blurb]'),
    kitTotal: document.querySelector('[data-kit-total]'),
    kitAdd: document.querySelector('[data-kit-add]'),
    kitClear: document.querySelector('[data-kit-clear]'),
    product: document.querySelector('[data-product]'),
    orderForm: document.querySelector('[data-order-form]'),
    checkoutEmpty: document.querySelector('[data-checkout-empty]'),
    checkoutLines: document.querySelector('[data-checkout-lines]'),
    checkoutTotal: document.querySelector('[data-checkout-total]'),
    summaryCount: document.querySelector('[data-summary-count]'),
    summaryMethod: document.querySelector('[data-summary-method]'),
    summaryPayment: document.querySelector('[data-summary-payment]'),
    approxNote: document.querySelector('[data-approx-note]'),
    checkoutStatus: document.querySelector('[data-checkout-status]'),
    tgFallback: document.querySelector('[data-tg-fallback]'),
    copyOrder: document.querySelector('[data-copy-order]'),
    addressField: document.querySelector('[data-address-field]'),
    cart: document.querySelector('[data-cart]'),
    cartBody: document.querySelector('[data-cart-body]'),
    cartFoot: document.querySelector('[data-cart-foot]'),
    cartNote: document.querySelector('[data-cart-note]'),
    total: document.querySelector('[data-total]'),
    checkoutTg: document.querySelector('[data-checkout-tg]'),
    closeCart: document.querySelector('[data-close]'),
    goCheckout: document.querySelector('[data-go-checkout]'),
    count: document.querySelector('[data-count]'),
    toast: document.querySelector('[data-toast]'),
    cartButton: document.querySelector('[data-open-cart]'),
    heroFacts: document.querySelector('[data-hero-facts]'),
    bento: document.querySelector('[data-bento]'),
    mini: document.querySelector('[data-mini]'),
    miniLines: document.querySelector('[data-mini-lines]'),
    miniTotal: document.querySelector('[data-mini-total]'),
    miniClose: document.querySelector('[data-mini-close]'),
    miniOpen: document.querySelector('[data-mini-open]'),
    miniCheckout: document.querySelector('[data-mini-checkout]'),
    quickDialog: document.querySelector('[data-quick-dialog]'),
    quickKicker: document.querySelector('[data-quick-kicker]'),
    quickTitle: document.querySelector('[data-quick-title]'),
    quickBody: document.querySelector('[data-quick-body]'),
    quickClose: document.querySelector('[data-quick-close]'),
  };

  const views = [...document.querySelectorAll('[data-view]')];
  const state = { cat: 'all', q: '', kit: null, menuOpen: false, miniOpen: false };
  const groupLimits = new Map();
  const desktopQuery = window.matchMedia('(min-width: 880px)');

  // iOS < 15.4 не знает <dialog>: showModal/close/open эмулируются атрибутом,
  // иначе корзина и быстрый просмотр падают с TypeError, а закрытые панели остаются в потоке.
  if (typeof document.createElement('dialog').showModal !== 'function') {
    document.documentElement.classList.add('legacy-modal');
    for (const dlg of [el.cart, el.quickDialog]) {
      if (!dlg) continue;
      Object.defineProperties(dlg, {
        open: {
          get() { return this.hasAttribute('open'); },
          set(value) {
            if (value) this.showModal();
            else this.close();
          },
          configurable: true,
        },
        showModal: {
          value() {
            this.setAttribute('open', '');
            document.documentElement.classList.add('legacy-open');
          },
          configurable: true,
          writable: true,
        },
        close: {
          value() {
            this.removeAttribute('open');
            if (!document.querySelector('dialog[open]')) {
              document.documentElement.classList.remove('legacy-open');
            }
            this.dispatchEvent(new Event('close'));
          },
          configurable: true,
          writable: true,
        },
      });
    }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      document.querySelector('dialog[open]')?.close();
    });
    document.addEventListener('click', (event) => {
      const open = document.querySelector('dialog[open]');
      if (open && !open.contains(event.target)) open.close();
    }, true);
  }

  let routeName = 'home';
  let renderedProductId = null;
  let productQty = 1;
  let quickProductId = null;
  let quickQty = 1;
  let pendingKit = null;
  let firstRoute = true;
  let toastTimer = 0;
  let cartOpener = null;
  let quickOpener = null;
  let miniOpener = null;
  let scrollTicking = false;
  let lastScrollY = window.scrollY;
  let backNavigation = false;
  let currentRouteKey = null;
  const scrollMemory = new Map();

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  const plural = (n, forms) => {
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return forms[2];
    if (last === 1) return forms[0];
    if (last >= 2 && last <= 4) return forms[1];
    return forms[2];
  };

  const reducedMotion = () =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const arrowIcon = () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M2.5 8h10M8.5 3.5 13 8l-4.5 4.5');
    svg.append(path);
    return svg;
  };

  const quickIcon = () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const eye = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    eye.setAttribute('d', 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z');
    const pupil = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    pupil.setAttribute('cx', '12');
    pupil.setAttribute('cy', '12');
    pupil.setAttribute('r', '2.6');
    svg.append(eye, pupil);
    return svg;
  };

  /* ---------- Моушн ---------- */

  const revealSeen = new WeakSet();
  const revealReady = !reducedMotion() && 'IntersectionObserver' in window;
  let revealObserver = null;

  if (revealReady) {
    document.documentElement.classList.add('reveal-ready');
    revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-in');
          revealObserver.unobserve(entry.target);
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -36px 0px' },
    );
  }

  const scanReveals = (root = document) => {
    const nodes = root.matches?.('[data-reveal]')
      ? [root]
      : [...root.querySelectorAll('[data-reveal]')];
    nodes.forEach((node) => {
      if (revealSeen.has(node)) return;
      revealSeen.add(node);
      if (!revealReady) {
        node.classList.add('is-in');
        return;
      }
      const siblings = node.parentElement ? [...node.parentElement.children] : [];
      node.style.setProperty('--reveal-i', String(Math.min(siblings.indexOf(node), 8)));
      revealObserver.observe(node);
    });
  };

  const countUp = (node) => {
    const target = Number(node.dataset.countTo);
    if (!Number.isFinite(target)) return;
    if (reducedMotion()) {
      node.textContent = String(target);
      return;
    }
    const start = performance.now();
    const duration = 900;
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      node.textContent = String(Math.round(target * eased));
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const initCountUps = (root = document) => {
    root.querySelectorAll('[data-count-to]').forEach(countUp);
  };

  const flyToCart = (source, text = '+1') => {
    if (!source || !el.count || reducedMotion()) return;
    const from = source.getBoundingClientRect();
    const to = el.count.getBoundingClientRect();
    if (!from.width || !to.width) return;
    if (to.bottom < 8 || to.top > window.innerHeight - 8) return;
    const node = make('span', 'fly', text);
    node.setAttribute('aria-hidden', 'true');
    node.style.left = `${from.left + from.width / 2}px`;
    node.style.top = `${from.top + from.height / 2}px`;
    document.body.append(node);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    try {
      const anim = node.animate(
        [
          { transform: 'translate(-50%, -50%) scale(1)', opacity: 1 },
          {
            transform: `translate(calc(-50% + ${dx * 0.42}px), calc(-50% + ${dy * 0.42 - 34}px)) scale(1.22)`,
            opacity: 1,
            offset: 0.55,
          },
          {
            transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.35)`,
            opacity: 0,
          },
        ],
        { duration: 680, easing: 'cubic-bezier(.2,.7,.25,1)' },
      );
      anim.addEventListener('finish', () => node.remove(), { once: true });
    } catch {
      node.remove();
    }
    window.setTimeout(() => node.remove(), 900);
  };

  const scrollInstant = (top) => {
    const root = document.documentElement;
    const prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    window.scrollTo({ top, left: 0 });
    root.style.scrollBehavior = prev;
  };

  const animateRouteIn = () => {
    const active = document.querySelector('[data-view]:not([hidden])');
    if (!active || reducedMotion()) return;
    active.classList.remove('route-in');
    void active.offsetWidth;
    active.classList.add('route-in');
    active.addEventListener('animationend', () => active.classList.remove('route-in'), { once: true });
  };

  /* ---------- Карточки товара ---------- */

  const sortKey = (product) => categoryOrder.get(product.cat) ?? 99;

  const metaText = (product) => {
    const parts = [];
    const title = displayTitleOf(product);
    if (product.aging && !new RegExp(`${product.aging}\\s*мес`, 'i').test(title)) {
      parts.push(`${product.aging} мес.`);
    }
    if (product.kind === 'quote') parts.push(`${categoryShort.get(product.cat) ?? 'под заказ'} · под заказ`);
    else if (isWeight(product)) parts.push(`${product.label} · по весу`);
    else parts.push(product.label);
    return parts.join(' · ');
  };

  const monogram = (product, large = false) => {
    const box = make('span', large ? 'monogram monogram--large' : 'monogram');
    box.setAttribute('aria-hidden', 'true');
    const letters = make('span', 'monogram-letters', 'НХ');
    const category = make('span', 'monogram-cat', categoryShort.get(product?.cat) ?? '');
    box.append(letters, category);
    return box;
  };

  const makeCard = (product) => {
    const card = make('article', 'card');
    card.dataset.reveal = '';
    const title = displayTitleOf(product);

    const media = make(product.image ? 'a' : 'div', 'card-media');
    if (product.image) {
      media.href = `#/p/${encodeURIComponent(product.id)}`;
      media.setAttribute('aria-label', `${title} — подробнее`);
    }

    if (product.image) {
      const img = make('img');
      img.src = product.thumb ?? product.image;
      img.alt = title;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.fetchPriority = 'low';
      img.width = 640;
      img.height = 640;
      media.append(img);
    } else {
      media.classList.add('card-noimg');
      media.append(monogram(product));
    }

    const body = make('div', 'card-body');

    const heading = make('h3', 'card-title');
    const titleLink = make('a', null, title);
    titleLink.href = `#/p/${encodeURIComponent(product.id)}`;
    titleLink.title = product.title;
    heading.append(titleLink);

    const meta = make(
      'p',
      'card-meta',
      isWeight(product) ? `${product.label} · цена за кг` : metaText(product),
    );
    const buy = make('div', 'card-buy');
    const price = make('span', 'card-price');

    if (product.kind === 'quote') {
      price.classList.add('is-quote');
      price.textContent = 'по запросу';
      const ask = make('a', 'ask-quote');
      ask.href = `https://t.me/mvn_ge?text=${encodeURIComponent(`Здравствуйте! Интересует «${product.title}».`)}`;
      ask.target = '_blank';
      ask.rel = 'noopener';
      ask.setAttribute('aria-label', `Спросить о позиции «${title}» в Telegram`);
      ask.append('Уточнить наличие', arrowIcon());
      buy.append(price, ask);
    } else {
      if (isWeight(product)) price.classList.add('is-weight');
      price.textContent = isWeight(product) ? perKgText(product.perKg) : priceText(product.price);
      const add = make('button', 'add', 'В корзину');
      add.type = 'button';
      add.dataset.add = product.id;
      add.setAttribute('aria-label', `Добавить «${title}», ${product.label}`);
      buy.append(price, add);
    }

    body.append(heading, meta, buy);
    const quick = make('button', 'quick-open');
    quick.type = 'button';
    quick.dataset.quick = product.id;
    quick.setAttribute('aria-label', `Быстрый просмотр «${title}»`);
    quick.append(quickIcon());
    card.append(media, quick, body);
    return card;
  };

  /* ---------- Сценарии и витрина ---------- */

  const scenarioAlt = {
    self: 'Нарезка хамона в вакууме — набор «Для себя»',
    evening: 'Хамон, нарезанный соломкой, в миске — сценарий «К столу»',
    gift: 'Окорок хамона на красном фоне — сценарий «На подарок»',
  };

  const renderScenarios = () => {
    const fragment = document.createDocumentFragment();
    data.kits.forEach((kit, index) => {
      const card = make('a', 'scenario');
      card.id = `scenario-${kit.id}`;
      card.href = '#/catalog';
      card.dataset.kitId = kit.id;
      card.dataset.reveal = '';

      const img = make('img');
      img.src = kit.image;
      img.alt = scenarioAlt[kit.id] ?? kit.title;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.fetchPriority = 'low';
      img.width = 640;
      img.height = kit.id === 'self' ? 853 : 1138;

      const body = make('div', 'scenario-body');
      const kicker = make('p', 'kicker', `${String(index + 1).padStart(2, '0')} · ${kit.label}`);
      const title = make('h3', null, kit.title);
      const blurb = make('p', 'scenario-blurb', kit.blurb);

      const meta = make('div', 'scenario-meta');
      const sum = make('span', 'scenario-price', `набор ${priceText(kit.total)}`);
      const cta = make('span', 'scenario-cta');
      cta.append('Собрать', arrowIcon());
      meta.append(sum, cta);

      body.append(kicker, title, blurb, meta);
      card.append(img, body);
      fragment.append(card);
    });
    el.scenarios.append(fragment);
    scanReveals(el.scenarios);
  };

  const renderFeatured = () => {
    const chosen = [];
    const seen = new Set();
    const push = (product) => {
      if (!product || seen.has(product.id) || chosen.length >= 8) return;
      if (!product.image || product.kind === 'quote') return;
      seen.add(product.id);
      chosen.push(product);
    };

    featuredIds.forEach((id) => push(byId.get(id)));
    if (chosen.length < 8) {
      data.products
        .slice()
        .sort((a, b) => sortKey(a) - sortKey(b))
        .forEach(push);
    }

    const fragment = document.createDocumentFragment();
    chosen.slice(0, 8).forEach((product) => fragment.append(makeCard(product)));
    el.featured.append(fragment);
    scanReveals(el.featured);
  };

  /* ---------- Цифры на главной ---------- */

  const dataFacts = () => {
    const priced = data.products.filter((product) => product.kind !== 'quote').length;
    const quote = data.products.filter((product) => product.kind === 'quote').length;
    const ages = data.products.map((product) => product.aging).filter(Boolean);
    const minAge = Math.min(...ages);
    const maxAge = Math.max(...ages);
    return { priced, quote, total: data.products.length, minAge, maxAge };
  };

  const renderHeroFacts = () => {
    if (!el.heroFacts) return;
    const facts = dataFacts();
    el.heroFacts.replaceChildren();
    const add = (value, caption, count = false) => {
      const item = make('li');
      const strong = make('b', null, count ? '0' : value);
      if (count) strong.dataset.countTo = String(value);
      strong.style.minWidth = `${String(value).length}ch`;
      item.append(strong, ` ${caption}`);
      el.heroFacts.append(item);
    };
    add(`${facts.minAge}–${facts.maxAge}`, 'мес выдержки');
    add(facts.priced, 'с ценой', true);
    add(facts.quote, 'по запросу', true);
    add(data.categories.length, 'групп', true);
    initCountUps(el.heroFacts);
  };

  const bentoVisual = (type) => {
    const box = make('span', `bv bv--${type}`);
    box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 5; i += 1) box.append(make('i'));
    return box;
  };

  const renderBento = () => {
    if (!el.bento) return;
    const facts = dataFacts();
    const cells = [
      {
        value: facts.priced,
        count: true,
        caption: plural(facts.priced, ['позиция с ценой', 'позиции с ценой', 'позиций с ценой']),
        note: 'цены — как в лавке',
        visual: 'bars',
        size: 4,
      },
      {
        value: facts.quote,
        count: true,
        caption: 'по запросу',
        note: 'цену скажем в Telegram',
        visual: 'dots',
        size: 2,
      },
      {
        value: data.categories.length,
        count: true,
        caption: 'групп в каталоге',
        note: 'от хамона до аксессуаров',
        visual: 'stack',
        size: 3,
      },
      {
        value: data.kits.length,
        count: true,
        caption: 'готовых набора',
        note: 'для себя, к столу, в подарок',
        visual: 'cards',
        size: 3,
      },
      {
        value: `${facts.minAge}–${facts.maxAge}`,
        caption: 'месяцев выдержки',
        note: 'весь диапазон — в лавке',
        visual: 'timeline',
        size: 6,
      },
      {
        value: 'от 50 г',
        caption: 'нарезаем по весу',
        note: 'вакуум сразу после нарезки',
        visual: 'ruler',
        size: 6,
      },
      {
        value: facts.total,
        count: true,
        caption: 'позиций всего',
        note: 'сверили с прайсом',
        visual: 'grid',
        size: 3,
      },
      {
        value: '4П',
        caption: 'Сытнинская пл.',
        note: 'самовывоз с рынка',
        visual: 'pin',
        size: 5,
      },
      {
        value: 'Вт–Вс',
        caption: '10:30–20:30',
        note: 'рынок «Сытный»',
        visual: 'clock',
        size: 4,
      },
      {
        value: '3',
        caption: 'службы доставки',
        note: 'СДЭК · Яндекс · Drivee',
        visual: 'route',
        size: 6,
      },
      {
        value: '0',
        caption: 'онлайн-оплат',
        note: 'платите при получении',
        visual: 'receipt',
        size: 3,
      },
      {
        value: '@mvn_ge',
        caption: 'Telegram лавки',
        note: 'заказ и вопросы',
        visual: 'plane',
        size: 3,
        href: 'https://t.me/mvn_ge',
      },
    ];

    const fragment = document.createDocumentFragment();
    cells.forEach((cell) => {
      const node = make(cell.href ? 'a' : 'article', `bento-cell bento-cell--${cell.size}`);
      node.dataset.reveal = '';
      if (cell.href) {
        node.classList.add('bento-cell--handle');
        node.href = cell.href;
        node.target = '_blank';
        node.rel = 'noopener';
      }
      const text = make('div', 'bento-text');
      const number = make('strong', 'bento-num');
      if (cell.count) {
        const span = make('span', null, '0');
        span.dataset.countTo = String(cell.value);
        number.append(span);
      } else {
        number.textContent = cell.value;
      }
      text.append(number, make('p', 'bento-cap', cell.caption));
      node.append(bentoVisual(cell.visual), text);
      if (cell.note) node.append(make('p', 'bento-note', cell.note));
      fragment.append(node);
    });
    el.bento.replaceChildren(fragment);
    scanReveals(el.bento);
    initCountUps(el.bento);
  };

  /* ---------- Каталог ---------- */

  const resetGroupLimits = () => groupLimits.clear();

  const catalogList = () => {
    let list = data.products.slice().sort((a, b) => sortKey(a) - sortKey(b));

    if (state.kit) {
      const kit = data.kits.find((item) => item.id === state.kit);
      if (kit) {
        const order = new Map(kit.items.map((item, index) => [item.id, index]));
        list = list
          .filter((product) => order.has(product.id))
          .sort((a, b) => order.get(a.id) - order.get(b.id));
      }
    } else if (state.cat !== 'all') {
      list = list.filter((product) => product.cat === state.cat);
    }

    const query = state.q.trim().toLowerCase();
    if (query) {
      const words = query.split(/\s+/);
      list = list.filter((product) => {
        const haystack = `${displayTitleOf(product)} ${product.title}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      });
    }

    return list;
  };

  const updateCatalogLede = () => {
    let text = 'Цены как в лавке.';
    if (state.kit) {
      const kit = data.kits.find((item) => item.id === state.kit);
      if (kit) {
        text = `${kit.label} · ${kit.items.length} ${plural(kit.items.length, ['позиция', 'позиции', 'позиций'])} в наборе`;
      }
    } else if (state.q.trim()) {
      const category = state.cat === 'all' ? '' : ` · ${categoryTitle.get(state.cat) ?? ''}`;
      text = `Результаты по запросу «${state.q.trim()}»${category}.`;
    } else if (state.cat !== 'all') {
      const category = data.categories.find((item) => item.cat === state.cat);
      if (category) {
        text = `${category.title} · ${category.count} ${plural(category.count, ['позиция', 'позиции', 'позиций'])}`;
      }
    }
    el.catalogLede.textContent = text;
  };

  const updateCatalogStatus = (total) => {
    let text = `${total} ${plural(total, ['позиция', 'позиции', 'позиций'])}`;
    if (state.kit) {
      text = `Набор · ${text}`;
    } else if (state.q.trim()) {
      text = `${text} по запросу «${state.q.trim()}»`;
    } else if (state.cat !== 'all') {
      const title = categoryTitle.get(state.cat);
      if (title) text = `${title} · ${text}`;
    } else {
      text = `${text} · ${data.categories.length} групп`;
    }
    el.catalogStatus.textContent = text;
    el.catalogEmpty.hidden = total !== 0;
  };

  const makeGroup = (category, products) => {
    const section = make('section', 'group');
    section.id = `group-${category.cat}`;

    const head = make('header', 'group-head');
    const title = make('h2', null, category.title);
    const count = make('span', 'group-count', String(products.length));
    title.append(' ', count);
    const blurb = make('p', 'group-blurb', categoryBlurbs[category.cat] ?? '');
    head.append(title, blurb);

    const limit = groupLimits.get(category.cat) ?? GROUP_PAGE;
    const grid = make('div', 'grid grid--catalog');
    products.slice(0, limit).forEach((product) => grid.append(makeCard(product)));
    section.append(head, grid);

    if (products.length > limit) {
      const wrap = make('div', 'group-more-wrap');
      const more = make(
        'button',
        'btn btn-ghost btn-sm',
        `Показать ещё ${Math.min(GROUP_STEP, products.length - limit)}`,
      );
      more.type = 'button';
      more.dataset.groupMore = category.cat;
      wrap.append(more);
      section.append(wrap);
    }

    scanReveals(section);
    return section;
  };

  const renderCatalog = () => {
    const list = catalogList();
    el.groups.replaceChildren();
    updateCatalogStatus(list.length);
    if (!list.length) return;

    if (state.kit || state.q.trim()) {
      const grid = make('div', 'grid grid--catalog');
      list.forEach((product) => grid.append(makeCard(product)));
      el.groups.append(grid);
      scanReveals(grid);
      return;
    }

    const categories =
      state.cat === 'all'
        ? data.categories
        : data.categories.filter((category) => category.cat === state.cat);

    categories.forEach((category) => {
      const products = list.filter((product) => product.cat === category.cat);
      if (products.length) el.groups.append(makeGroup(category, products));
    });
  };

  const syncChips = () => {
    el.chips.querySelectorAll('[data-cat]').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(chip.dataset.cat === state.cat && !state.kit));
    });
  };

  const renderChips = () => {
    const fragment = document.createDocumentFragment();
    [{ cat: 'all', short: 'Всё', title: 'Все позиции', count: data.products.length }, ...data.categories].forEach(
      (category) => {
        const chip = make('button', 'chip', category.short);
        chip.type = 'button';
        chip.dataset.cat = category.cat;
        chip.setAttribute('aria-pressed', String(category.cat === 'all'));
        chip.setAttribute('aria-label', `${category.short}, ${category.count} ${plural(category.count, ['позиция', 'позиции', 'позиций'])}`);
        fragment.append(chip);
      },
    );
    el.chips.append(fragment);
  };

  const resetFilters = () => {
    state.cat = 'all';
    state.q = '';
    state.kit = null;
    el.search.value = '';
    el.kit.hidden = true;
    resetGroupLimits();
  };

  const applyKit = (kitId) => {
    const kit = data.kits.find((item) => item.id === kitId);
    if (!kit) return;
    resetFilters();
    state.kit = kit.id;
    el.kit.hidden = false;
    el.kitTitle.textContent = kit.title;
    el.kitBlurb.textContent = kit.blurb;
    el.kitTotal.textContent = `набор · ${priceText(kit.total)}`;
    updateCatalogLede();
    syncChips();
    renderCatalog();
    requestAnimationFrame(() => {
      document.getElementById('catalog')?.scrollIntoView({
        behavior: reducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
    });
  };

  const clearKit = () => {
    state.kit = null;
    el.kit.hidden = true;
    state.cat = 'all';
    state.q = '';
    el.search.value = '';
    resetGroupLimits();
    updateCatalogLede();
    syncChips();
    renderCatalog();
  };

  const setCatalogCat = (cat) => {
    state.cat = cat;
    state.kit = null;
    el.kit.hidden = true;
    resetGroupLimits();
    updateCatalogLede();
    syncChips();
    renderCatalog();
  };

  const goKit = (kitId) => {
    if (routeName === 'catalog') {
      applyKit(kitId);
      return;
    }
    pendingKit = kitId;
    location.hash = '#/catalog';
  };

  /* ---------- Корзина ---------- */

  const normalizeLine = (line) => {
    if (!line || typeof line.id !== 'string') return null;
    const product = byId.get(line.id);
    if (!product) return null;
    const kind = line.kind ?? product.kind;
    if (kind === 'quote') return null;
    const price = kind === 'weight' ? null : (Number.isFinite(line.price) ? line.price : product.price);
    if (kind !== 'weight' && !Number.isFinite(price)) return null;
    const label = line.label ?? product.label;
    return {
      key: line.key ?? `${product.id}|${label}`,
      id: product.id,
      title: displayTitleOf(product),
      label,
      price,
      kind,
      perKg: product.perKg ?? line.perKg ?? null,
      image: product.thumb ?? product.image ?? line.image ?? null,
      qty: Math.min(99, Math.max(1, Math.round(Number(line.qty) || 1))),
      ...(kind === 'weight' ? { weightG: validWeight(line.weightG) ? line.weightG : line.weightG === undefined ? 50 : null } : {}),
    };
  };

  const loadCart = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeLine).filter(Boolean);
    } catch {
      return [];
    }
  };

  let cart = loadCart();
  const checkoutHost = document.documentElement.dataset.checkoutHost;
  const bankMode = checkoutHost === 'self';
  if (bankMode && location.hash.startsWith('#/checkout?items=')) {
    const input = new URLSearchParams(location.hash.split('?')[1]).get('items');
    try {
      const rows = JSON.parse(input);
      if (!Array.isArray(rows) || !rows.length || rows.length > data.products.length) throw new Error();
      const imported = rows.map(([id, qty, weightG]) => {
        const product = byId.get(id);
        if (!product || product.kind === 'quote' || !Number.isInteger(qty) || qty < 1 || qty > 99) throw new Error();
        return normalizeLine({ id, qty, weightG });
      });
      cart = imported;
      try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch { /* private browsing */ }
    } catch {
      location.replace('#/catalog');
      return location.reload();
    }
    history.replaceState(null, '', '#/checkout');
  }

  const cartCount = () => cart.reduce((sum, line) => sum + line.qty, 0);
  const cartHasWeight = () => cart.some((line) => line.kind === 'weight');
  const cartFixedTotal = () =>
    cart.reduce((sum, line) => sum + (Number.isFinite(line.price) ? line.price * line.qty : 0), 0);

  const weightEstimate = (line) => validWeight(line.weightG) && Number.isFinite(line.perKg)
    ? Math.round(line.perKg * line.weightG * line.qty / 1000)
    : null;
  const totalText = () => {
    const fixed = cartFixedTotal();
    const weights = cart.filter(line => line.kind === 'weight').map(weightEstimate);
    if (!weights.length) return priceText(fixed);
    const estimate = fixed + weights.reduce((sum, value) => sum + (value ?? 0), 0);
    if (weights.includes(null)) return estimate > 0 ? `≈ ${priceText(estimate)} + по весу` : 'по весу';
    return `≈ ${priceText(estimate)}`;
  };
  const lineSumText = (line) => {
    if (line.kind !== 'weight') return priceText(line.price * line.qty);
    const estimate = weightEstimate(line);
    return estimate === null ? 'по весу' : `≈ ${priceText(estimate)}`;
  };
  const lineQuantityText = (line) => line.kind === 'weight' && validWeight(line.weightG)
    ? `${line.weightG} г × ${line.qty} = ${line.weightG * line.qty} г`
    : `${line.label} × ${line.qty}`;
  const cartMessageTotal = () => cartHasWeight()
    ? `Ориентир по товарам: ${totalText()} — точный вес и сумму подтвердит лавка`
    : `Итого: ${totalText()}`;

  const persist = () => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      /* приватный режим — корзина живёт до перезагрузки */
    }
  };

  const hideToast = () => {
    el.toast.classList.remove('is-shown');
  };

  const showToast = (text, action = null) => {
    el.toast.replaceChildren(make('span', 'toast-text', text));
    if (action) {
      const button = make('button', 'toast-action', action.label);
      button.type = 'button';
      button.addEventListener('click', () => {
        hideToast();
        action.onClick();
      });
      el.toast.append(button);
    }
    const host = el.cart.open ? el.cart : document.body;
    if (el.toast.parentElement !== host) host.append(el.toast);
    el.toast.classList.add('is-shown');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(hideToast, action ? 7000 : 1900);
  };

  const updateBadge = (animate = false) => {
    const count = cartCount();
    document.querySelectorAll('[data-count]').forEach((node) => {
      node.textContent = String(count);
    });
    document.querySelectorAll('[data-open-cart]').forEach((button) => {
      button.setAttribute('aria-controls', desktopQuery.matches && count && !el.cart.open ? el.mini.id : el.cart.id);
      button.setAttribute('aria-expanded', String(el.cart.open || state.miniOpen));
      button.setAttribute(
        'aria-label',
        `Корзина, ${count} ${plural(count, ['позиция', 'позиции', 'позиций'])}`,
      );
    });
    if (animate && el.count) {
      el.count.classList.remove('pop');
      void el.count.offsetWidth;
      el.count.classList.add('pop');
    }
  };

  const buildCartText = () => {
    const lines = cart.map(
      (line) => `• ${line.title} — ${lineQuantityText(line)} — ${lineSumText(line)}`,
    );
    const total = cartMessageTotal();
    return ['Здравствуйте! Заказ с сайта:', ...lines, total].join('\n');
  };

  const checkoutHref = () => `https://t.me/mvn_ge?text=${encodeURIComponent(buildCartText())}`;

  const makeLine = (line) => {
    const row = make('div', 'cart-line');
    row.dataset.key = line.key;

    const thumb = make('div', 'thumb');
    if (line.image) {
      const img = make('img');
      img.src = line.image;
      img.alt = '';
      img.width = 160;
      img.height = 160;
      img.loading = 'lazy';
      thumb.append(img);
    } else {
      thumb.classList.add('thumb--noimg');
      thumb.append(monogram(byId.get(line.id)));
    }

    const main = make('div', 'line-main');
    const title = make('p', 'line-title', line.title);
    const meta = make('p', 'line-meta', line.kind === 'weight' ? perKgText(line.perKg) : line.label);

    const stepper = make('div', 'stepper');
    const dec = make('button', null, '−');
    dec.type = 'button';
    dec.dataset.dec = '';
    dec.setAttribute(
      'aria-label',
      line.qty === 1 ? `Удалить «${line.title}»` : `Уменьшить количество «${line.title}»`,
    );
    const output = make('output', null, String(line.qty));
    output.setAttribute('aria-label', `Количество: ${line.qty}`);
    const inc = make('button', null, '+');
    inc.type = 'button';
    inc.dataset.inc = '';
    inc.setAttribute('aria-label', `Увеличить количество «${line.title}»`);
    stepper.append(dec, output, inc);

    main.append(title, meta);
    if (line.kind === 'weight') {
      row.classList.add('cart-line--weight');
      const controls = make('div', 'weight-controls');
      const field = make('label', 'weight-field', 'Вес порции, г');
      const input = make('input');
      Object.assign(input, { type: 'number', inputMode: 'numeric', min: '50', max: '2000', step: '1',
        value: line.weightG ?? '', name: 'weight-' + line.id, required: true });
      input.dataset.lineWeight = '';
      input.setAttribute('aria-label', `Вес порции для «${line.title}», г`);
      if (!validWeight(line.weightG)) input.setAttribute('aria-invalid', 'true');
      const quantity = make('div', 'weight-field');
      quantity.append(make('span', null, 'Количество'), stepper);
      field.append(input);
      controls.append(field, quantity);
      const measured = make('p', 'weight-reading', lineQuantityText(line));
      measured.dataset.lineMeasurement = '';
      main.append(controls, measured);
    } else {
      main.append(stepper);
    }

    const side = make('div', 'line-side');
    const sum = make('span', 'line-price', lineSumText(line));
    sum.dataset.lineSum = '';
    const remove = make('button', 'line-remove', 'Удалить');
    remove.type = 'button';
    remove.dataset.remove = '';
    remove.setAttribute('aria-label', `Удалить «${line.title}»`);
    side.append(sum, remove);

    row.append(thumb, main, side);
    return row;
  };

  const renderCart = () => {
    const empty = cart.length === 0;
    el.cartBody.replaceChildren();
    el.cartFoot.hidden = empty;

    if (empty) {
      const box = make('div', 'cart-empty');
      const mark = make('span', 'brand-mark');
      mark.setAttribute('aria-hidden', 'true');
      const text = make('p', null, 'Пока пусто. Начните со сценария или каталога.');
      const actions = make('div', 'cart-empty-actions');
      const toCatalog = make('a', 'btn btn-solid btn-sm', 'В каталог');
      toCatalog.href = '#/catalog';
      toCatalog.dataset.closeCart = '';
      const toScenarios = make('a', 'btn btn-ghost btn-sm', 'К сценариям');
      toScenarios.href = '#scenarios';
      toScenarios.dataset.closeCart = '';
      actions.append(toCatalog, toScenarios);
      box.append(mark, text, actions);
      el.cartBody.append(box);
      return;
    }

    cart.forEach((line) => el.cartBody.append(makeLine(line)));
    el.total.textContent = totalText();
    el.cart.querySelector('[data-cart-total-label]').textContent = cartHasWeight() ? 'Ориентир по товарам' : 'Итого';
    el.checkoutTg.href = checkoutHref();
    if (el.cartNote) el.cartNote.hidden = !cartHasWeight();
  };

  const renderCheckoutLines = () => {
    el.checkoutLines.replaceChildren();
    cart.forEach((line) => el.checkoutLines.append(makeLine(line)));
  };

  const updateCheckoutTotals = () => {
    const count = cart.length;
    el.summaryCount.textContent = `${count} ${plural(count, ['позиция', 'позиции', 'позиций'])}`;
    el.checkoutTotal.textContent = totalText();
    el.orderForm.querySelector('[data-summary-title]').textContent = cartHasWeight() ? 'Ориентир по товарам' : 'Итого';
    if (el.approxNote) el.approxNote.hidden = !cartHasWeight();
  };

  const renderCheckout = () => {
    const has = cart.length > 0;
    el.checkoutEmpty.hidden = has;
    el.orderForm.hidden = !has;
    if (!has) {
      el.checkoutStatus.textContent = '';
      el.tgFallback.hidden = true;
      return;
    }
    renderCheckoutLines();
    updateCheckoutTotals();
    syncMethod();
    syncPayment();
  };

  const renderMini = () => {
    if (!el.mini) return;
    el.miniLines.replaceChildren();
    const shown = cart.slice(0, 3);
    shown.forEach((line) => {
      const row = make('div', 'mini-line');
      const thumb = make('span', 'mini-thumb');
      if (line.image) {
        const img = make('img');
        img.src = line.image;
        img.alt = '';
        img.width = 80;
        img.height = 80;
        img.loading = 'lazy';
        thumb.append(img);
      } else {
        thumb.classList.add('mini-thumb--noimg');
        thumb.append(monogram(byId.get(line.id)));
      }
      const copy = make('span', 'mini-copy');
      copy.append(
        make('span', 'mini-name', line.title),
        make('span', 'mini-qty', `${line.label} × ${line.qty}`),
      );
      row.append(thumb, copy, make('span', 'mini-price', lineSumText(line)));
      el.miniLines.append(row);
    });
    if (cart.length > 3) {
      el.miniLines.append(make('p', 'mini-more', `Ещё ${cart.length - 3} ${plural(cart.length - 3, ['позиция', 'позиции', 'позиций'])}`));
    }
    el.miniTotal.textContent = totalText();
    if (el.miniCheckout) el.miniCheckout.hidden = cart.length === 0;
  };

  const syncCart = (animate = false) => {
    updateBadge(animate);
    renderCart();
    if (state.miniOpen) renderMini();
    if (routeName === 'checkout') {
      clearCheckoutResult();
      renderCheckout();
    }
  };

  const addToCart = (productId, options = {}) => {
    const product = byId.get(productId);
    if (!product || product.kind === 'quote') return false;
    const kind = options.kind ?? product.kind;
    const label = options.label ?? product.label;
    const price = kind === 'weight' ? null : (options.price ?? product.price);
    if (kind !== 'weight' && !Number.isFinite(price)) return false;
    const key = `${product.id}|${label}`;
    const existing = cart.find((line) => line.key === key);
    if (existing) {
      existing.qty = Math.min(99, existing.qty + (options.qty ?? 1));
    } else {
      cart.push({
        key,
        id: product.id,
        title: options.title ?? displayTitleOf(product),
        label,
        price,
        kind,
        perKg: product.perKg ?? null,
        image: product.thumb ?? product.image ?? null,
        qty: options.qty ?? 1,
        ...(kind === 'weight' ? { weightG: 50 } : {}),
      });
    }
    persist();
    syncCart(true);
    return true;
  };

  const removeWithUndo = (key) => {
    const index = cart.findIndex((item) => item.key === key);
    if (index < 0) return;
    const [line] = cart.splice(index, 1);
    persist();
    syncCart(false);
    showToast(`«${line.title}» удалено`, {
      label: 'Вернуть',
      onClick: () => {
        cart.splice(Math.min(index, cart.length), 0, line);
        persist();
        syncCart(true);
      },
    });
  };

  const changeQty = (key, delta) => {
    const line = cart.find((item) => item.key === key);
    if (!line) return;
    const next = line.qty + delta;
    if (next <= 0) removeWithUndo(key);
    else {
      line.qty = Math.min(99, next);
      persist();
      syncCart(false);
    }
  };

  const removeLine = (key) => removeWithUndo(key);

  /* ---------- Карточка товара ---------- */

  const productAddLabel = (product, qty) => {
    if (isWeight(product)) return 'В корзину';
    return `В корзину · ${priceText(product.price * qty)}`;
  };

  const syncProductQty = () => {
    const output = el.product.querySelector('[data-product-qty]');
    if (output) output.textContent = String(productQty);
    const add = el.product.querySelector('[data-product-add]');
    const product = byId.get(renderedProductId);
    if (add && product) add.textContent = productAddLabel(product, productQty);
  };

  const renderProduct = (id) => {
    const product = byId.get(id);
    if (!product) return;

    renderedProductId = id;
    productQty = 1;
    el.product.replaceChildren();
    const titleText = displayTitleOf(product);

    const crumbs = make('nav', 'crumbs');
    crumbs.setAttribute('aria-label', 'Хлебные крошки');
    const homeLink = make('a', null, 'Главная');
    homeLink.href = '#/';
    const catLink = make('a', null, categoryTitle.get(product.cat) ?? 'Каталог');
    catLink.href = '#/catalog';
    catLink.dataset.filterCat = product.cat;
    const current = make('span', null, titleText);
    current.setAttribute('aria-current', 'page');
    crumbs.append(homeLink, make('span', 'crumb-sep', '/'), catLink, make('span', 'crumb-sep', '/'), current);

    const layout = make('div', 'product');

    const media = make('div', 'product-media');
    if (product.image) {
      const img = make('img');
      img.src = product.image;
      img.alt = titleText;
      img.width = 640;
      img.height = 640;
      img.decoding = 'async';
      media.append(img);
    } else {
      media.classList.add('product-noimg');
      media.append(monogram(product, true));
    }

    const info = make('div', 'product-info');
    const kicker = make('p', 'kicker', categoryTitle.get(product.cat) ?? 'Лавка');
    const title = make('h1', null, titleText);
    title.id = 'product-title';
    title.tabIndex = -1;
    const meta = make('p', 'product-meta', metaText(product));
    const desc = make('p', 'product-desc', product.desc || categoryBlurbs[product.cat] || '');

    const buy = make('div', 'product-buy');
    const price = make('p', 'product-price');

    if (product.kind === 'quote') {
      price.append(make('strong', null, 'по запросу'));
      const actions = make('div', 'product-actions');
      const ask = make('a', 'btn btn-solid', 'Спросить в Telegram');
      ask.href = `https://t.me/mvn_ge?text=${encodeURIComponent(`Здравствуйте! Интересует «${product.title}». Подскажите цену и вес.`)}`;
      ask.target = '_blank';
      ask.rel = 'noopener';
      actions.append(ask);
      buy.append(price, actions);
    } else {
      if (isWeight(product)) {
        price.append(
          make('strong', null, perKgText(product.perKg)),
          make('span', null, `${product.label} · цена за кг`),
        );
      } else {
        price.append(
          make('strong', null, priceText(product.price)),
          make('span', null, product.label),
        );
      }

      const actions = make('div', 'product-actions');

      const qty = make('div', 'qty');
      const dec = make('button', null, '−');
      dec.type = 'button';
      dec.dataset.productDec = '';
      dec.setAttribute('aria-label', 'Уменьшить количество');
      const output = make('output', null, '1');
      output.dataset.productQty = '';
      output.setAttribute('aria-label', 'Количество: 1');
      const inc = make('button', null, '+');
      inc.type = 'button';
      inc.dataset.productInc = '';
      inc.setAttribute('aria-label', 'Увеличить количество');
      qty.append(dec, output, inc);

      const add = make('button', 'btn btn-solid product-add', productAddLabel(product, 1));
      add.type = 'button';
      add.dataset.productAdd = product.id;

      actions.append(qty, add);
      buy.append(price, actions);
      if (isWeight(product)) {
        buy.append(
          make(
            'p',
            'product-note',
            'Нарезаем по весу. Точную сумму подтвердим в Telegram после взвешивания.',
          ),
        );
      }
    }

    const facts = make('dl', 'product-facts');
    const fact = (label, value) => {
      const row = make('div');
      row.append(make('dt', null, label), make('dd', null, value));
      facts.append(row);
    };
    fact('Категория', categoryTitle.get(product.cat) ?? 'Лавка');
    if (product.aging) fact('Выдержка', `${product.aging} мес.`);
    if (isWeight(product)) {
      fact('Нарезка', 'от 50 г, по весу');
      fact('Цена за кг', priceText(product.perKg));
    } else {
      fact('Порция', product.label);
    }
    fact('Получение', 'Самовывоз или доставка');

    info.append(kicker, title);
    if (!isWeight(product)) info.append(meta);
    info.append(desc, buy, facts);
    layout.append(media, info);

    const kit = data.kits.find((item) => item.id === 'evening');
    const kitBanner = make('aside', 'product-kit');
    if (kit) {
      const copy = make('div');
      copy.append(
        make('p', 'kicker', 'Сценарий'),
        make('h2', null, 'Собрать к столу'),
        make('p', null, `${kit.blurb} Набор — ${priceText(kit.total)}.`),
      );
      const kitButton = make('button', 'btn btn-ghost', 'Собрать набор');
      kitButton.type = 'button';
      kitButton.dataset.openKit = kit.id;
      kitBanner.append(copy, kitButton);
    }

    const related = data.products
      .filter(
        (item) =>
          item.cat === product.cat &&
          item.id !== product.id &&
          item.image &&
          item.kind !== 'quote',
      )
      .slice(0, 4);

    el.product.append(crumbs, layout);

    if (kit) el.product.append(kitBanner);

    if (related.length) {
      const section = make('section', 'related');
      const head = make('header', 'section-head section-head--split');
      const copy = make('div');
      copy.append(make('p', 'kicker', 'Рядом'), make('h2', null, 'Из той же полки'));
      head.append(copy);
      const grid = make('div', 'grid grid--catalog');
      related.forEach((item) => grid.append(makeCard(item)));
      section.append(head, grid);
      el.product.append(section);
    }

    scanReveals(el.product);
    document.title = `${titleText} — Наш Хамон`;
  };

  /* ---------- Оформление ---------- */

  const setFieldError = (name, message) => {
    const field = el.orderForm.querySelector(`[data-error-for="${name}"]`);
    const input = el.orderForm.elements.namedItem(name);
    if (field) field.textContent = message;
    if (input && input instanceof HTMLElement) {
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  };

  const clearErrors = () => {
    ['name', 'phone', 'address', 'consent'].forEach((name) => setFieldError(name, ''));
  };

  const selectedMethod = () =>
    el.orderForm.querySelector('input[name="method"]:checked')?.value ?? 'pickup';

  const selectedPayment = () =>
    el.orderForm.elements[bankMode ? 'bankMethod' : 'payment'].value;

  const paymentText = (value) =>
    ({card: 'Т-Банк', sbp: 'СБП', pay_on_pickup: 'при самовывозе', 'by-agreement': 'по согласованию', 'on-delivery': 'при получении'})[value];

  const syncMethod = () => {
    const delivery = selectedMethod() === 'delivery';
    el.addressField.hidden = !delivery;
    if (bankMode) {
      el.orderForm.querySelector('[data-carrier-field]').hidden = !delivery;
      el.orderForm.querySelector('[data-pay-pickup]').hidden = delivery;
      if (delivery && selectedPayment() === 'pay_on_pickup') el.orderForm.elements.bankMethod.value = 'card';
      syncPayment();
    }
    if (!delivery) setFieldError('address', '');
    if (el.summaryMethod) el.summaryMethod.textContent = delivery ? 'Доставка' : 'Самовывоз';
  };

  const syncPayment = () => {
    if (el.summaryPayment) el.summaryPayment.textContent = paymentText(selectedPayment());
  };

  const clearCheckoutResult = () => {
    if (bankMode) bankCheckout.reset();
    el.checkoutStatus.textContent = '';
    el.checkoutStatus.classList.remove('is-error');
    el.tgFallback.hidden = true;
    el.tgFallback.removeAttribute('href');
  };

  const resetCheckoutFeedback = () => {
    clearErrors();
    clearCheckoutResult();
  };

  const collectOrder = () => {
    const form = el.orderForm;
    const nameInput = form.elements.namedItem('name');
    const phoneInput = form.elements.namedItem('phone');
    const addressInput = form.elements.namedItem('address');
    const commentInput = form.elements.namedItem('comment');
    const consentInput = form.elements.namedItem('consent');

    const values = {
      name: nameInput.value.trim(),
      phone: phoneInput.value.trim(),
      method: selectedMethod(),
      address: addressInput.value.trim(),
      comment: commentInput.value.trim(),
      payment: selectedPayment(),
      consent: Boolean(consentInput?.checked),
    };

    let invalid = null;
    if (values.name.length < 2) {
      setFieldError('name', 'Укажите имя');
      invalid = invalid ?? nameInput;
    }
    const phone = normalizeCheckoutPhone(values.phone);
    if (!phone) {
      setFieldError('phone', 'Введите номер +7 и 10 цифр');
      invalid = invalid ?? phoneInput;
    } else {
      values.phone = phone;
    }
    const invalidWeight = el.checkoutLines.querySelector('[data-line-weight][aria-invalid="true"]');
    if (invalidWeight) invalid = invalid ?? invalidWeight;
    if (values.method === 'delivery' && values.address.length < 5) {
      setFieldError('address', 'Укажите адрес доставки');
      invalid = invalid ?? addressInput;
    }
    if (!values.consent) {
      setFieldError('consent', 'Нужно согласие на обработку данных');
      invalid = invalid ?? consentInput;
    }

    return { values, invalid };
  };

  const buildOrderText = (values) => {
    const lines = cart.map(
      (line) => `• ${line.title} — ${lineQuantityText(line)} — ${lineSumText(line)}`,
    );
    const total = cartMessageTotal();
    const fulfillment =
      values.method === 'delivery'
        ? `Доставка: ${values.address}`
        : 'Самовывоз: Сытнинская пл., 4 лит. А (4П)';
    return [
      'Здравствуйте! Заказ с сайта:',
      ...lines,
      total,
      `Имя: ${values.name}`,
      `Телефон: ${values.phone}`,
      fulfillment,
      `Оплата: ${paymentText(values.payment)}`,
      values.comment ? `Комментарий: ${values.comment}` : '',
      'Номер заказа присвоим в лавке после подтверждения.',
    ]
      .filter(Boolean)
      .join('\n');
  };

  const focusField = (input) => {
    if (!input) return;
    input.focus({ preventScroll: true });
    input.scrollIntoView({
      block: 'center',
      behavior: reducedMotion() ? 'auto' : 'smooth',
    });
  };

  const setCheckoutStatus = (text, isError = false) => {
    el.checkoutStatus.textContent = text;
    el.checkoutStatus.classList.toggle('is-error', isError);
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!cart.length) return;

    clearErrors();
    if (!bankMode) clearCheckoutResult();
    const { values, invalid } = collectOrder();
    if (invalid) {
      setCheckoutStatus(invalid.hasAttribute('data-line-weight') ? 'Укажите целый вес порции от 50 до 2 000 г.' : 'Проверьте выделенные поля.', true);
      focusField(invalid);
      return;
    }

    if (bankMode) {
      bankCheckout.submit(values, cart);
      return;
    }
    if (event.submitter?.value === 'email') {
      location.href = `mailto:619896@mail.ru?subject=${encodeURIComponent('Заказ из лавки «Наш Хамон»')}&body=${encodeURIComponent(buildOrderText(values))}`;
      setCheckoutStatus('Отправьте письмо в почтовом приложении. Если оно не открылось, скопируйте заказ и напишите на 619896@mail.ru.');
      return;
    }
    const url = `https://t.me/mvn_ge?text=${encodeURIComponent(buildOrderText(values))}`;
    el.tgFallback.href = url;

    const win = window.open(url, '_blank');
    if (win) {
      win.opener = null;
      el.tgFallback.hidden = true;
      setCheckoutStatus(
        'Telegram открыт. Нажмите Send — заказ попадёт в лавку, после этого подтвердим состав и время.',
      );
    } else {
      el.tgFallback.hidden = false;
      setCheckoutStatus(
        'Telegram не открылся. Скопируйте заказ или позвоните — поможем оформить.',
        true,
      );
    }
  };

  const copyText = async (text) => {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        /* ниже — запасной способ */
      }
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  };

  const handleCopy = async () => {
    if (!cart.length) return;
    resetCheckoutFeedback();
    const { values, invalid } = collectOrder();
    if (invalid) {
      setCheckoutStatus(invalid.hasAttribute('data-line-weight') ? 'Укажите целый вес порции от 50 до 2 000 г.' : 'Проверьте выделенные поля.', true);
      focusField(invalid);
      return;
    }
    const text = buildOrderText(values);
    const ok = await copyText(text);
    if (ok) {
      setCheckoutStatus(
        'Заказ скопирован. Вставьте его в чат Telegram или отправьте нам вручную.',
      );
      showToast('Заказ скопирован');
    } else {
      setCheckoutStatus(
        'Не удалось скопировать автоматически. Выделите текст в Telegram или позвоните.',
        true,
      );
    }
  };

  /* ---------- Маршруты ---------- */

  const parseRoute = () => {
    const hash = location.hash.replace(/^#/, '');
    if (!hash || hash === '/' || hash === 'top') return { name: 'home' };
    if (hash.startsWith('/p/')) return { name: 'product', id: decodeURIComponent(hash.slice(3)) };
    if (hash === '/catalog' || hash === '/catalog/') return { name: 'catalog' };
    if (hash === '/checkout' || hash === '/checkout/') return { name: 'checkout' };
    if (hash === '/privacy' || hash === '/privacy/') return { name: 'privacy' };
    if (!hash.startsWith('/')) return { name: 'home', target: hash };
    return { name: 'home' };
  };

  const updateNav = () => {
    el.navCatalog.forEach((link) => {
      if (routeName === 'catalog') link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  };

  const setTitle = (route) => {
    if (route.name === 'catalog') document.title = 'Каталог — Наш Хамон';
    else if (route.name === 'checkout') document.title = 'Оформление заказа — Наш Хамон';
    else if (route.name === 'privacy') document.title = 'Конфиденциальность — Наш Хамон';
    else if (route.name === 'home') document.title = 'Наш Хамон — хамон и сыры с Сытного рынка';
  };

  const routeKeyOf = (parsed) =>
    `${parsed.name}${parsed.id ? `:${parsed.id}` : ''}${parsed.target ? `#${parsed.target}` : ''}`;

  const applyRoute = (parsed) => {
    routeName = parsed.name;
    setMenu(false);
    closeMini();
    views.forEach((view) => {
      view.hidden = view.dataset.view !== parsed.name;
    });
    document.body.dataset.route = parsed.name;
    updateNav();
    setTitle(parsed);

    if (parsed.name === 'product') renderProduct(parsed.id);
    if (parsed.name === 'checkout') {
      if (cart.length && checkoutHost && !bankMode) {
        const target = new URL('site-v2/index.html', checkoutHost);
        target.hash = '/checkout?' + new URLSearchParams({ items: JSON.stringify(cart.map(line => line.kind === 'weight' ? [line.id, line.qty, line.weightG] : [line.id, line.qty])) });
        location.assign(target);
        return;
      }
      resetCheckoutFeedback();
      renderCheckout();
    }

    const kitToApply = parsed.name === 'catalog' ? pendingKit : null;
    pendingKit = null;

    if (parsed.name === 'catalog') {
      if (kitToApply) applyKit(kitToApply);
      else {
        syncChips();
        renderCatalog();
      }
    }
    return Boolean(kitToApply);
  };

  const route = () => {
    const parsed = parseRoute();

    if (parsed.name === 'product' && !byId.has(parsed.id)) {
      showToast('Такой позиции не нашлось — открыли каталог');
      location.replace('#/catalog');
      return;
    }

    const nextKey = routeKeyOf(parsed);
    if (currentRouteKey) scrollMemory.set(currentRouteKey, window.scrollY);
    const restore = backNavigation && scrollMemory.has(nextKey) ? scrollMemory.get(nextKey) : null;
    backNavigation = false;

    closeCart();
    if (el.quickDialog?.open) closeQuick();

    const finalize = (kitScrolled) => {
      requestAnimationFrame(() => {
        if (kitScrolled) {
          currentRouteKey = nextKey;
          firstRoute = false;
          return;
        }
        const scrollTop = () => scrollInstant(restore != null ? restore : 0);
        if (restore != null) {
          scrollTop();
          requestAnimationFrame(scrollTop);
          window.setTimeout(scrollTop, 220);
        } else if (parsed.target) {
          document.getElementById(parsed.target)?.scrollIntoView({
            behavior: reducedMotion() ? 'auto' : 'smooth',
            block: 'start',
          });
        } else {
          scrollTop();
          requestAnimationFrame(scrollTop);
        }

        if (!firstRoute && !restore && parsed.name !== 'home' && !parsed.target) {
          const heading = document.querySelector(`[data-view="${parsed.name}"] h1`);
          if (heading) {
            heading.setAttribute('tabindex', '-1');
            heading.focus({ preventScroll: true });
          }
        }
        firstRoute = false;
        currentRouteKey = nextKey;
      });
    };

    const canTransition =
      typeof document.startViewTransition === 'function' &&
      !reducedMotion() &&
      !firstRoute &&
      restore == null &&
      !parsed.target &&
      !pendingKit;
    const initialLoad = firstRoute;

    if (canTransition) {
      try {
        const transition = document.startViewTransition(() => applyRoute(parsed));
        transition.updateCallbackDone.finally(() => finalize(false));
      } catch {
        finalize(applyRoute(parsed));
        animateRouteIn();
      }
    } else {
      const kitScrolled = applyRoute(parsed);
      if (!initialLoad) animateRouteIn();
      finalize(kitScrolled);
    }
  };

  /* ---------- Меню ---------- */

  const setMenu = (open) => {
    if (!el.menuBtn || !el.mobileNav) return;
    if (state.menuOpen === open) return;
    state.menuOpen = open;
    el.menuBtn.setAttribute('aria-expanded', String(open));
    el.menuBtn.setAttribute(
      'aria-label',
      open ? 'Закрыть меню' : 'Открыть меню',
    );
    el.mobileNav.hidden = !open;
    document.documentElement.classList.toggle('menu-open', open);
    if (open) {
      requestAnimationFrame(() => {
        el.mobileNav.querySelector('a, button')?.focus({ preventScroll: true });
      });
    }
  };

  /* ---------- Диалог ---------- */

  const lockScroll = (on) => {
    document.documentElement.style.overflow = on ? 'hidden' : '';
  };

  const openCart = () => {
    if (el.cart.open) return;
    const opener = document.activeElement;
    closeMini();
    closeQuick();
    setMenu(false);
    cartOpener = opener && opener !== document.body && !opener.closest('.mini')
      ? opener
      : el.cartButton;
    if (typeof el.cart.showModal !== 'function') {
      location.hash = '#/checkout';
      return;
    }
    renderCart();
    el.cart.showModal();
    updateBadge(false);
    lockScroll(true);
  };

  const closeCart = () => {
    if (el.cart.open) el.cart.close();
  };

  const closeMini = (restore = false) => {
    if (!el.mini || !state.miniOpen) return;
    state.miniOpen = false;
    el.mini.hidden = true;
    el.cartButton?.setAttribute('aria-expanded', 'false');
    if (restore) (miniOpener || el.cartButton)?.focus({ preventScroll: true });
    miniOpener = null;
  };

  const openMini = () => {
    if (!desktopQuery.matches || !cart.length || !el.mini) {
      openCart();
      return;
    }
    closeQuick();
    setMenu(false);
    closeMini();
    miniOpener = document.activeElement;
    renderMini();
    el.mini.hidden = false;
    state.miniOpen = true;
    el.cartButton?.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => el.miniCheckout?.focus({ preventScroll: true }));
  };

  const quickPriceText = (product) => {
    if (product.kind === 'quote') return 'по запросу';
    if (isWeight(product)) return perKgText(product.perKg);
    return priceText(product.price);
  };

  const quickAddLabel = (product) => {
    if (isWeight(product)) return 'В корзину';
    return `В корзину · ${priceText(product.price * quickQty)}`;
  };

  const renderQuick = () => {
    const product = byId.get(quickProductId);
    if (!product || !el.quickDialog) return;
    const titleText = displayTitleOf(product);
    el.quickKicker.textContent = categoryTitle.get(product.cat) ?? 'Лавка';
    el.quickTitle.textContent = titleText;
    el.quickBody.replaceChildren();

    const media = make('div', 'quick-media');
    if (product.image) {
      const img = make('img');
      img.src = product.image;
      img.alt = titleText;
      img.width = 480;
      img.height = 480;
      img.decoding = 'async';
      media.append(img);
    } else {
      media.classList.add('quick-media--noimg');
      media.append(monogram(product, true));
    }

    const info = make('div', 'quick-info');
    const meta = make('p', 'quick-meta', metaText(product));
    const desc = make('p', 'quick-desc', product.desc || categoryBlurbs[product.cat] || '');
    const price = make('p', 'quick-price', quickPriceText(product));
    if (isWeight(product)) price.append(make('span', null, `${product.label} · по весу`));

    const actions = make('div', 'quick-actions');
    if (product.kind === 'quote') {
      const ask = make('a', 'btn btn-solid', 'Спросить в Telegram');
      ask.href = `https://t.me/mvn_ge?text=${encodeURIComponent(`Здравствуйте! Интересует «${product.title}». Подскажите цену и вес.`)}`;
      ask.target = '_blank';
      ask.rel = 'noopener';
      actions.append(ask);
    } else {
      const qty = make('div', 'qty');
      const dec = make('button', null, '−');
      dec.type = 'button';
      dec.dataset.quickDec = '';
      dec.setAttribute('aria-label', 'Уменьшить количество');
      const output = make('output', null, String(quickQty));
      output.dataset.quickQty = '';
      output.setAttribute('aria-label', `Количество: ${quickQty}`);
      const inc = make('button', null, '+');
      inc.type = 'button';
      inc.dataset.quickInc = '';
      inc.setAttribute('aria-label', 'Увеличить количество');
      qty.append(dec, output, inc);
      const add = make('button', 'btn btn-solid quick-add', quickAddLabel(product));
      add.type = 'button';
      add.dataset.quickAdd = product.id;
      actions.append(qty, add);
    }

    const details = make('a', 'link-arrow quick-link', 'Открыть карточку');
    details.href = `#/p/${encodeURIComponent(product.id)}`;
    details.dataset.quickLink = '';

    info.append(meta, desc, price, actions, details);
    el.quickBody.append(media, info);
  };

  const openQuick = (id, opener = null) => {
    const product = byId.get(id);
    if (!product || !el.quickDialog) return;
    closeMini();
    if (el.cart.open) closeCart();
    setMenu(false);
    if (typeof el.quickDialog.showModal !== 'function') {
      location.hash = `#/p/${encodeURIComponent(id)}`;
      return;
    }
    quickProductId = id;
    quickQty = 1;
    quickOpener = opener || document.activeElement;
    renderQuick();
    el.quickDialog.showModal();
    lockScroll(true);
    requestAnimationFrame(() => el.quickTitle?.focus({ preventScroll: true }));
  };

  const closeQuick = () => {
    if (el.quickDialog?.open) el.quickDialog.close();
  };

  const syncQuickQty = () => {
    const product = byId.get(quickProductId);
    const output = el.quickBody.querySelector('[data-quick-qty]');
    if (output) {
      output.textContent = String(quickQty);
      output.setAttribute('aria-label', `Количество: ${quickQty}`);
    }
    const add = el.quickBody.querySelector('[data-quick-add]');
    if (add && product) add.textContent = quickAddLabel(product);
  };

  /* ---------- События ---------- */

  el.menuBtn?.addEventListener('click', () => {
    setMenu(!state.menuOpen);
  });

  el.mobileNav?.addEventListener('click', (event) => {
    if (event.target.closest('a, button')) setMenu(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.menuOpen) {
      setMenu(false);
      el.menuBtn?.focus({ preventScroll: true });
    }
    if (event.key === 'Escape' && state.miniOpen) {
      closeMini(true);
    }
  });

  document.addEventListener('click', (event) => {
    if (!state.menuOpen) return;
    if (event.target.closest('[data-mobile-nav], [data-menu-btn]')) return;
    setMenu(false);
  });

  desktopQuery.addListener(() => updateBadge(false));
  window.addEventListener('resize', () => {
    if (window.innerWidth >= 880 && state.menuOpen) setMenu(false);
    if (!desktopQuery.matches && state.miniOpen) closeMini();
  });

  el.chips.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-cat]');
    if (!chip) return;
    setCatalogCat(chip.dataset.cat);
  });

  let searchTimer = 0;
  const applySearch = () => {
    state.q = el.search.value;
    state.kit = null;
    el.kit.hidden = true;
    resetGroupLimits();
    syncChips();
    updateCatalogLede();
    renderCatalog();
  };

  el.search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(applySearch, 110);
  });

  el.search.addEventListener('search', applySearch);

  el.catalogEmpty?.addEventListener('click', (event) => {
    if (!event.target.closest('[data-reset-filters]')) return;
    resetFilters();
    updateCatalogLede();
    syncChips();
    renderCatalog();
    el.search.focus({ preventScroll: true });
  });

  el.groups.addEventListener('click', (event) => {
    const more = event.target.closest('[data-group-more]');
    if (!more) return;
    const cat = more.dataset.groupMore;
    groupLimits.set(cat, (groupLimits.get(cat) ?? GROUP_PAGE) + GROUP_STEP);
    const category = data.categories.find((item) => item.cat === cat);
    if (!category) return;
    const products = data.products.filter((product) => product.cat === cat);
    more.closest('.group')?.replaceWith(makeGroup(category, products));
  });

  el.scenarios.addEventListener('click', (event) => {
    const card = event.target.closest('[data-kit-id]');
    if (!card) return;
    event.preventDefault();
    goKit(card.dataset.kitId);
  });

  el.kitAdd.addEventListener('click', () => {
    const kit = data.kits.find((item) => item.id === state.kit);
    if (!kit) return;
    kit.items.forEach((item) => {
      addToCart(item.id, {
        label: item.label,
        price: item.price,
        title: item.displayTitle ?? item.title,
      });
    });
    openCart();
    showToast(`Набор «${kit.label}» в корзине`);
  });

  el.kitClear.addEventListener('click', () => {
    clearKit();
    el.chips.querySelector('[data-cat="all"]')?.focus({ preventScroll: true });
  });

  document.addEventListener('click', (event) => {
    const cartButton = event.target.closest('[data-open-cart]');
    if (cartButton) {
      if (state.miniOpen) closeMini(true);
      else openMini();
      return;
    }

    if (event.target.closest('[data-close-cart], [data-close]')) {
      closeCart();
      return;
    }

    if (event.target.closest('[data-mini-close]')) {
      closeMini(true);
      return;
    }

    if (event.target.closest('[data-mini-open]')) {
      closeMini();
      openCart();
      return;
    }

    if (event.target.closest('[data-mini-checkout]')) {
      closeMini();
    }

    const quick = event.target.closest('[data-quick]');
    if (quick) {
      openQuick(quick.dataset.quick, quick);
      return;
    }

    if (event.target.closest('[data-quick-close], [data-quick-link]')) {
      closeQuick();
      if (event.target.closest('[data-quick-link]')) return;
      return;
    }

    if (event.target.closest('[data-quick-inc], [data-quick-dec]')) {
      if (event.target.closest('[data-quick-inc]')) quickQty = Math.min(99, quickQty + 1);
      else quickQty = Math.max(1, quickQty - 1);
      syncQuickQty();
      return;
    }

    const quickAdd = event.target.closest('[data-quick-add]');
    if (quickAdd) {
      const product = byId.get(quickAdd.dataset.quickAdd);
      if (!product || !addToCart(product.id, { qty: quickQty })) return;
      flyToCart(quickAdd, `+${quickQty}`);
      showToast(`${displayTitleOf(product)} × ${quickQty} — в корзине`);
      quickQty = 1;
      syncQuickQty();
      return;
    }

    const add = event.target.closest('[data-add]');
    if (add) {
      const product = byId.get(add.dataset.add);
      if (!product) return;
      if (!addToCart(product.id)) return;
      flyToCart(add.closest('.card')?.querySelector('.card-media') || add, '+1');
      showToast(`${displayTitleOf(product)} — в корзине`);
      add.classList.add('is-added');
      add.textContent = '✓';
      window.setTimeout(() => {
        add.classList.remove('is-added');
        add.textContent = 'В корзину';
      }, 1100);
      return;
    }

    const productAdd = event.target.closest('[data-product-add]');
    if (productAdd) {
      const product = byId.get(productAdd.dataset.productAdd);
      if (!product) return;
      if (!addToCart(product.id, { qty: productQty })) return;
      flyToCart(productAdd, `+${productQty}`);
      showToast(`${displayTitleOf(product)} × ${productQty} — в корзине`);
      productAdd.classList.add('is-added');
      productAdd.textContent = 'Добавлено';
      productQty = 1;
      const qtyOutput = el.product.querySelector('[data-product-qty]');
      if (qtyOutput) qtyOutput.textContent = '1';
      window.setTimeout(() => {
        productAdd.classList.remove('is-added');
        syncProductQty();
      }, 1100);
      return;
    }

    const step = event.target.closest('[data-product-inc], [data-product-dec]');
    if (step) {
      if (step.hasAttribute('data-product-inc')) productQty = Math.min(99, productQty + 1);
      else productQty = Math.max(1, productQty - 1);
      syncProductQty();
      const output = el.product.querySelector('[data-product-qty]');
      if (output) output.setAttribute('aria-label', `Количество: ${productQty}`);
      return;
    }

    const openKit = event.target.closest('[data-open-kit]');
    if (openKit) {
      goKit(openKit.dataset.openKit);
      return;
    }

    const filterLink = event.target.closest('[data-filter-cat]');
    if (filterLink) {
      event.preventDefault();
      setCatalogCat(filterLink.dataset.filterCat);
      if (routeName !== 'catalog') location.hash = '#/catalog';
      return;
    }

    if (state.miniOpen && !event.target.closest('[data-mini], [data-open-cart]')) {
      closeMini();
      return;
    }

    if (!state.menuOpen) return;
    if (event.target.closest('[data-mobile-nav], [data-menu-btn]')) return;
    setMenu(false);
  });

  const handleLineClick = (event) => {
    const line = event.target.closest('.cart-line');
    if (!line) return;
    const key = line.dataset.key;
    if (event.target.closest('[data-inc]')) changeQty(key, 1);
    else if (event.target.closest('[data-dec]')) changeQty(key, -1);
    else if (event.target.closest('[data-remove]')) removeLine(key);
  };

  el.cart.addEventListener('click', (event) => {
    if (event.target === el.cart) {
      closeCart();
      return;
    }
    if (event.target.closest('[data-close-cart]')) {
      closeCart();
      return;
    }
    handleLineClick(event);
  });

  el.checkoutLines.addEventListener('click', handleLineClick);

  const updateLineWeight = (event) => {
    const input = event.target.closest('[data-line-weight]');
    if (!input) return;
    const key = input.closest('.cart-line').dataset.key;
    const line = cart.find(item => item.key === key);
    if (!line) return;
    line.weightG = validWeight(input.valueAsNumber) ? input.valueAsNumber : null;
    persist();
    for (const row of document.querySelectorAll('.cart-line--weight')) {
      if (row.dataset.key !== key) continue;
      const field = row.querySelector('[data-line-weight]');
      if (field !== input) field.value = input.value;
      if (line.weightG === null) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
      row.querySelector('[data-line-sum]').textContent = lineSumText(line);
      row.querySelector('[data-line-measurement]').textContent = lineQuantityText(line);
    }
    el.total.textContent = totalText();
    el.checkoutTg.href = checkoutHref();
    if (state.miniOpen) renderMini();
    if (routeName === 'checkout') {
      clearCheckoutResult();
      updateCheckoutTotals();
    }
  };
  el.cartBody.addEventListener('input', updateLineWeight);
  el.checkoutLines.addEventListener('input', updateLineWeight);

  el.cart.addEventListener('close', () => {
    lockScroll(false);
    document.body.append(el.toast);
    hideToast();
    if (cartOpener && document.contains(cartOpener) && cartOpener.getClientRects().length) {
      cartOpener.focus({ preventScroll: true });
    } else {
      el.cartButton?.focus({ preventScroll: true });
    }
    cartOpener = null;
    updateBadge(false);
  });

  el.quickDialog?.addEventListener('click', (event) => {
    if (event.target === el.quickDialog) closeQuick();
  });

  el.quickDialog?.addEventListener('close', () => {
    lockScroll(false);
    document.body.append(el.toast);
    if (quickOpener && document.contains(quickOpener)) {
      quickOpener.focus({ preventScroll: true });
    }
    quickOpener = null;
  });

  el.goCheckout.addEventListener('click', closeCart);

  el.orderForm.addEventListener('change', (event) => {
    if (event.target.name === 'method') syncMethod();
    if (event.target.name === 'payment' || event.target.name === 'bankMethod') syncPayment();
  });

  el.orderForm.addEventListener('input', (event) => {
    if (event.target.hasAttribute('data-line-weight')) return;
    if (event.target.name) {
      clearCheckoutResult();
      setFieldError(event.target.name, '');
    }
  });

  el.orderForm.addEventListener('submit', handleSubmit);
  el.copyOrder?.addEventListener('click', handleCopy);

  document.querySelector('.brand')?.addEventListener('click', () => {
    if (routeName === 'home') {
      window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
  });

  const updateScrollEffects = () => {
    scrollTicking = false;
    const y = window.scrollY;
    const overlayOpen = state.menuOpen || el.cart.open || Boolean(el.quickDialog?.open) || state.miniOpen;
    el.head.classList.toggle('is-stuck', y > 8);
    el.head.classList.toggle('is-compact', y > 140);

    const goingDown = y > lastScrollY + 6;
    const goingUp = y < lastScrollY - 6;
    if (y > 260 && goingDown && !overlayOpen) document.body.classList.add('header-hidden');
    else if (goingUp || y < 80 || overlayOpen) document.body.classList.remove('header-hidden');

    if (state.miniOpen && goingDown) closeMini();
    if (goingDown || goingUp || y < 80) lastScrollY = y;

    if (routeName === 'home' && !reducedMotion()) {
      const heroImg = document.querySelector('.hero-media img');
      if (heroImg && y < window.innerHeight * 1.1) {
        heroImg.style.setProperty('--hero-shift', `${Math.round(y * 0.16)}px`);
      }
    }
  };

  const onScroll = () => {
    if (scrollTicking) return;
    scrollTicking = true;
    requestAnimationFrame(updateScrollEffects);
  };

  el.head.addEventListener('focusin', () => document.body.classList.remove('header-hidden'));
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('popstate', () => {
    backNavigation = true;
  });

  /* ---------- Старт ---------- */

  const bankCheckout = bankMode && createBankCheckout(el.orderForm, setCheckoutStatus, ordered => {
    const quantities = new Map(ordered.map(line => [line.key, line.qty]));
    cart = cart.map(line => ({ ...line, qty: line.qty - (quantities.get(line.key) || 0) })).filter(line => line.qty > 0);
    persist();
  });

  window.addEventListener('hashchange', route);
  route();

  const afterFirstPaint = (task) => {
    const run = () => window.setTimeout(task, 0);
    requestAnimationFrame(() => requestAnimationFrame(run));
  };

  const deferredTasks = [
    () => {
      scanReveals(document);
      renderChips();
      renderHeroFacts();
      syncChips();
      syncMethod();
      syncPayment();
      updateBadge(false);
      renderCart();
      updateScrollEffects();
    },
    renderScenarios,
    renderFeatured,
    renderBento,
  ];

  const runDeferred = () => {
    const task = deferredTasks.shift();
    if (!task) return;
    task();
    requestAnimationFrame(() => window.setTimeout(runDeferred, 40));
  };

  afterFirstPaint(runDeferred);
})();
