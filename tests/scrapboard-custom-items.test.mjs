import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function loadCustomItemApi() {
  const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).replace(/initializeAuth\(\);\s*$/, '');
  const context = vm.createContext({ console, Intl, Date, Math, document: { getElementById: () => null } });
  vm.runInContext(`${source}
    seedEmptyLedger(); ensureShape();
    let customSaveResult = true;
    let customSaveCalls = 0;
    const customSaveQueue = [];
    savePricingDB = async () => { customSaveCalls += 1; return customSaveQueue.length ? customSaveQueue.shift().promise : customSaveResult; };
    globalThis.customItemApi = {
      available: () => ({
        catalog: typeof scrapboardItems === 'function',
        addCategory: typeof addScrapboardCategory === 'function',
        addItem: typeof addScrapboardItem === 'function',
        editCategory: typeof editScrapboardCategory === 'function',
        editItem: typeof editScrapboardItem === 'function',
        deleteCategory: typeof deleteScrapboardCategory === 'function',
        deleteItem: typeof deleteScrapboardItem === 'function'
      }),
      setAdmin: () => { currentUser = { id: 'admin', role: 'admin', displayName: 'Administrator' }; },
      setStaff: () => { currentUser = { id: 'staff', role: 'staff', displayName: 'Staff' }; },
      setSaveResult: value => { customSaveResult = value; },
      queueSave: () => { let resolve; const promise = new Promise(done => { resolve = done; }); customSaveQueue.push({ promise }); return resolve; },
      saveCalls: () => customSaveCalls,
      categories: () => Array.from(db.pricing.customScrapboardCategories || []),
      customItems: () => Array.from(db.pricing.customScrapboardItems || [], item => ({ ...item })),
      catalog: (includeInactive = false) => Array.from(scrapboardItems(includeInactive), item => ({ ...item })),
      categoryEntries: (includeInactive = false) => Array.from(scrapboardCategoryEntries(includeInactive), category => ({ ...category })),
      actionToken: value => catalogActionToken(value),
      renderRates: () => renderRates(),
      renderBuying: () => renderBuying(),
      renderInventory: () => renderInventory(),
      renderReports: () => renderReports(),
      categoryEditor: key => scrapboardCategoryEditorMarkup(key),
      itemEditor: key => scrapboardItemEditorMarkup(key),
      setCatalogExpanded: value => rememberScrapboardCatalogExpanded(value),
      reorderCatalog: (type, source, target, group = '') => reorderScrapboardCatalog(type, source, target, group),
      categoryKeys: () => scrapboardCategoryEntries(true).map(category => category.key),
      itemKeys: group => scrapboardCategoryItems(group).map(item => item.key),
      setRateSort: value => { scrapboardRateSort = value; },
      setRateSheet: value => { scrapboardRateSheet = normalizedScrapboardRateSheet(value); },
      setBuyingRateSheet: value => { buyingDraftForm.b_rate_sheet = normalizedScrapboardRateSheet(value); },
      setNormalRate: (key, value) => { db.pricing.scrapboardRates[key] = value; },
      setBulkRate: (key, value) => { db.pricing.scrapboardBulkRates[key] = value; },
      selectBuyingItemWithDom: (key, current = 'NC512') => {
        const elements = {
          b_karat: { value: current, type: 'hidden' },
          b_rate: { value: '1370', type: 'number' },
          b_gross: { value: '32', type: 'number' },
          scrap_unit: { textContent: '' }
        };
        document.getElementById = id => elements[id] || null;
        scheduleBuyingDraftSave = () => captureBuyingDraftForm();
        render = () => {};
        handleScrapboardItemChange(key);
        return { selected: elements.b_karat.value, draft: buyingDraftForm.b_karat, rate: elements.b_rate.value, unit: elements.scrap_unit.textContent };
      },
      lookup: key => ({ ...scrapboardItem(key) }),
      label: key => gradeLabel('Scrapboard', key),
      activeRate: (key, sheet = 'normal') => ({ ...activeRate('Scrapboard', key, sheet) }),
      exportRowsAvailable: () => typeof scrapboardRateExportRows === 'function',
      exportRows: () => Array.from(scrapboardRateExportRows(), row => ({ ...row })),
      addCategory: value => addScrapboardCategory(value),
      addItem: (category, name, unit, rate) => addScrapboardItem(category, name, unit, rate),
      quickAddItem: async (category, subcategory, name, unit = 'pc', rate = 25) => {
        const elements = {
          quick_add_item_category: { value: category }, quick_add_item_subcategory: { value: subcategory },
          quick_add_item_name: { value: name }, quick_add_item_unit: { value: unit }, quick_add_item_rate: { value: String(rate) }
        };
        document.getElementById = id => elements[id] || null;
        render = () => {};
        toast = () => {};
        await submitScrapboardItem();
        return db.pricing.customScrapboardItems.find(item => item.label === name) || null;
      },
      editCategory: (key, changes) => editScrapboardCategory(key, changes),
      editItem: (key, changes) => editScrapboardItem(key, changes),
      deleteCategory: key => deleteScrapboardCategory(key),
      deleteItem: key => deleteScrapboardItem(key),
      loadLegacyIcSettings: () => {
        db.pricing.scrapboardCategorySettings = { 'IC Chips · EMCP': { label: 'EMCP', active: true } };
        db.pricing.scrapboardItemSettings = { A5: { label: 'A5', group: 'IC Chips · EMCP', unit: 'kg', active: true } };
        ensureShape();
        return JSON.parse(JSON.stringify({ categories: db.pricing.scrapboardCategorySettings, items: db.pricing.scrapboardItemSettings }));
      },
      referenceItem: key => { db.stock.push({ id: 'stock-reference', date: todayStr(), customerName: 'Walk-in', metal: 'Scrapboard', karat: key, itemType: 'Scrapboard', netWeight: 1, currentWeight: 1, cost: 35, payout: 35, status: 'Available', remarks: '' }); }
    };`, context);
  return context.customItemApi;
}

