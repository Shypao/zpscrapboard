import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('dashboard remaining quantity uses the same pc/kg totals as inventory', async () => {
  const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8'))
    .replace(/initializeAuth\(\);\s*$/, '');
  const context = vm.createContext({ console, Intl, Date });
  vm.runInContext(`${source}\n;globalThis.quantityTestApi = { breakdown: inventoryQuantityBreakdown, format: inventoryQuantityTotalsText };`, context);

  const rows = [
    { metal: 'Gold', karat: '18K', itemType: 'Jewelry', currentWeight: 2, cost: 200 },
    { metal: 'Gold', karat: '18K', itemType: 'Jewelry', currentWeight: 3, cost: 300 },
    { metal: 'Scrapboard', karat: 'A3(64)', itemType: 'Scrap', currentWeight: 1500, cost: 600 }
  ];
  const api = context.quantityTestApi;
  const breakdown = api.breakdown(rows);

  assert.equal(api.format(breakdown), '5 pc · 1.5 kg');
});

test('inventory breakdown sorts classifications alphabetically within each material', async () => {
  const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8'))
    .replace(/initializeAuth\(\);\s*$/, '');
  const context = vm.createContext({ console, Intl, Date });
  vm.runInContext(`${source}\n;globalThis.quantityTestApi = { sort: sortInventoryBreakdown };`, context);

  const rows = [
    { metal: 'Scrapboard', karat: '9863A / 9832A', itemType: 'Scrap', currentWeight: 1, cost: 100 },
    { metal: 'Scrapboard', karat: '27AD', itemType: 'Scrap', currentWeight: 1, cost: 100 },
    { metal: 'Scrapboard', karat: 'Camera A', itemType: 'Scrap', currentWeight: 1, cost: 100 },
    { metal: 'Gold', karat: '18K', itemType: 'Jewelry', currentWeight: 1, cost: 100 },
    { metal: 'Gold', karat: '10K', itemType: 'Jewelry', currentWeight: 1, cost: 100 }
  ];

  const sorted = context.quantityTestApi.sort(rows.map(row => ({ ...row, count: 1, weight: row.currentWeight, unit: 'pc' })));
  assert.deepEqual(sorted.map(row => `${row.metal}:${row.karat}`), [
    'Gold:10K', 'Gold:18K', 'Scrapboard:27AD', 'Scrapboard:9863A / 9832A', 'Scrapboard:Camera A'
  ]);
});

test('inventory breakdown puts IC classifications before non-IC classifications', async () => {
  const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8'))
    .replace(/initializeAuth\(\);\s*$/, '');
  const context = vm.createContext({ console, Intl, Date });
  vm.runInContext(`${source}\n;globalThis.quantityTestApi = { sort: sortInventoryBreakdown };`, context);

  const rows = [
    { metal: 'Scrapboard', karat: '27 board', scrapboardCategoryKey: 'Whole boards', count: 1, weight: 1, unit: 'pc', cost: 100 },
    { metal: 'Scrapboard', karat: 'A1(16)', scrapboardCategoryKey: 'IC Chips · Coded', count: 1, weight: 1, unit: 'pc', cost: 100 }
  ];

  const sorted = context.quantityTestApi.sort(rows);
  assert.deepEqual(sorted.map(row => row.karat), ['A1(16)', '27 board']);
});
