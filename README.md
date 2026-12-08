# Our Jamon

> **Languages:** [English](README.md) · [Русский](README.ru.md)

Two storefront surfaces for Nash Hamon with one catalog and one design contract:
a static demo for review and a Next.js application for a live store. The full
Russian documentation is in [README.ru.md](README.ru.md).

**Site:** https://ssrjkk.github.io/our-jamon/site-v2/

**Source:** https://github.com/ssrjkk/our-jamon

## Screenshots

| | Desktop · 1440 × 1000 | iPhone · 390 × 844 |
| --- | --- | --- |
| Home | ![Home, Desktop](docs/screenshots/site-v2-home-1440.png) | <img src="docs/screenshots/site-v2-home-390.png" width="195" alt="Home, iPhone"> |
| Catalog | ![Catalog, Desktop](docs/screenshots/site-v2-catalog-1440.png) | <img src="docs/screenshots/site-v2-catalog-390.png" width="195" alt="Catalog, iPhone"> |

The root page is a demo: ordering is simulated and email, payment and 1C are not
connected to live credentials. On Pages, v2 can prepare an order for email or Telegram.
The server edition of v2 uses the order database, T-Bank and the 1C integration.
See [the release guide](RELEASE.md) for the production connection.

## Surfaces

- Root `index.html` — autonomous GitHub Pages demo with local fonts and GSAP.
- `shop/` — Next.js 16 storefront with server-side cart calculations, SQLite orders,
  operator-confirmed weight, T-Bank payment contract and 1C export code.

`shop/lib/catalog.json` is the commercial source of truth. `npm run sync:static`
updates the demo, and the `catalog-parity` gate fails if composition, order, prices
or artwork diverge.

## Checks

```bash
cd shop
npm run typecheck
npm test
SHOP_URL=http://127.0.0.1:3000 npm run build:standalone
npx playwright test
```

CI runs gates, standalone build, Playwright and Docker health checks. The `main`
branch is protected by a ruleset and requires all four checks.

## Published Pages artifact

`pages.yml` publishes only the storefront files produced by
`build-pages-artifact.mjs`: the original demo at the site root and the new static
storefront next to it at `/site-v2/` (`index.html`, `styles.css`, `app.js`,
`data.js`, `assets/`). The `pages-surface` gate rejects source files, build
scripts, archives and SQLite databases on the public address and verifies that
every referenced asset exists.

The demo remains `noindex` until prices are confirmed. Opening it to search engines
requires an explicit gate change in the same commit.

## Live-launch status

- Demo storefront: working release candidate.
- Store engine: code and gates are ready; hosting and live keys are missing.
- Retail prices, payment credentials, 1C credentials and admin hosting are still
  owner-supplied inputs.

See [RELEASE.md](RELEASE.md) for the exact blockers and launch order.

## Documentation

- [Russian README](README.ru.md)
- [Release status](RELEASE.md)
- [Shop guide](shop/README.md)
- [Security policy](SECURITY.md)

## License

The repository license is not declared.