test('custom scrapboard catalog and management interfaces are available', async () => {
  const api = await loadCustomItemApi();
  assert.deepEqual({ ...api.available() }, {
    catalog: true, addCategory: true, addItem: true,
    editCategory: true, editItem: true, deleteCategory: true, deleteItem: true
  });
});

test('scrapboard display labels hide the internal CUSTOM prefix', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  assert.equal(await api.addCategory('Display test'), true);
  assert.equal(await api.addItem('Display test', 'CUSTOM_A3_64_WE6EZU', 'pc', 35), true);
  const item = api.customItems()[0];
  assert.equal(api.label(item.key), 'A3_64_WE6EZU');
});

test('inventory display hides the internal CUSTOM prefix for custom items', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  assert.equal(await api.addCategory('Display test'), true);
  assert.equal(await api.addItem('Display test', 'CUSTOM_A3_64_WE6EZU', 'pc', 35), true);
  const item = api.customItems()[0];
  api.referenceItem(item.key);
  const html = api.renderInventory();
  assert.match(html, /A3_64_WE6EZU/);
  assert.doesNotMatch(html, /CUSTOM_A3_64_WE6EZU/);
});

test('legacy EMCP settings migrate before saving a kg item as pc', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  const migrated = api.loadLegacyIcSettings();
  assert.equal(migrated.categories['IC Chips · EMCP'], undefined);
  assert.equal(migrated.items.A5.group, 'IC Chips · Coded');
  assert.equal(await api.editItem('A5', { label: 'A5', group: 'IC Chips · Coded', unit: 'pc', active: true }), true);
  assert.equal(api.catalog(true).find(item => item.key === 'A5').unit, 'pc');
});

test('admin can rename and deactivate a built-in category without losing historical item labels', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  assert.equal(await api.editCategory('IC Chips · Coded', { label: 'Coded IC', active: true }), true);
  assert.equal(api.catalog().find(item => item.key === 'A6').group, 'Coded IC');
  assert.equal(await api.editCategory('IC Chips · Coded', { label: 'Coded IC', active: false }), true);
  assert.equal(api.catalog().some(item => item.key === 'A6'), false);
  assert.equal(api.catalog(true).find(item => item.key === 'A6').label, 'A6');
  assert.equal(api.label('A6'), 'A6');
});

test('admin can override a built-in item label category unit and active state', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  assert.equal(await api.editItem('A6', { label: 'Premium A6', group: 'Whole boards', unit: 'pc', active: false }), true);
  const item = api.catalog(true).find(entry => entry.key === 'A6');
  assert.deepEqual(
    { label: item.label, group: item.group, unit: item.unit, active: item.active },
    { label: 'Premium A6', group: 'Whole boards', unit: 'pc', active: false }
  );
  assert.equal(api.catalog().some(entry => entry.key === 'A6'), false);
  assert.equal(api.label('A6'), 'Premium A6');
});

