#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { initialPortfolioState, upsertSnapshot } = require('../logic');

const NAV_URL = 'https://dautu.dragoncapital.com.vn/bang-gia-chung-chi-quy';
const FUND_CODES = ['DCDS', 'DCBF'];
const NAV_SOURCE = 'NAV/CCQ do Dragon Capital công bố';

function readFundQuotes(html, today) {
  const script = html.match(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/);
  const graph = script && JSON.parse(script[1])['@graph'];
  if (!Array.isArray(graph)) throw new Error('Dragon Capital did not publish a NAV data table');

  return FUND_CODES.map((code) => {
    const funds = graph.filter((entry) =>
      entry['@type'] === 'InvestmentFund' && entry.tickerSymbol === code);
    const [fund] = funds;
    if (funds.length !== 1 || fund.priceCurrency !== 'VND' ||
        !Number.isFinite(fund.price) || fund.price <= 0 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(fund.dateModified) ||
        fund.dateModified > today ||
        new Date(fund.dateModified).toJSON()?.slice(0, 10) !== fund.dateModified) {
      throw new Error('Invalid Dragon Capital NAV for ' + code);
    }
    return { code, price: fund.price, priceAsOf: fund.dateModified };
  });
}

function replaceRequired(text, pattern, replacement) {
  if (!pattern.test(text)) throw new Error('Expected field missing: ' + pattern.source);
  return text.replace(pattern, replacement);
}

async function main() {
  const now = new Date();
  const today = new Date(now.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const response = await fetch(NAV_URL, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Dragon Capital returned HTTP ' + response.status);
  const quotes = readFundQuotes(await response.text(), today);
  const state = initialPortfolioState();
  const logicPath = path.join(__dirname, '../logic.js');
  const swPath = path.join(__dirname, '../sw.js');
  let logic = fs.readFileSync(logicPath, 'utf8');
  const originalLogic = logic;

  for (const quote of quotes) {
    const asset = state.assets.find((entry) => entry.code === quote.code);
    if (quote.priceAsOf < asset.priceAsOf ||
        (quote.priceAsOf === asset.priceAsOf && quote.price === asset.price)) continue;

    const block = new RegExp(
      "(code: '" + quote.code + "'[^}]+}\\), \\{\\s*)price: [\\d.]+,\\s*" +
      "priceAsOf: '[^']*',\\s*priceSource: '[^']*',"
    );
    logic = replaceRequired(logic, block, (_, prefix) =>
      prefix + 'price: ' + quote.price + ',\n' +
      "        priceAsOf: '" + quote.priceAsOf + "',\n" +
      "        priceSource: '" + NAV_SOURCE + "',");
    Object.assign(asset, quote, { priceSource: NAV_SOURCE });
  }

  if (logic === originalLogic) {
    console.log('No new Dragon Capital NAVs.');
    return;
  }

  upsertSnapshot(state, today);
  const snapshotRows = state.snapshots.map(({ d, v, c }) => "      { d: '" + d + "', v: " + v + ', c: ' + c + ' }');
  logic = replaceRequired(logic, /s\.snapshots = \[[\s\S]*?\n    \];/,
    's.snapshots = [\n' + snapshotRows.join(',\n') + '\n    ];');
  logic = replaceRequired(logic, /s\.lastSync = '[^']*';/, "s.lastSync = '" + now.toISOString() + "';");

  const sw = replaceRequired(fs.readFileSync(swPath, 'utf8'), /my-hub-retire-v(\d+)/,
    (_, n) => 'my-hub-retire-v' + (Number(n) + 1));
  fs.writeFileSync(logicPath, logic);
  fs.writeFileSync(swPath, sw);
  console.log('Updated verified Dragon Capital NAVs for ' + today + '.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
