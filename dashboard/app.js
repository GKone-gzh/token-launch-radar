// Token Radar dashboard: a dependency-free page over window.RADAR.
//
// main.ts writes data.js beside this folder; everything the page shows
// comes from that one object, so the page works offline from disk.
// Layout: header, a short lede with the board's headline counts, filter
// controls, the ranked table (or the live-token table), the model panel,
// and a detail dialog per protocol with its farm plan.
(() => {
  'use strict';

  const DATA = window.RADAR;
  if (!DATA) return;
  const mount = document.getElementById('board');

  const view = {
    query: '',
    category: 'all',
    chain: 'all',
    watchlistOnly: false,
    lane: 'all',
    tab: 'pre-token',
    sortKey: 'implied',
    sortDir: -1,
    openSlug: null,
  };

  // ---------- number formatting ----------
  const wholeUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const money = (n) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
    const abs = Math.abs(n);
    if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `$${Math.round(n / 1e3)}K`;
    return wholeUsd.format(n);
  };
  const percent = (n) => (n === null || n === undefined || !Number.isFinite(n) ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(2)}%`);
  const ageLabel = (days) => {
    if (days === null || days === undefined) return 'unknown';
    return days >= 365 ? `${(days / 365).toFixed(1)}y` : `${Math.max(0, Math.round(days))}d`;
  };

  // ---------- the radar-3 model, recomputed in the page ----------
  // Multiples are fitted at build time on the snapshot's priced peers and
  // carried per row; the detail dialog re-derives a row's implied value
  // from those fitted terms and compares it with board.json, so a stale
  // data.js would show itself instead of passing quietly.
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const impliedValue = (row, model) => {
    const growth = clamp(row.change_7d ?? 0, model.growth_floor, model.growth_cap);
    const growthFactor = 1 + (growth / 100) * model.growth_weight;
    const age = row.age_days ?? model.unknown_age_days;
    const maturityFactor = model.maturity_floor + (clamp(age, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;
    const chainFactor = 1 + clamp((row.chains ? row.chains.length : 0) - 1, 0, 5) * 0.02;
    const fitted = row.fitted_multiple ?? row.category_multiplier ?? 0.25;
    const oddsFactor = row.odds_multiplier ?? 1;
    return Math.max(1, Math.round(row.tvl_usd * fitted * growthFactor * maturityFactor * chainFactor * oddsFactor));
  };
  const verdictLabel = (v) => (v === 'farm-now' ? 'Farm now' : v === 'watch' ? 'Watch' : 'Skip');

  // ---------- tiny DOM builder ----------
  const h = (tag, props, ...children) => {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else if (value !== null && value !== undefined) node.setAttribute(key, value);
      }
    }
    for (const child of children.flat(9)) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  };

  // ---------- farm plan derivation (mirrors lib/model.ts) ----------
  const firstChain = (p) => (p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain');
  const stakeFor = (p) => (p.tvl_usd >= 5e9 ? 250 : p.tvl_usd >= 1e9 ? 150 : p.tvl_usd >= 1e8 ? 100 : 50);
  const holdFor = (age) => (age === null || age === undefined ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30);
  const categoryHas = (p, ...needles) => needles.some((n) => (p.category || '').toLowerCase().includes(n));

  const openingAction = (p, stake, chain) => {
    if (categoryHas(p, 'lend', 'cdp', 'collateral')) return `Supply $${stake} of USDC to ${p.name} on ${chain} and keep the position open.`;
    if (categoryHas(p, 'dex', 'yield', 'leveraged farm')) return `Provide $${stake} of liquidity to ${p.name}'s main pool on ${chain} and keep the position open.`;
    if (categoryHas(p, 'bridge')) return `Bridge $${stake} of USDC to ${chain} through ${p.name} and use the bridged funds in its app.`;
    if (categoryHas(p, 'staking', 'restak')) return `Stake $${stake} of the chain's staking asset through ${p.name} and keep the receipt.`;
    if (categoryHas(p, 'perpetual', 'derivative')) return `Deposit $${stake} of USDC as margin on ${p.name} and open one small hedge.`;
    if (categoryHas(p, 'prediction')) return `Fund $${stake} and place one market position on ${p.name}.`;
    if (categoryHas(p, 'curator', 'allocator')) return `Deposit $${stake} into a ${p.name} vault on ${chain} and keep the shares.`;
    if (categoryHas(p, 'stable')) return `Mint or deposit $${stake} of the stable asset through ${p.name} on ${chain}.`;
    if (categoryHas(p, 'rwa')) return `Mint $${stake} of the protocol's yield asset on ${chain} and hold it.`;
    if (categoryHas(p, 'insurance')) return `Buy $${stake} of cover from ${p.name} on ${chain} and keep the policy.`;
    return `Deposit $${stake} of USDC into ${p.name} on ${chain} and keep the position open.`;
  };
  const weeklyAction = (p) => {
    const chain = firstChain(p);
    if (categoryHas(p, 'lend', 'cdp')) return `Each week, borrow a small amount against your ${p.name} deposit on ${chain}, then repay it.`;
    if (categoryHas(p, 'dex', 'yield')) return `Each week, swap a small amount in ${p.name}'s main pool on ${chain} and re-add the liquidity.`;
    if (categoryHas(p, 'perpetual', 'derivative')) return `Each week, open and close one small hedged trade on ${p.name} on ${chain}.`;
    if (categoryHas(p, 'bridge')) return `Each week, bridge a small amount to ${chain} through ${p.name} and use it in its app.`;
    if (categoryHas(p, 'staking', 'restak')) return `Each week, check your ${p.name} staking receipt on ${chain} and restake any rewards.`;
    if (categoryHas(p, 'prediction')) return `Each week, place one small market position on ${p.name} on ${chain}.`;
    return `Make one qualifying action each week on ${p.name} on ${chain}, such as a deposit, a swap or a vote.`;
  };
  const planSteps = (p) => {
    const chain = firstChain(p);
    const stake = stakeFor(p);
    const hold = holdFor(p.age_days);
    const gasTotal = (stake >= 150 ? 8 : 4) + 2 * Math.ceil(hold / 7) + 3;
    const oddsPct = Math.round((p.token_odds ?? 0.5) * 100);
    const verdictText = p.verdict === 'farm-now'
      ? `Verdict: farm now. Token odds ${oddsPct}% from priced peers; budget $${stake} of capital plus about $${gasTotal} of gas in total.`
      : p.verdict === 'skip'
        ? `Verdict: skip for now. Token odds ${oddsPct}% from priced peers are too low for $${stake} of capital; revisit only if TVL or growth rises.`
        : `Verdict: watch. Token odds ${oddsPct}% from priced peers; start with $${stake} only if you already use ${chain}, else wait for a points program.`;
    const raw = [
      { text: verdictText, cost: `$${stake} of capital and about $${gasTotal} of gas over the whole plan`, time: '2 minutes to decide' },
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: openingAction(p, stake, chain), cost: `$${stake} of capital and about $${stake >= 150 ? 8 : 4} of gas`, time: '15 minutes to set up' },
      { text: weeklyAction(p), cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${stake} stays in the position`, time: `${hold} days` },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
      { text: `Exit rule: unwind after ${hold} days if no points or token news appears, and never add capital to chase a falling TVL.`, cost: 'about $2 of gas to exit', time: '10 minutes' },
    ];
    return raw.map(({ text, cost, time }) => {
      let line = `${text} Cost: ${cost}. Time: ${time}.`;
      if (line.length > 600) line = `${line.slice(0, 596)}...`;
      if (line.length < 20) line += " Hold the position and check the protocol's own page.";
      return line;
    });
  };

  // ---------- hash state (shareable filtered views) ----------
  const readHash = () => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (params.get('q')) view.query = params.get('q');
    if (params.get('p')) view.openSlug = params.get('p');
    if (params.get('category')) view.category = params.get('category');
  };
  const writeHash = () => {
    const params = new URLSearchParams();
    if (view.query) params.set('q', view.query);
    if (view.category !== 'all') params.set('category', view.category);
    if (view.openSlug) params.set('p', view.openSlug);
    const suffix = params.toString();
    window.history.replaceState(null, '', suffix ? `#${suffix}` : window.location.pathname + window.location.search);
  };

  // ---------- filtering and sorting ----------
  const visibleRows = () => {
    const needle = view.query.trim().toLowerCase();
    return DATA.rows.filter((r) => {
      if (view.category !== 'all' && r.category !== view.category) return false;
      if (view.chain !== 'all' && !(r.chains || []).includes(view.chain)) return false;
      if (view.watchlistOnly && !r.is_watchlist) return false;
      if (view.lane !== 'all' && r.verdict !== view.lane) return false;
      if (!needle) return true;
      return [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase().includes(needle);
    });
  };
  const sortValue = (row) => {
    switch (view.sortKey) {
      case 'name': return row.name.toLowerCase();
      case 'tvl': return row.tvl_usd;
      case 'growth': return row.change_7d === null ? -Infinity : row.change_7d;
      case 'age': return row.age_days === null ? Infinity : row.age_days;
      case 'odds': return row.token_odds ?? 0;
      default: return row.implied_value_usd;
    }
  };
  const orderedRows = (list) => list.slice().sort((a, b) => {
    const av = sortValue(a);
    const bv = sortValue(b);
    if (av < bv) return -view.sortDir;
    if (av > bv) return view.sortDir;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });

  // ---------- page sections ----------
  const chainSummary = (r) => (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain');

  const pageHeader = () => h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('span', { class: 'mark' }), h('span', { class: 'brand-name', text: 'Token Radar' })),
    h('div', { class: 'top-meta' },
      h('span', { text: `Snapshot ${DATA.as_of}` }),
      h('span', { text: 'DefiLlama protocol index' }),
      h('span', { text: `${DATA.model_version} model` }),
    ),
  );

  const factBox = (label, value) => h('div', { class: 'fact' }, h('span', { text: label }), h('b', { text: value }));
  const ledeSection = () => {
    const L = DATA.ledger || {};
    const top = DATA.rows && DATA.rows[0] ? DATA.rows[0] : null;
    return h('section', { class: 'lede' },
      h('div', null,
        h('h1', { text: `${DATA.watchlist_size} watchlist protocols, ranked by implied value` }),
        h('p', { text: `The watchlist is the floor: every protocol with at least $${Math.round(DATA.floor_usd / 1e6)}M of TVL and no token on record. This board ranks every rankable pre-token protocol in the snapshot (${DATA.board_size} rows), with multiples fitted on priced peers and tested held out. Implied value is a model, not a promise.` }),
      ),
      h('div', { class: 'facts' },
        factBox('Watchlist covered', `${DATA.watchlist_size} / ${DATA.watchlist_size}`),
        factBox('Pre-token rows scored', String(DATA.board_size)),
        factBox('Farm now / Watch / Skip', `${L.farm_now ?? '-'} / ${L.watch ?? '-'} / ${L.skip ?? '-'}`),
        factBox('Top implied value', top ? money(top.implied_value_usd) : '-'),
      ),
      h('div', { class: 'integrity', role: 'note' },
        h('span', { text: `Integrity: ${L.scanned ?? '-'} protocols scanned, ${L.ranked ?? '-'} ranked, ${L.priced_set_aside ?? '-'} priced set aside, ${L.excluded_pre_token ?? '-'} pre-token set aside as wrapped, staked, bridged or exchange products (listed in the Live token view). Watchlist ${DATA.watchlist_size}/${DATA.watchlist_size}. Snapshot ${DATA.as_of}, one function scores every row, no name is special-cased.` }),
      ),
    );
  };

  const optionList = (values, allLabel, current) => [
    h('option', { value: 'all', text: allLabel }),
    ...values.map((v) => h('option', { value: v, text: v, selected: v === current ? 'selected' : null })),
  ];
  const toggleButton = (label, pressed, onClick) => h('button', {
    type: 'button', 'aria-pressed': pressed ? 'true' : 'false', text: label, onclick: onClick,
  });

  const controlsBar = () => {
    const categories = [...new Set(DATA.rows.map((r) => r.category || 'Other'))].sort();
    const chains = [...new Set(DATA.rows.flatMap((r) => r.chains || []))].sort();

    const search = h('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: view.query, 'aria-label': 'Search the board' });
    search.addEventListener('input', () => { view.query = search.value; writeHash(); render(true); });

    const categorySelect = h('select', { id: 'category', 'aria-label': 'Filter by category' }, optionList(categories, 'All categories', view.category));
    categorySelect.addEventListener('change', () => { view.category = categorySelect.value; writeHash(); render(); });

    const chainSelect = h('select', { id: 'chain', 'aria-label': 'Filter by chain' }, optionList(chains, 'All chains', view.chain));
    chainSelect.addEventListener('change', () => { view.chain = chainSelect.value; render(); });

    const watchlistToggle = toggleButton(
      view.watchlistOnly ? 'Watchlist only: on' : 'Watchlist only: off',
      view.watchlistOnly,
      () => { view.watchlistOnly = !view.watchlistOnly; render(); },
    );
    const tabPre = toggleButton('Pre-token', view.tab === 'pre-token', () => { view.tab = 'pre-token'; render(); });
    const tabLive = toggleButton('Live token', view.tab === 'live', () => { view.tab = 'live'; render(); });
    const laneSelect = h('select', { id: 'lane', 'aria-label': 'Filter by farm verdict' },
      h('option', { value: 'all', text: 'All verdicts' }),
      h('option', { value: 'farm-now', text: 'Farm now', selected: view.lane === 'farm-now' ? 'selected' : null }),
      h('option', { value: 'watch', text: 'Watch', selected: view.lane === 'watch' ? 'selected' : null }),
      h('option', { value: 'skip', text: 'Skip', selected: view.lane === 'skip' ? 'selected' : null }),
    );
    laneSelect.addEventListener('change', () => { view.lane = laneSelect.value; render(); });

    return h('div', { class: 'controls' },
      h('div', { class: 'field' }, h('label', { for: 'q', text: 'Search' }), search),
      h('div', { class: 'field' }, h('label', { for: 'category', text: 'Category' }), categorySelect),
      h('div', { class: 'field' }, h('label', { for: 'chain', text: 'Chain' }), chainSelect),
      h('div', { class: 'field' }, h('label', { for: 'lane', text: 'Verdict' }), laneSelect),
      h('div', { class: 'field' }, h('span', { class: 'sub', text: 'Watchlist' }), watchlistToggle),
      h('div', { class: 'field' }, h('span', { class: 'sub', text: 'Token status' }), h('div', { class: 'tabs' }, tabPre, tabLive)),
      h('span', { class: 'count', text: view.tab === 'pre-token' ? `${visibleRows().length} rows shown` : `${DATA.live.length} live-token protocols` }),
    );
  };

  const sortableHead = (key, label) => h('th', { scope: 'col' },
    h('button', {
      type: 'button',
      onclick: () => {
        if (view.sortKey === key) view.sortDir = -view.sortDir;
        else { view.sortKey = key; view.sortDir = -1; }
        render();
      },
    }, label, view.sortKey === key ? h('span', { 'aria-hidden': 'true', text: view.sortDir < 0 ? ' v' : ' ^' }) : null),
  );

  const boardTable = () => {
    const list = orderedRows(visibleRows());
    if (list.length === 0) {
      return h('div', { class: 'panel' }, h('div', { class: 'empty' },
        h('h2', { text: 'No protocol matches that filter' }),
        h('p', { text: 'Clear the search or pick another category to see the board again.' }),
        h('button', {
          class: 'button primary', type: 'button', text: 'Clear filters',
          onclick: () => { view.query = ''; view.category = 'all'; writeHash(); render(); },
        }),
      ));
    }
    const peak = list[0].implied_value_usd || 1;
    const body = h('tbody');
    for (const r of list) {
      const tone = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      body.appendChild(h('tr', {
        'data-selected': view.openSlug === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: () => openDetail(r.slug),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } },
      },
        h('td', { class: 'num', text: String(r.rank) }),
        h('td', null, h('div', { class: 'name' },
          h('b', { text: r.name }),
          h('span', { class: 'sub', text: `${r.category || 'Other'} on ${chainSummary(r)}` }),
        )),
        h('td', { class: 'num', text: money(r.tvl_usd) }),
        h('td', { class: `num ${tone}`, text: percent(r.change_7d) }),
        h('td', { class: 'num', text: ageLabel(r.age_days) }),
        h('td', null, h('div', { class: 'implied' },
          h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(3, Math.round((r.implied_value_usd / peak) * 100))}%` })),
          h('span', { class: 'num', text: money(r.implied_value_usd) }),
        )),
        h('td', { class: 'num', text: r.token_odds === undefined ? '-' : `${Math.round(r.token_odds * 100)}%` }),
        h('td', null, h('span', { class: `status verdict-${r.verdict || 'watch'}`, text: verdictLabel(r.verdict) })),
      ));
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          h('thead', null, h('tr', null,
            sortableHead('implied', 'Rank'),
            sortableHead('name', 'Protocol'),
            sortableHead('tvl', 'TVL'),
            sortableHead('growth', '7d'),
            sortableHead('age', 'Age'),
            sortableHead('implied', 'Implied value'),
            sortableHead('odds', 'Token odds'),
            h('th', { scope: 'col', text: 'Verdict' }),
          )),
          body,
        ),
      ),
    );
  };

  const liveTable = () => {
    const body = h('tbody');
    for (const r of DATA.live) {
      body.appendChild(h('tr', null,
        h('td', { class: 'num', text: 'live' }),
        h('td', null, h('div', { class: 'name' },
          h('b', { text: r.name }),
          h('span', { class: 'sub', text: `${r.category || 'Other'} on ${chainSummary(r)}` }),
        )),
        h('td', { class: 'num', text: money(r.tvl_usd) }),
        h('td', { class: `num ${r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'}`, text: percent(r.change_7d) }),
        h('td', { class: 'num', text: money(r.mcap_usd) }),
        h('td', null, h('span', { class: 'status', text: 'already trades' })),
      ));
    }
    const asideBody = h('tbody');
    for (const r of (DATA.set_aside || []).slice(0, 40)) {
      asideBody.appendChild(h('tr', null,
        h('td', { class: 'num', text: 'set aside' }),
        h('td', null, h('div', { class: 'name' },
          h('b', { text: r.name }),
          h('span', { class: 'sub', text: r.reason }),
        )),
        h('td', { class: 'num', text: money(r.tvl_usd) }),
        h('td', { class: 'num', text: '-' }),
        h('td', { class: 'num', text: '-' }),
        h('td', null, h('span', { class: 'status', text: 'not ranked' })),
      ));
    }
    return h('div', null,
      h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          h('thead', null, h('tr', null,
            h('th', { scope: 'col', text: 'Status' }),
            h('th', { scope: 'col', text: 'Protocol' }),
            h('th', { scope: 'col', text: 'TVL' }),
            h('th', { scope: 'col', text: '7d' }),
            h('th', { scope: 'col', text: 'Market cap' }),
            h('th', { scope: 'col', text: 'Token' }),
          )),
          body,
        ),
      ),
      ),
      h('div', { class: 'panel' },
        h('div', { class: 'table-wrap' },
          h('table', null,
            h('caption', { class: 'sub', text: `Set aside, not ranked: pre-token records that are wrapped, staked, bridged or exchange products of tokens that already trade (${(DATA.set_aside || []).length} in all, largest 40 shown). Every scanned protocol is accounted for: ranked, priced, or set aside here.` }),
            h('thead', null, h('tr', null,
              h('th', { scope: 'col', text: 'Status' }),
              h('th', { scope: 'col', text: 'Protocol' }),
              h('th', { scope: 'col', text: 'TVL' }),
              h('th', { scope: 'col', text: '7d' }),
              h('th', { scope: 'col', text: 'Market cap' }),
              h('th', { scope: 'col', text: 'Token' }),
            )),
            asideBody,
          ),
        ),
      ),
    );
  };

  const modelPanel = () => {
    const m = DATA.model;
    const f = DATA.fit || {};
    const multLine = (f.multiples || []).slice(0, 8).map((x) => `${x.category} ${x.multiple} (${x.peers} peers)`).join(', ');
    return h('section', { class: 'panel model' },
      h('h2', { text: 'How implied value is computed' }),
      h('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      h('div', {
        class: 'formula',
        text: `implied = round( tvl_usd x fitted_multiple x (1 + clamp(change_7d, ${m.growth_floor}, ${m.growth_cap}) / 100 x ${m.growth_weight}) x (${m.maturity_floor} + min(age_days, ${m.maturity_days}) / ${m.maturity_days} x ${m.maturity_range}) x (1 + 0.02 x min(chains - 1, 5)) x (0.75 + 0.5 x token_odds) )`,
      }),
      h('p', { class: 'sub', text: `Fitted on ${f.priced_peers ?? '-'} priced peers (protocols whose token already trades): per-category mcap/TVL medians shrunk to the global ${f.global_multiple ?? '-'}x. Held out twice, the fitted model errs ${f.holdout_fitted_err ?? '-'} in log terms against ${f.holdout_global_err ?? '-'} for the global median alone. Terms kept: ${(f.terms_kept || []).join('; ')}. ${(f.terms_dropped || []).length ? `Dropped: ${f.terms_dropped.join('; ')}.` : 'No term failed its held-out test.'}` }),
      h('p', { class: 'sub', text: `Top fitted multiples: ${multLine}. Token odds blend the category's priced share with its age bucket's, from the same snapshot. Age is the time since first listing, the best record of how long a protocol has run with no token; an unlisted age uses ${m.unknown_age_days} days. Chain bonus: +2% per extra chain, up to +10%. Verdicts weigh odds-adjusted value against farm capital: Farm now, Watch, or Skip. Priced protocols are set aside in the Live token view, never ranked.` }),
    );
  };

  // ---------- detail dialog ----------
  const dialog = h('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', () => { view.openSlug = null; writeHash(); });

  const figureRow = (label, value) => h('div', null, h('span', { text: label }), h('b', { class: 'num', text: value }));

  function openDetail(slug) {
    const row = DATA.rows.find((r) => r.slug === slug);
    if (!row) return;
    view.openSlug = slug;
    writeHash();
    dialog.textContent = '';

    dialog.appendChild(h('div', { class: 'detail-head' },
      h('div', null,
        h('span', { class: 'brand-name', text: `Rank ${row.rank} of ${DATA.board_size}` }),
        h('h2', { id: 'detail-title', text: row.name }),
        h('p', { class: 'sub', text: `${row.category || 'Other'} on ${row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain'}` }),
      ),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => dialog.close() }),
    ));

    const recomputed = impliedValue(row, DATA.model);
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Implied value' }),
      h('div', { class: 'equation' },
        figureRow('TVL', money(row.tvl_usd)),
        figureRow('Seven-day growth', percent(row.change_7d)),
        figureRow('Age with no token', ageLabel(row.age_days)),
        figureRow('Fitted multiple', `${row.fitted_multiple === undefined ? '-' : Number(row.fitted_multiple).toFixed(4)}x`),
        figureRow('Token odds', row.token_odds === undefined ? '-' : `${Math.round(row.token_odds * 100)}%`),
        figureRow('Verdict', verdictLabel(row.verdict)),
        figureRow('Growth multiplier', String(row.growth_multiplier)),
        figureRow('Maturity multiplier', String(row.maturity_multiplier)),
        figureRow('Implied value', money(row.implied_value_usd)),
      ),
      h('p', { class: 'sub', text: `Model ${DATA.model_version}: the same function scores every protocol. The page recomputes this row as ${money(recomputed)}${Math.abs(recomputed - row.implied_value_usd) <= 5 ? ', matching board.json.' : ', which differs from the board: the data would be stale.'} This is an estimate, not a price.` }),
    ));

    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Nearest priced peers' }),
      h('p', { class: 'sub', text: 'Protocols in this category whose token already trades, nearest in TVL. Their market-cap-to-TVL multiples are the evidence behind this row\'s fitted multiple.' }),
      h('div', { class: 'equation' }, (row.peers || []).flatMap((peer) => [
        figureRow(peer.name, `${peer.multiple}x`),
        figureRow('  TVL / market cap', `${money(peer.tvl_usd)} / ${money(peer.mcap_usd)}`),
      ])),
    ));

    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Farm plan' }),
      h('ol', { class: 'steps' }, planSteps(row).map((line) => {
        const at = line.indexOf(' Cost: ');
        return h('li', null,
          h('b', { text: at >= 0 ? line.slice(0, at) : line }),
          h('span', { class: 'cost', text: at >= 0 ? line.slice(at + 1) : '' }),
        );
      })),
    ));

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // ---------- render ----------
  function render(keepSearchFocus = false) {
    mount.textContent = '';
    const shell = h('div', { class: 'shell' });
    shell.append(pageHeader(), ledeSection(), controlsBar());
    shell.appendChild(view.tab === 'pre-token' ? boardTable() : liveTable());
    if (view.tab === 'pre-token') shell.appendChild(modelPanel());
    mount.appendChild(shell);
    mount.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) mount.appendChild(dialog);
    if (keepSearchFocus) {
      const search = document.getElementById('q');
      if (search) {
        search.focus();
        search.setSelectionRange(search.value.length, search.value.length);
      }
    }
    if (view.openSlug) openDetail(view.openSlug);
  }

  readHash();
  render();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