test('catalog management rejects duplicate category labels but allows duplicate item names', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  assert.equal(await api.editCategory('Whole boards', { label: ' IC Chips · Coded ', active: true }), false);
  assert.equal(await api.editItem('A6', { label: ' A5 ', group: 'IC Chips · Coded', unit: 'kg', active: true }), true);
  assert.equal(api.catalog(true).find(item => item.key === 'A6').label, 'A5');
});

test('only unused custom entries can be permanently deleted', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Temporary Parts');
  await api.addItem('Temporary Parts', 'Temporary Chip', 'pc', 20);
  const key = api.customItems()[0].key;

  assert.equal(await api.deleteCategory('Temporary Parts'), false);
  api.referenceItem(key);
  assert.equal(await api.deleteItem(key), false);
  assert.equal(await api.editItem(key, { label: 'Temporary Chip', group: 'Temporary Parts', unit: 'pc', active: false }), true);
  assert.equal(api.catalog().some(item => item.key === key), false);
});

test('catalog supports grams as a buying unit', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Measured Parts');
  assert.equal(await api.addItem('Measured Parts', 'Gram Part', 'g', 2), true);
  const item = api.customItems()[0];
  assert.equal(api.catalog(true).find(entry => entry.key === item.key).unit, 'g');
  assert.match(api.itemEditor(item.key), /<option value="g" selected>g<\/option>/);
});

test('unused custom item and then its empty category can be permanently deleted', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Disposable Parts');
  await api.addItem('Disposable Parts', 'Disposable Chip', 'pc', 20);
  const key = api.customItems()[0].key;

  assert.equal(await api.deleteItem(key), true);
  assert.equal(await api.deleteCategory('Disposable Parts'), true);
  assert.equal(api.catalog(true).some(item => item.key === key), false);
  assert.equal(api.categoryEntries(true).some(category => category.key === 'Disposable Parts'), false);
});

test('an empty built-in category can be permanently deleted after all items move out', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  assert.equal(await api.deleteCategory('IC Chips · Coded'), false);

  const codedItems = api.catalog(true).filter(item => item.group === 'IC Chips · Coded');
  for (const item of codedItems) {
    assert.equal(await api.editItem(item.key, { label: item.label, group: 'Whole boards', unit: item.unit, active: item.ownActive }), true);
  }
  assert.match(api.categoryEditor('IC Chips · Coded'), /Delete permanently/);
  assert.equal(await api.deleteCategory('IC Chips · Coded'), true);
  assert.equal(api.categoryEntries(true).some(category => category.key === 'IC Chips · Coded'), false);
  assert.equal(api.catalog(true).filter(item => codedItems.some(coded => coded.key === item.key)).every(item => item.group === 'Whole boards'), true);
});

test('staff cannot edit deactivate or delete catalog definitions', async () => {
  const api = await loadCustomItemApi();
  api.setStaff();

  assert.equal(await api.editCategory('Whole boards', { label: 'Changed', active: false }), false);
  assert.equal(await api.editItem('A6', { label: 'Changed', group: 'Whole boards', unit: 'kg', active: false }), false);
  assert.equal(await api.deleteCategory('Whole boards'), false);
  assert.equal(await api.deleteItem('A6'), false);
  assert.equal(api.saveCalls(), 0);
});

test('failed catalog-management save rolls back a built-in item edit', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  api.setSaveResult(false);

  assert.equal(await api.editItem('A6', { label: 'Unsaved A6', group: 'Whole boards', unit: 'pc', active: false }), false);
  const item = api.catalog(true).find(entry => entry.key === 'A6');
  assert.deepEqual({ label: item.label, group: item.group, unit: item.unit, active: item.active }, { label: 'A6', group: 'IC Chips · Coded', unit: 'kg', active: true });
});

test('admin can add a persistent category and item to the combined catalog', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  assert.equal(await api.addCategory('  Charger Boards  '), true);
  assert.equal(await api.addItem('Charger Boards', 'USB-C Board', 'pc', 35), true);

  assert.deepEqual([...api.categories()], ['Charger Boards']);
  const custom = api.customItems()[0];
  assert.equal(custom.label, 'USB-C Board');
  assert.equal(custom.group, 'Charger Boards');
  assert.equal(custom.unit, 'pc');
  assert.equal(custom.rate, 35);
  assert.match(custom.key, /^CUSTOM_[A-Z0-9_]+_[A-Z0-9]+$/);
  assert.equal(api.catalog().some(item => item.key === custom.key), true);
  assert.equal(api.saveCalls(), 2);
});

test('quick add allows duplicate item names but rejects blank and invalid values', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  assert.equal(await api.addCategory('IC Extras'), true);
  assert.equal(await api.addCategory(' ic extras '), false);
  assert.equal(await api.addCategory('   '), false);
  assert.equal(await api.addItem('IC Extras', 'New Chip', 'pc', 10), true);
  assert.equal(await api.addItem('ic extras', ' new chip ', 'pc', 20), true);
  assert.equal(await api.addItem('Missing Category', 'Chip', 'pc', 10), false);
  assert.equal(await api.addItem('IC Extras', '', 'pc', 10), false);
  assert.equal(await api.addItem('IC Extras', 'Bad Unit', 'box', 10), false);
  assert.equal(await api.addItem('IC Extras', 'Bad Rate', 'kg', 0), false);
  assert.equal(api.customItems().length, 2);
});

test('staff cannot create custom categories or items', async () => {
  const api = await loadCustomItemApi();
  api.setStaff();

  assert.equal(await api.addCategory('Staff Category'), false);
  assert.equal(await api.addItem('Whole boards', 'Staff Item', 'pc', 10), false);
  assert.equal(api.saveCalls(), 0);
});

test('failed shared-state save rolls back a category or item', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  api.setSaveResult(false);

  assert.equal(await api.addCategory('Unsaved Category'), false);
  assert.deepEqual([...api.categories()], []);
  assert.equal(api.customItems().length, 0);
});

test('Daily Rates shows Quick Add only to administrators', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  const adminHtml = api.renderRates();
  assert.match(adminHtml, /Quick add/);
  assert.match(adminHtml, />Add category</);
  assert.match(adminHtml, />Add item</);

  api.setStaff();
  const staffHtml = api.renderRates();
  assert.doesNotMatch(staffHtml, /Quick add|Add category|Add item/);
});

test('Daily Rates renders compact category and item management only for administrators', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  const adminHtml = api.renderRates();
  assert.match(adminHtml, /Catalog management/);
  assert.match(adminHtml, /Manage category/);
  assert.match(adminHtml, /Edit item/);
  assert.match(adminHtml, /openScrapboardCategoryEditor/);
  assert.match(adminHtml, /openScrapboardItemEditor/);

  api.setStaff();
  const staffHtml = api.renderRates();
  assert.doesNotMatch(staffHtml, /Catalog management|Manage category|Edit item/);
});

test('Catalog management hides custom internal keys below item names', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Visible Names');
  await api.addItem('Visible Names', 'Repeated Name', 'pc', 25);
  const customKey = api.customItems()[0].key;

  const html = api.renderRates();
  assert.match(html, /<strong>Repeated Name<\/strong>[^]*<small>pc<\/small>/);
  assert.doesNotMatch(html, new RegExp(`<small>pc · ${customKey}<\\/small>`));
  assert.match(html, new RegExp(`openScrapboardItemEditor\\('${customKey}'\\)`));
});

test('Catalog management is expandable and stays minimized until the administrator opens it', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const collapsed = api.renderRates();
  assert.match(collapsed, /<details class="scrap-catalog-details"[^>]*>/);
  assert.doesNotMatch(collapsed, /<details class="scrap-catalog-details" open/);
  assert.match(collapsed, /Expand catalog/);
  assert.match(collapsed, /Minimize catalog/);

  api.setCatalogExpanded(true);
  assert.match(api.renderRates(), /<details class="scrap-catalog-details" open/);
  api.setCatalogExpanded(false);
  assert.doesNotMatch(api.renderRates(), /<details class="scrap-catalog-details" open/);
});

test('Catalog management drag handles persist category and item arrangement', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const markup = api.renderRates();
  assert.match(markup, /draggable="true"[^>]*Drag to rearrange category/);
  assert.match(markup, /draggable="true"[^>]*Drag to rearrange item/);
  assert.match(markup, /onpointerdown="startScrapboardCatalogPointer\(event,'category'/);
  assert.match(markup, /onpointermove="moveScrapboardCatalogPointer\(event\)"/);
  assert.match(markup, /onpointerup="endScrapboardCatalogPointer\(event\)"/);
  assert.equal(await api.reorderCatalog('category', 'Whole units', 'IC Chips · Coded'), true);
  assert.equal(api.categoryKeys()[0], 'Whole units');
  assert.equal(await api.reorderCatalog('item', 'A1', 'A6', 'IC Chips · Coded'), true);
  assert.equal(api.itemKeys('IC Chips · Coded')[0], 'A1');
});

test('Daily Rates offers PNG and JPG downloads for the scrapboard overview', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const html = api.renderRates();
  assert.match(html, /downloadScrapboardRateSheetImage\('png'\)/);
  assert.match(html, /Download PNG/);
  assert.match(html, /downloadScrapboardRateSheetImage\('jpg'\)/);
  assert.match(html, /Download JPG/);
});

test('Daily Rates groups IC chips under one category with subcategories', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const html = api.renderRates();
  assert.match(html, /<h3>IC Chips<\/h3>/);
  assert.match(html, /<h4>Coded<\/h4>/);
  assert.match(html, /<h4>Non-Coded<\/h4>/);
  assert.match(html, /<h4>Other<\/h4>/);
  assert.ok(html.indexOf('<h4>Coded</h4>') < html.indexOf('<h4>Non-Coded</h4>'));
  assert.doesNotMatch(html, /<h3>IC chips ·/i);
  assert.match(html, /<h3>Whole boards<\/h3>/);
});

test('custom EMCP and EMMC categories combine under the IC CHIP parent', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('IC CHIP • EMMC');
  await api.addCategory('IC CHIP • EMCP');
  await api.addItem('IC CHIP • EMMC', 'EMMC sample', 'kg', 400);
  await api.addItem('IC CHIP • EMCP', 'EMCP sample', 'kg', 500);

  const html = api.renderRates();
  assert.match(html, /<h3>IC Chips<\/h3>/);
  assert.match(html, /<h4>EMCP<\/h4>/);
  assert.match(html, /<h4>EMMC<\/h4>/);
  assert.ok(html.indexOf('<h4>EMCP</h4>') < html.indexOf('<h4>EMMC</h4>'));
  assert.match(html, /<option value="__IC_CHIPS__">IC Chips<\/option>/);
  assert.match(html, /<option value="IC Chips · Coded">Coded<\/option>/);
  assert.match(html, /<option value="IC Chips · Non-Coded">Non-Coded<\/option>/);
  assert.match(html, /<option value="IC Chips · Other">Other<\/option>/);
});

test('downloadable scrapboard overview uses the active catalog groups and rates', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const generator = source.match(/async function downloadScrapboardRateSheetImage\([\s\S]*?\n\}/)?.[0] || '';

  assert.match(generator, /scrapboardRateGroups\(\)/);
  assert.match(generator, /scrapboardRateMap\(scrapboardRateSheet\)/);
  assert.match(generator, /scrapboardRateSections\(groups\)/);
  assert.match(generator, /SCRAPBOARD TRADING/);
  assert.doesNotMatch(generator, /GOLD_GRADES|SILVER_GRADES|PLATINUM_GRADES/);
});

test('Daily Rates and Buying expose separate normal and bulk buyer sheets', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  api.setNormalRate('A6', 1500);
  api.setBulkRate('A6', 1800);

  const normalRates = api.renderRates();
  assert.match(normalRates, /Normal Buying Rate/);
  assert.match(normalRates, /Bulk Buyer Rate/);
  assert.match(normalRates, /value="1500"/);

  api.setRateSheet('bulk');
  const bulkRates = api.renderRates();
  assert.match(bulkRates, /Editing Bulk Buyer Rate/);
  assert.match(bulkRates, /value="1800"/);

  api.setBuyingRateSheet('bulk');
  const buying = api.renderBuying();
  assert.match(buying, /Bulk Buyer Rate will be used for this item/);
  assert.match(buying, /id="b_rate_sheet"[^>]*value="bulk"/);
  assert.equal(api.activeRate('A6', 'bulk').rate, 1800);
});

test('downloadable scrapboard overview uses an HD canvas and larger five-column cards', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const generator = source.match(/async function downloadScrapboardRateSheetImage\([\s\S]*?\n\}/)?.[0] || '';

  assert.match(generator, /const width = 2400/);
  assert.match(generator, /columns = 5/);
  assert.match(generator, /cardHeight = 128/);
});

test('category editor exposes rename remove restore and conditional permanent delete actions', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Empty Custom');

  const builtIn = api.categoryEditor('Whole boards');
  assert.match(builtIn, /Edit category/);
  assert.match(builtIn, /value="Whole boards"/);
  assert.match(builtIn, />Remove category</);
  assert.match(builtIn, /confirmRemoveScrapboardCategory/);
  assert.doesNotMatch(builtIn, /Delete permanently/);

  const custom = api.categoryEditor('Empty Custom');
  assert.match(custom, /Delete permanently/);
  await api.editCategory('Empty Custom', { label: 'Empty Custom', active: false });
  assert.match(api.categoryEditor('Empty Custom'), />Restore category</);
});

test('Daily Rates can arrange items from highest or lowest price', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const defaultHtml = api.renderRates();
  assert.match(defaultHtml, /Arrange by price/);
  assert.match(defaultHtml, /Highest to lowest/);
  assert.match(defaultHtml, /Lowest to highest/);

  api.setRateSort('high');
  const highHtml = api.renderRates();
  assert.ok(highHtml.indexOf('id="scrap_rate_IPHONE_XR_UP"') < highHtml.indexOf('id="scrap_rate_AMINUS8G"'));

  api.setRateSort('low');
  const lowHtml = api.renderRates();
  assert.ok(lowHtml.indexOf('id="scrap_rate_AMINUS8G"') < lowHtml.indexOf('id="scrap_rate_IPHONE_XR_UP"'));
});

test('item editor exposes label category unit active state and safe delete rules', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Editable Parts');
  await api.addItem('Editable Parts', 'Editable Chip', 'pc', 40);
  const key = api.customItems()[0].key;

  const builtIn = api.itemEditor('A6');
  assert.match(builtIn, /Edit item/);
  assert.match(builtIn, /value="A6"/);
  assert.match(builtIn, /value="kg" selected/);
  assert.match(builtIn, />Deactivate</);
  assert.match(builtIn, /Delete permanently/);

  assert.match(api.itemEditor(key), /Delete permanently/);
  api.referenceItem(key);
  assert.match(api.itemEditor(key), /Delete permanently/);
  assert.match(api.itemEditor(key), /disabled/);
  await api.editItem(key, { label: 'Editable Chip', group: 'Editable Parts', unit: 'pc', active: false });
  assert.match(api.itemEditor(key), />Activate</);
});

test('catalog cards expose direct delete for built-ins while blocking referenced custom items', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Empty Direct Delete');

  let html = api.renderRates();
  assert.match(html, /confirmDeleteScrapboardCategory\('Empty%20Direct%20Delete'\)[^>]*>Delete<\/button>/);
  assert.match(html, /confirmDeleteScrapboardItem\('A6'\)[^>]*>Delete<\/button>/);

  api.referenceItem('A6');
  html = api.renderRates();
  assert.match(html, /confirmDeleteScrapboardItem\('A6'\)[^>]*>Delete<\/button>/);
});

test('built-in items can be removed from the catalog while keeping their archived label', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  api.referenceItem('A6');
  assert.equal(await api.deleteItem('A6'), true);
  assert.equal(api.catalog(true).some(item => item.key === 'A6'), false);
  assert.equal(api.label('A6'), 'A6');
});

test('inactive definitions remain visible in management while disappearing from rates buying and export', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.editItem('A6', { label: 'A6', group: 'IC Chips · Coded', unit: 'kg', active: false });

  const rates = api.renderRates();
  assert.match(rates, /Catalog management/);
  assert.match(rates, /A6[^]*Inactive/);
  assert.doesNotMatch(rates, /id="scrap_rate_A6"/);
  assert.doesNotMatch(api.renderBuying(), /selectScrapboardBuyingItem\('A6'\)/);
  assert.equal(api.exportRows().some(row => row.classification === 'A6'), false);
});

test('category action tokens safely encode apostrophes used inside inline handlers', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory("O'Reilly boards");

  assert.equal(api.actionToken("O'Reilly boards").includes("'"), false);
  assert.match(api.renderRates(), /openScrapboardCategoryEditor\('O%27Reilly%20boards'\)/);
});

test('stable category keys win over renamed labels when resolving item groups', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.editCategory('Whole boards', { label: 'Main boards', active: true });
  await api.editCategory('IC Chips · Coded', { label: 'Whole boards', active: true });

  assert.equal(api.catalog(true).find(item => item.key === 'TABLET').group, 'Main boards');
  assert.equal(api.catalog(true).find(item => item.key === 'A6').group, 'Whole boards');
});

test('Quick Add submits stable category keys when display labels overlap old keys', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.editCategory('Whole boards', { label: 'Main boards', active: true });
  await api.editCategory('IC Chips · Coded', { label: 'Whole boards', active: true });

  const html = api.renderRates();
  assert.match(html, /<option value="__IC_CHIPS__">IC Chips<\/option>/);
  assert.match(html, /<option value="IC Chips · Coded">Coded<\/option>/);
  assert.match(html, /<option value="Whole boards">Main boards<\/option>/);
  assert.equal(await api.addItem('IC Chips · Coded', 'Stable Key Chip', 'pc', 25), true);
  assert.equal(api.catalog(true).find(item => item.label === 'Stable Key Chip').group, 'Whole boards');
});

test('Quick Add places IC chip items into the selected classification line', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const item = await api.quickAddItem('__IC_CHIPS__', 'IC Chips · Non-Coded', 'Quick NC item');
  assert.equal(item.group, 'IC Chips · Non-Coded');
  assert.equal(api.catalog(true).find(entry => entry.label === 'Quick NC item').group, 'IC Chips · Non-Coded');
});

test('Quick Add rejects duplicates of inactive category keys and labels', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.editCategory('Whole boards', { label: 'Retired boards', active: false });

  assert.equal(await api.addCategory(' whole   boards '), false);
  assert.equal(await api.addCategory(' retired boards '), false);
});

test('item editor preserves the item enabled state while its category is inactive', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.editCategory('IC Chips · Coded', { label: 'IC Chips · Coded', active: false });
  const hidden = api.catalog(true).find(item => item.key === 'A6');
  assert.equal(hidden.active, false);
  assert.equal(hidden.ownActive, true);

  await api.editItem('A6', { label: 'Renamed A6', group: 'IC Chips · Coded', unit: 'kg', active: hidden.ownActive });
  await api.editCategory('IC Chips · Coded', { label: 'IC Chips · Coded', active: true });
  const restored = api.catalog(true).find(item => item.key === 'A6');
  assert.equal(restored.active, true);
  assert.equal(restored.label, 'Renamed A6');
});

test('failed overlapping catalog save cannot roll back a later successful edit', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  const resolveFirst = api.queueSave();
  const resolveSecond = api.queueSave();
  const first = api.editItem('A6', { label: 'First edit', group: 'IC Chips · Coded', unit: 'kg', active: true });
  const second = api.editItem('A5', { label: 'Second edit', group: 'IC Chips · Coded', unit: 'kg', active: true });

  resolveSecond(true);
  resolveFirst(false);
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.equal(api.catalog(true).find(item => item.key === 'A5').label, 'Second edit');
  assert.equal(api.catalog(true).find(item => item.key === 'A6').label, 'A6');
});

test('Buying falls back to the first active item when the saved selection is inactive', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.editCategory('IC Chips · Coded', { label: 'IC Chips · Coded', active: false });

  const html = api.renderBuying();
  assert.match(html, /id="b_karat" type="hidden" value="NC512"/);
  assert.match(html, /data-selected-label="NC 512"/);
  assert.doesNotMatch(html, /data-selected-label="Non-Coded · NC 512"/);
  assert.match(html, /id="b_rate"[^>]*value="1370"/);
});

test('search selection updates the hidden classification before draft capture and rerender', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  const selected = api.selectBuyingItemWithDom('A6', 'NC512');
  assert.deepEqual({ ...selected }, { selected: 'A6', draft: 'A6', rate: '1500', unit: 'g' });
});

test('new custom item renders as a Daily Rates card in its category', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Charging Parts');
  await api.addItem('Charging Parts', 'Type-C Port', 'pc', 12);

  const html = api.renderRates();
  assert.match(html, /<h3>Charging Parts<\/h3>/);
  assert.match(html, />Type-C Port</);
  assert.match(html, /peso \/ pc/);
  assert.match(html, /value="12"/);
});

test('site palette matches the original cream charcoal and brass software style', async () => {
  const source = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const finalRoot = [...source.matchAll(/:root\{([^}]*)\}/g)].at(-1)?.[1] || '';
  assert.match(finalRoot, /--paper:#F6F1E4/);
  assert.match(finalRoot, /--paper-2:#EEE6D2/);
  assert.match(finalRoot, /--brass:#A9791E/);
  assert.match(finalRoot, /--brass-bright:#C9911F/);
  assert.match(finalRoot, /--ink:#1C1B19/);
});

test('number inputs hide browser increment and decrement spinners', async () => {
  const source = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

  assert.match(source, /input\[type="number"\]::-webkit-inner-spin-button/);
  assert.match(source, /input\[type="number"\]::-webkit-outer-spin-button/);
  assert.match(source, /-webkit-appearance:none/);
  assert.match(source, /input\[type="number"\]\{[^}]*-moz-appearance:textfield/);
});

test('scrapboard buying inventory and reports do not expose refining controls', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();

  const visibleUi = `${api.renderBuying()} ${api.renderInventory()} ${api.renderReports()}`;
  assert.doesNotMatch(visibleUi, /For Refining|For Processing|Send to processing/i);
  assert.doesNotMatch(visibleUi, /Processing history|exportRefining/i);
  assert.doesNotMatch(visibleUi, /prepareInventoryForRefining/i);
});

test('Buying hides the cashflow card for both Admin and Staff', async () => {
  const api = await loadCustomItemApi();

  api.setAdmin();
  assert.doesNotMatch(api.renderBuying(), /buying_cashflow_card|cashflow-card/);

  api.setStaff();
  assert.doesNotMatch(api.renderBuying(), /buying_cashflow_card|cashflow-card/);
});

test('Buying uses category buttons and searchable classifications instead of a dropdown', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Laptop IC');
  await api.addItem('Laptop IC', 'EC Controller', 'pc', 75);

  const custom = api.customItems()[0];
  const html = api.renderBuying();
  assert.match(html, /Scrapboard category/);
  assert.match(html, /class="scrap-category-choice/);
  assert.match(html, /Search classification/);
  assert.match(html, /id="b_item_search"/);
  assert.match(html, /role="combobox"/);
  assert.doesNotMatch(html, /<select id="b_karat"/);
  assert.match(html, /onclick="setScrapboardBuyingCategory\('Laptop%20IC'\)"/);
  assert.deepEqual(api.lookup(custom.key), custom);
  assert.equal(api.label(custom.key), 'EC Controller');
  assert.deepEqual(JSON.parse(JSON.stringify(api.activeRate(custom.key))), { rate: 75, effectiveDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), unit: 'pc' });
});

test('Buying combines every IC chip subcategory under one searchable IC Chips category', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('IC CHIP • EMCP');
  await api.addItem('IC CHIP • EMCP', 'A6 (512)', 'pc', 1500);

  const html = api.renderBuying();
  assert.equal((html.match(/>IC Chips<\/span>/g) || []).length, 1);
  assert.match(html, /Coded/);
  assert.match(html, /Non-Coded/);
  assert.match(html, /EMCP/);
  assert.match(html, /filterScrapboardBuyingItems/);
});

test('daily-rate export rows include custom items', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Special Boards');
  await api.addItem('Special Boards', 'Router Board', 'kg', 240);

  assert.equal(api.exportRowsAvailable(), true);
  assert.equal(api.exportRows().some(row => row.category === 'Special Boards' && row.classification === 'Router Board' && row.unit === 'kg' && row.rate === 240), true);
});

test('reserved object-property category names render safely', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('constructor');
  await api.addItem('constructor', 'Safe Chip', 'pc', 25);
  assert.doesNotThrow(() => api.renderRates());
  assert.doesNotThrow(() => api.renderBuying());
  assert.match(api.renderRates(), /<h3>constructor<\/h3>/);
});

test('empty custom category appears in Daily Rates before it has items', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Future Items');
  assert.match(api.renderRates(), /<h3>Future Items<\/h3>/);
});

test('whole-peso catalog rejects fractional starting rates', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  await api.addCategory('Fraction Check');
  assert.equal(await api.addItem('Fraction Check', 'Fractional Chip', 'pc', 0.1), false);
  assert.equal(api.customItems().length, 0);
});

test('serialized category saves keep a later successful addition after an earlier failure', async () => {
  const api = await loadCustomItemApi();
  api.setAdmin();
  const resolveFirst = api.queueSave();
  const resolveSecond = api.queueSave();
  const first = api.addCategory('First Pending');
  const second = api.addCategory('Second Saved');
  resolveSecond(true);
  resolveFirst(false);
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.deepEqual([...api.categories()], ['Second Saved']);
});

test('Scrapboard visual layer is scoped and supports reduced motion', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /class="app is-hidden scrapboard-app" id="appShell"/);
  assert.match(html, /\.scrapboard-app \.scrap-rate-card/);
  assert.match(html, /--scrapboard-accent:\s*#71806D/);
  assert.match(html, /linear-gradient\(180deg,#F3F5F0 0%,var\(--paper\) 58%,#E9EEE8 100%\)/);
  assert.match(html, /\.login-screen\{[^}]*background:\s*radial-gradient\(circle at 72% 18%,rgba\(113,128,109,\.12\)/);
  assert.match(html, /\.login-card\.unified\{[^}]*border-top:3px solid var\(--scrapboard-accent\)/);
  assert.match(html, /\.scrapboard-app \.sidebar\{[^}]*background:#596557/);
  assert.match(html, /\.scrapboard-app nav\.tabs button\.active\{[^}]*background:#71806D/);
  assert.match(html, /\.scrapboard-app #content>section,\.scrapboard-app #content>\.block\{animation:none!important;transition:none!important/);
  assert.match(html, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(html, /\.scrapboard-app[^}]*animation:\s*none/);
});
