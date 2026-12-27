import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createClient, type Client, type InStatement } from '@libsql/client/web';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const parentDirectory = path.resolve(currentDirectory, '..');
const projectDirectory = fs.existsSync(path.join(parentDirectory, 'public'))
  ? parentDirectory
  : path.resolve(parentDirectory, '..');
const publicDirectory = path.join(projectDirectory, 'public');
const isVercel = Boolean(process.env.VERCEL);
const dataDirectory = isVercel ? path.join('/tmp', 'zpp-gold-trading') : path.join(projectDirectory, 'data');
const databaseFile = path.join(dataDirectory, 'zpp-gold-trading.db');
const upstreamApiUrl = process.env.ZPP_UPSTREAM_URL?.trim().replace(/\/$/, '') ?? '';
const tursoDatabaseUrl = process.env.TURSO_DATABASE_URL?.trim() ?? '';
const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim() ?? '';
const usesUpstream = Boolean(upstreamApiUrl);
const usesTurso = !usesUpstream && Boolean(tursoDatabaseUrl);
const host = '127.0.0.1';
const port = Number(process.env.ZPP_PORT ?? 4177);

interface LedgerRecord { id: string; [key: string]: unknown }
interface PricingSettings { [key: string]: unknown }
interface LedgerState {
  customers: LedgerRecord[];
  stock: LedgerRecord[];
  inventoryPools: LedgerRecord[];
  liquidationBatches: LedgerRecord[];
  liquidations: LedgerRecord[];
  refiningBatches: LedgerRecord[];
  retailSales: LedgerRecord[];
  pricingHistory: LedgerRecord[];
  pricing: PricingSettings | null;
  _revision?: number;
}
interface CashflowDaySetting {
  balanceBase: number;
  cashPaidBaseline: number;
  setAt: string;
  setBy: string;
  movementBaseline?: CashflowMovementBaseline;
  adjustments?: CashflowAdjustment[];
}
interface CashflowMovementBaseline {
  cashIn: number;
  manualCashOut: number;
  cashOut: number;
}
interface CashflowAdjustment {
  id: string;
  operation: 'set' | 'add' | 'deduct' | 'reset';
  amount: number;
  balanceAfter: number;
  note: string;
  createdAt: string;
  createdBy: string;
}
interface CashflowSettings { days: Record<string, CashflowDaySetting> }
type UserRole = 'admin' | 'staff';
const DEFAULT_STAFF_PERMISSIONS = ['overview.view', 'scrapboard.buy', 'scrapboard.stock', 'scrapboard.rates', 'scrapboard.liquidate', 'scrapboard.customers', 'scrapboard.history'];
interface AuthUser { id: string; username: string; displayName: string; role: UserRole; permissions: string[] }

const PUBLIC_GRADE_META: Record<string, Array<{ key: string; label: string }>> = {
  Gold: ['24K','23K','22K','21K','20K','18K','18K-BUO','17K','16K','14K','12K','10K','9K','8K','5K','98%','73%'].map(key => ({ key, label: key === '18K-BUO' ? '18K-Buo' : key })),
  Silver: ['999','925','900','800','750','600'].map(key => ({ key, label: ['750','600'].includes(key) ? `${Number(key) / 10}%` : key })),
  Platinum: ['999','950','900','850'].map(key => ({ key, label: key }))
};
const DEFAULT_SCRAPBOARD_RATES: Record<string, number> = {
  A6:1500,A5:1400,A4:1000,A3:700,A2:300,A1:140,NC512:1370,NC256:950,NC128:700,NC64:500,NC32:250,NC16:50,NC8:45,
  AMINUS8G:50,'6580_7731E_A1':130,'6580B':70,'6580C':60,'7731E_BC':70,IPHONE_XR_UP:200,IPHONE_TAB_BOARD:100,IPHONE_BOARD:110,
  TABLET:1000,CHINA:1800,SAMSUNG:3000,SAMSUNG_TAB:1800,NOKIA_ORIG:5000,ANDROID_B:30,ANDROID_C:20,
  '6531E':25,'6531':19,'6261':22,'6533':15,'6500':12,RDA8851_88X9:10,'9863A_9832A':150,'27AD':50,EXYNOS:50,
  CAMERA_A:4800,CAMERA_B:1000,LCD_PHONE:30,CP_BATTERY:70,LAPTOP_BATTERY:50,KEYPAD_BUO:15,NOKIA_ORIG_BUO:80
};
const DEFAULT_SCRAPBOARD_ITEMS: Array<{key:string;label:string;group:string;unit:'kg'|'pc'}> = [
  ...['A6','A5','A4','A3','A2','A1'].map(key=>({key,label:key,group:'IC Chips · Coded',unit:'kg' as const})),
  ...['NC512','NC256','NC128','NC64','NC32','NC16','NC8'].map(key=>({key,label:key.replace('NC','NC '),group:'IC Chips · Non-Coded',unit:'kg' as const})),
  {key:'AMINUS8G',label:'A Minus (8g)',group:'IC Chips · Other',unit:'pc'},
  {key:'6580_7731E_A1',label:'6580 / 7731E A1',group:'IC Chips · Other',unit:'pc'},
  {key:'6580B',label:'6580 B',group:'IC Chips · Other',unit:'pc'},
  {key:'6580C',label:'6580 C',group:'IC Chips · Other',unit:'pc'},
  {key:'7731E_BC',label:'7731E B/C',group:'IC Chips · Other',unit:'pc'},
  {key:'IPHONE_XR_UP',label:'iPhone XR pataas',group:'IC Chips · Other',unit:'pc'},
  {key:'IPHONE_TAB_BOARD',label:'iPhone / iPad board',group:'IC Chips · Other',unit:'pc'},
  {key:'IPHONE_BOARD',label:'iPhone board',group:'IC Chips · Other',unit:'pc'},
  {key:'TABLET',label:'Tablet',group:'Whole boards',unit:'kg'}, {key:'CHINA',label:'China',group:'Whole boards',unit:'kg'},
  {key:'SAMSUNG',label:'Samsung',group:'Whole boards',unit:'kg'}, {key:'SAMSUNG_TAB',label:'Samsung tablet',group:'Whole boards',unit:'kg'},
  {key:'NOKIA_ORIG',label:'Nokia original',group:'Whole boards',unit:'kg'}, {key:'ANDROID_B',label:'Android B',group:'Whole boards',unit:'pc'},
  {key:'ANDROID_C',label:'Android C',group:'Whole boards',unit:'pc'},
  ...['6531E','6531','6261','6533','6500'].map(key=>({key,label:key,group:'IC Chips · Other',unit:'pc' as const})),
  {key:'RDA8851_88X9',label:'RDA 8851 / 88X9',group:'IC Chips · Other',unit:'pc'},
  {key:'9863A_9832A',label:'9863A / 9832A',group:'IC Chips · Other',unit:'pc'},
  {key:'27AD',label:'27AD',group:'IC Chips · Other',unit:'pc'}, {key:'EXYNOS',label:'Exynos',group:'IC Chips · Other',unit:'pc'},
  {key:'CAMERA_A',label:'Camera A',group:'Parts & batteries',unit:'kg'}, {key:'CAMERA_B',label:'Camera B',group:'Parts & batteries',unit:'kg'},
  {key:'LCD_PHONE',label:'LCD phone',group:'Parts & batteries',unit:'kg'}, {key:'CP_BATTERY',label:'Cellphone battery',group:'Parts & batteries',unit:'kg'},
  {key:'LAPTOP_BATTERY',label:'Laptop battery',group:'Parts & batteries',unit:'kg'},
  {key:'KEYPAD_BUO',label:'Keypad buo',group:'Whole units',unit:'pc'}, {key:'NOKIA_ORIG_BUO',label:'Nokia original buo',group:'Whole units',unit:'pc'}
];

export function validatePublicDailyRates(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const sheet = value as Record<string, any>;
  if (typeof sheet.effectiveDate !== 'string' || !sheet.effectiveDate) return false;
  if (!sheet.rates || typeof sheet.rates !== 'object' || Array.isArray(sheet.rates)) return false;
  for (const metal of Object.keys(PUBLIC_GRADE_META)) {
    const rates = sheet.rates[metal];
    if (!rates || typeof rates !== 'object' || Array.isArray(rates)) return false;
    for (const [key, raw] of Object.entries(rates)) {
      if (!PUBLIC_GRADE_META[metal].some(grade => grade.key === key) || !Number.isFinite(Number(raw)) || Number(raw) <= 0) return false;
    }
    if (!Object.keys(rates).length) return false;
  }
  return true;
}

export function publicPricingPayload(pricing: PricingSettings | null): { effectiveDate: string; unit: string; rates: Record<string, unknown[]> } {
  const sheet = pricing && typeof pricing === 'object' ? (pricing as Record<string, any>).publicDailyRates : null;
  if (!validatePublicDailyRates(sheet)) return { effectiveDate: '', unit: 'PHP per gram', rates: {} };
  const rates = Object.fromEntries(Object.entries(PUBLIC_GRADE_META).map(([metal, grades]) => [
    metal,
    grades.filter(grade => Number.isFinite(Number(sheet.rates[metal][grade.key])) && Number(sheet.rates[metal][grade.key]) > 0)
      .map(grade => ({ key: grade.key, label: grade.label, rate: Math.round(Number(sheet.rates[metal][grade.key])) }))
  ]));
  return { effectiveDate: sheet.effectiveDate, unit: 'PHP per gram', rates };
}

function pricingCustomCategories(pricing: PricingSettings | null): string[] {
  const values=(pricing as Record<string, any> | null)?.customScrapboardCategories;
  return Array.isArray(values)?values.map(value=>String(value||'').trim()).filter(Boolean):[];
}

function pricingCustomItems(pricing: PricingSettings | null): Array<Record<string, any>> {
  const values=(pricing as Record<string, any> | null)?.customScrapboardItems;
  return Array.isArray(values)?values.filter(value=>value&&typeof value==='object').map(value=>({...value})):[];
}

function pricingCatalogSettings(pricing: PricingSettings | null, key: 'scrapboardCategorySettings' | 'scrapboardItemSettings'): Record<string, Record<string, any>> {
  const value=(pricing as Record<string,any> | null)?.[key];
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  return Object.fromEntries(Object.entries(value).filter(([,setting])=>setting&&typeof setting==='object'&&!Array.isArray(setting)).map(([name,setting])=>[name,{...(setting as Record<string,any>)}]));
}

function normalizedCatalogLabel(value:unknown):string{return String(value??'').trim().replace(/\s+/g,' ');}
const LEGACY_SCRAPBOARD_CATEGORY_MAP:Record<string,string>={
  'ic chips · a series':'IC Chips · Coded','ic chips · emcp':'IC Chips · Coded',
  'ic chips · nc series':'IC Chips · Non-Coded','ic chips · emmc':'IC Chips · Non-Coded',
  'ic chips · phone processors':'IC Chips · Other','ic chips · keypad codes':'IC Chips · Other','ic chips · other codes':'IC Chips · Other'
};
function legacyScrapboardCategoryTarget(value:unknown):string{return LEGACY_SCRAPBOARD_CATEGORY_MAP[normalizedCatalogLabel(value).toLowerCase()]??'';}
export function migrateLegacyCatalogPricing(pricing:PricingSettings):PricingSettings{
  const record=pricing as Record<string,any>,customCategories=pricingCustomCategories(pricing);
  if(!record.scrapboardBulkRates||typeof record.scrapboardBulkRates!=='object'||Array.isArray(record.scrapboardBulkRates))record.scrapboardBulkRates={...(record.scrapboardRates??{})};
  const validCategories=new Set([...DEFAULT_SCRAPBOARD_ITEMS.map(item=>item.group),...customCategories]);
  const categorySettings=pricingCatalogSettings(pricing,'scrapboardCategorySettings'),migratedCategorySettings:Record<string,any>={};
  for(const [key,value] of Object.entries(categorySettings)){
    if(validCategories.has(key)){migratedCategorySettings[key]=value;continue;}
    const target=legacyScrapboardCategoryTarget(key);
    if(target&&!migratedCategorySettings[target])migratedCategorySettings[target]={active:value?.active!==false};
  }
  record.scrapboardCategorySettings=migratedCategorySettings;
  record.customScrapboardItems=pricingCustomItems(pricing).map(item=>{
    const group=String(item.group||''),target=!validCategories.has(group)?legacyScrapboardCategoryTarget(group):'';
    return target?{...item,group:target}:item;
  });
  const itemSettings=pricingCatalogSettings(pricing,'scrapboardItemSettings');
  record.scrapboardItemSettings=Object.fromEntries(Object.entries(itemSettings).map(([key,value])=>{
    const group=String(value?.group||''),target=group&&!validCategories.has(group)?legacyScrapboardCategoryTarget(group):'';
    return [key,target?{...value,group:target}:value];
  }));
  return pricing;
}
function stateReferencesCatalogKey(state:Record<string,any>,key:string):boolean{
  const visit=(value:unknown):boolean=>value===key||(Array.isArray(value)?value.some(visit):Boolean(value&&typeof value==='object'&&Object.values(value as Record<string,unknown>).some(visit)));
  return Object.entries(state).some(([name,value])=>name!=='pricing'&&name!=='pricingHistory'&&visit(value));
}
export function validateCatalogManagementCandidate(state:Record<string,any>,candidate:PricingSettings):void{
  const current=(state.pricing&&typeof state.pricing==='object'?state.pricing:{}) as PricingSettings;
  const builtInCategories=[...new Set(DEFAULT_SCRAPBOARD_ITEMS.map(item=>item.group))];
  const customCategories=pricingCustomCategories(candidate),categoryKeys=[...builtInCategories,...customCategories];
  if(new Set(customCategories.map(value=>value.toLowerCase())).size!==customCategories.length)throw new Error('Duplicate category key');
  const categorySettings=pricingCatalogSettings(candidate,'scrapboardCategorySettings');
  if(Object.keys(categorySettings).some(key=>!categoryKeys.includes(key)))throw new Error('Invalid category setting');
  const categoryLabels=new Set<string>();
  for(const key of categoryKeys){
    const label=normalizedCatalogLabel(categorySettings[key]?.label)||key,normalized=label.toLowerCase();
    if(categoryLabels.has(normalized))throw new Error('Duplicate category label');
    categoryLabels.add(normalized);
    if(categorySettings[key]?.active!==undefined&&typeof categorySettings[key].active!=='boolean')throw new Error('Invalid category active state');
    if(categorySettings[key]?.deleted!==undefined&&typeof categorySettings[key].deleted!=='boolean')throw new Error('Invalid category deletion state');
    if(categorySettings[key]?.order!==undefined&&(!Number.isInteger(Number(categorySettings[key].order))||Number(categorySettings[key].order)<0))throw new Error('Invalid category order');
  }

  const customItems=pricingCustomItems(candidate),customItemKeys=new Set<string>(),itemSettings=pricingCatalogSettings(candidate,'scrapboardItemSettings');
  for(const item of customItems){
    const key=String(item.key||''),setting=itemSettings[key]||{};
    if(!key||customItemKeys.has(key)||Object.prototype.hasOwnProperty.call(DEFAULT_SCRAPBOARD_RATES,key))throw new Error('Duplicate or invalid item key');
    customItemKeys.add(key);
    if(!normalizedCatalogLabel(setting.label||item.label))throw new Error('Invalid item label');
    if(!['kg','g','pc'].includes(String(setting.unit||item.unit)))throw new Error('Invalid item unit');
    if(!categoryKeys.includes(String(setting.group||item.group)))throw new Error('Invalid item category');
  }
  const allItems=[...DEFAULT_SCRAPBOARD_ITEMS,...customItems.map(item=>({key:String(item.key),label:normalizedCatalogLabel(item.label),group:String(item.group),unit:String(item.unit) as 'kg'|'g'|'pc'}))];
  const itemKeys=new Set(allItems.map(item=>item.key));
  if(Object.keys(itemSettings).some(key=>!itemKeys.has(key)))throw new Error('Invalid item setting');
  for(const item of allItems){
    const setting=itemSettings[item.key]||{},label=normalizedCatalogLabel(setting.label)||item.label,group=String(setting.group||item.group),unit=String(setting.unit||item.unit);
    if(!categoryKeys.includes(group))throw new Error('Invalid item category');
    if(!['kg','g','pc'].includes(unit))throw new Error('Invalid item unit');
    if(setting.active!==undefined&&typeof setting.active!=='boolean')throw new Error('Invalid item active state');
    if(setting.deleted!==undefined&&typeof setting.deleted!=='boolean')throw new Error('Invalid item deletion state');
    if(setting.order!==undefined&&(!Number.isInteger(Number(setting.order))||Number(setting.order)<0))throw new Error('Invalid item order');
    // A deleted catalog item is a tombstone: historical records keep the key
    // and label, while the item disappears from rates and new purchases.
  }
  for(const key of categoryKeys){
    if(categorySettings[key]?.deleted!==true)continue;
    const containsItems=allItems.some(item=>itemSettings[item.key]?.deleted!==true&&String(itemSettings[item.key]?.group||item.group)===key);
    if(containsItems)throw new Error(`Category ${key} still contains items`);
  }
  for(const rateKey of ['scrapboardRates','scrapboardBulkRates']){
    const rates=(candidate as Record<string,any>)[rateKey]??(rateKey==='scrapboardBulkRates'?(candidate as Record<string,any>).scrapboardRates:undefined);
    if(!rates||typeof rates!=='object'||Array.isArray(rates))throw new Error('Invalid scrapboard rates');
    for(const [key,value] of Object.entries(rates))if(!itemKeys.has(key)||!Number.isInteger(Number(value))||Number(value)<=0)throw new Error('Invalid scrapboard rate');
    for(const item of customItems)if(!Number.isInteger(Number(rates[item.key]))||Number(rates[item.key])<=0)throw new Error('Missing custom item rate');
  }

  const removedItems=pricingCustomItems(current).filter(item=>!customItemKeys.has(String(item.key)));
  for(const item of removedItems)if(stateReferencesCatalogKey(state,String(item.key)))throw new Error(`Item ${String(item.key)} is used in history`);
  const currentItemSettings=pricingCatalogSettings(current,'scrapboardItemSettings');
  const removedCategories=pricingCustomCategories(current).filter(key=>!customCategories.includes(key));
  for(const key of removedCategories){
    const hasCurrentItems=pricingCustomItems(current).some(item=>String(currentItemSettings[String(item.key)]?.group||item.group)===key);
    if(hasCurrentItems)throw new Error(`Category ${key} still contains items`);
  }
}

export function isolatedPricingUpdate(current: PricingSettings | null, candidate: PricingSettings, scope: 'internal' | 'public' | 'catalog' | 'catalog-management'): PricingSettings {
  if (scope === 'public') return { ...current, publicDailyRates: candidate.publicDailyRates };
  if(scope==='catalog-management'&&current){
    const currentRecord=JSON.parse(JSON.stringify(current)) as Record<string,any>;
    const candidateRecord=JSON.parse(JSON.stringify(candidate)) as Record<string,any>;
    return {...currentRecord,
      customScrapboardCategories:pricingCustomCategories(candidate),
      customScrapboardItems:pricingCustomItems(candidate),
      scrapboardCategorySettings:pricingCatalogSettings(candidate,'scrapboardCategorySettings'),
      scrapboardItemSettings:pricingCatalogSettings(candidate,'scrapboardItemSettings'),
      scrapboardRates:{...(candidateRecord.scrapboardRates??{})},
      scrapboardBulkRates:{...(candidateRecord.scrapboardBulkRates??candidateRecord.scrapboardRates??{})}
    };
  }
  if (scope === 'catalog' && current) {
    const currentRecord=JSON.parse(JSON.stringify(current)) as Record<string,any>;
    const candidateRecord=JSON.parse(JSON.stringify(candidate)) as Record<string,any>;
    const categories=pricingCustomCategories(current);
    for(const category of pricingCustomCategories(candidate)){
      if(!categories.some(value=>value.toLowerCase()===category.toLowerCase()))categories.push(category);
    }
    const items=pricingCustomItems(current),knownKeys=new Set(items.map(item=>String(item.key)));
    const rates={...(currentRecord.scrapboardRates??{})},bulkRates={...(currentRecord.scrapboardBulkRates??currentRecord.scrapboardRates??{})};
    for(const item of pricingCustomItems(candidate)){
      const key=String(item.key||'');
      if(!key||knownKeys.has(key))continue;
      items.push(item);knownKeys.add(key);
      const rate=Number(candidateRecord.scrapboardRates?.[key]??item.rate);
      if(Number.isInteger(rate)&&rate>0)rates[key]=rate;
      const bulkRate=Number(candidateRecord.scrapboardBulkRates?.[key]??rate);
      if(Number.isInteger(bulkRate)&&bulkRate>0)bulkRates[key]=bulkRate;
    }
    return {...currentRecord,customScrapboardCategories:categories,customScrapboardItems:items,scrapboardRates:rates,scrapboardBulkRates:bulkRates};
  }
  const next = { ...candidate };
  if(current){
    const currentRecord=current as Record<string,any>,candidateRecord=candidate as Record<string,any>;
    next.customScrapboardCategories=pricingCustomCategories(current);
    next.customScrapboardItems=pricingCustomItems(current);
    next.scrapboardCategorySettings=pricingCatalogSettings(current,'scrapboardCategorySettings');
    next.scrapboardItemSettings=pricingCatalogSettings(current,'scrapboardItemSettings');
    const candidateKeys=new Set(pricingCustomItems(candidate).map(item=>String(item.key)));
    const nextRates={...(candidateRecord.scrapboardRates??{})};
    const nextBulkRates={...(candidateRecord.scrapboardBulkRates??candidateRecord.scrapboardRates??{})};
    for(const item of pricingCustomItems(current)){
      const key=String(item.key||'');
      if(key&&!candidateKeys.has(key))nextRates[key]=currentRecord.scrapboardRates?.[key]??item.rate;
      if(key&&!candidateKeys.has(key))nextBulkRates[key]=currentRecord.scrapboardBulkRates?.[key]??currentRecord.scrapboardRates?.[key]??item.rate;
    }
    next.scrapboardRates=nextRates;
    next.scrapboardBulkRates=nextBulkRates;
  }
  if (current && Object.prototype.hasOwnProperty.call(current, 'publicDailyRates')) next.publicDailyRates = current.publicDailyRates;
  else delete next.publicDailyRates;
  return next;
}

if (!usesTurso && !usesUpstream) fs.mkdirSync(dataDirectory, { recursive: true });
const localDatabase = usesTurso || usesUpstream ? null : new DatabaseSync(databaseFile);
const tursoClient: Client | null = usesTurso ? createClient({ url: tursoDatabaseUrl, authToken: tursoAuthToken }) : null;
const schemaStatements = [
  'CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS inventory (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS inventory_pools (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS liquidation_batches (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS liquidations (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS refining_batches (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS retail_sales (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS pricing_history (id TEXT PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'staff')),
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    permissions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  )`
];

type SqlArgs = Array<string | number | null>;
type SqlStatement = { sql: string; args?: SqlArgs };

export async function withTransientDatabaseRetry<T>(operation: () => Promise<T>, attempts = 3, delayMs = 100): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt + 1 >= Math.max(1, attempts)) throw error;
      const waitMs = Math.max(0, delayMs) * (attempt + 1);
      if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Database operation failed');
}

async function dbRun(sql: string, args: SqlArgs = []): Promise<void> {
  if (tursoClient) { await withTransientDatabaseRetry(() => tursoClient!.execute({ sql, args })); return; }
  localDatabase!.prepare(sql).run(...args);
}

async function dbAll<T>(sql: string, args: SqlArgs = []): Promise<T[]> {
  if (tursoClient) return (await withTransientDatabaseRetry(() => tursoClient!.execute({ sql, args }))).rows as unknown as T[];
  return localDatabase!.prepare(sql).all(...args) as unknown as T[];
}

async function dbGet<T>(sql: string, args: SqlArgs = []): Promise<T | undefined> {
  if (tursoClient) return (await withTransientDatabaseRetry(() => tursoClient!.execute({ sql, args }))).rows[0] as unknown as T | undefined;
  return localDatabase!.prepare(sql).get(...args) as unknown as T | undefined;
}

async function dbBatch(statements: SqlStatement[]): Promise<number[]> {
  if (tursoClient) {
    const results=await withTransientDatabaseRetry(() => tursoClient!.batch(statements.map(statement => ({ sql: statement.sql, args: statement.args ?? [] }) as InStatement), 'write'));
    return results.map(result=>Number(result.rowsAffected));
  }
  localDatabase!.exec('BEGIN IMMEDIATE');
  try {
    const changed=statements.map(statement=>Number(localDatabase!.prepare(statement.sql).run(...(statement.args??[])).changes));
    localDatabase!.exec('COMMIT');
    return changed;
  } catch (error) {
    localDatabase!.exec('ROLLBACK');
    throw error;
  }
}

function removeInventoryLocationFields(records: LedgerRecord[]): boolean {
  let changed=false;
  for (const record of records) {
    if (Object.prototype.hasOwnProperty.call(record, 'location')) {
      delete record.location;
      changed=true;
    }
  }
  return changed;
}

async function migrateForSellingInventory(): Promise<void> {
  const rows = await dbAll<{ id: string; data: string }>('SELECT id, data FROM inventory');
  const updates: SqlStatement[] = [];
  for (const row of rows) {
    const record=JSON.parse(row.data) as LedgerRecord;
    const migrated=record.status==='For Selling';
    const cleaned=removeInventoryLocationFields([record]);
    if(!migrated&&!cleaned)continue;
    if(migrated)record.status='Available';
    updates.push({sql:'UPDATE inventory SET data = ? WHERE id = ?',args:[JSON.stringify(record),row.id]});
  }
  if (!updates.length) return;
  const revision=Number((await dbGet<{value:string}>("SELECT value FROM settings WHERE key = 'ledger_revision'"))?.value??0)+1;
  updates.push({sql:"UPDATE settings SET value = ? WHERE key = 'ledger_revision'",args:[String(revision)]});
  await dbBatch(updates);
}

const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const sessionSecret = process.env.ZPP_SESSION_SECRET ?? process.env.ZPP_ADMIN_PASSWORD ?? 'zpp-local-session-secret-change-in-production';

function passwordDigest(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

async function createUser(username: string, displayName: string, role: UserRole, password: string, fixedId?: string, permissions: string[] = DEFAULT_STAFF_PERMISSIONS): Promise<AuthUser> {
  const normalized = username.trim().toLowerCase();
  const salt = randomBytes(16).toString('hex');
  const id = fixedId ?? `usr_${randomBytes(8).toString('hex')}`;
  const safePermissions = role === 'admin' ? [] : [...new Set(permissions.map(String).filter(Boolean))];
  await dbRun(`INSERT INTO users (id, username, display_name, role, password_hash, salt, active, permissions, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  [id, normalized, displayName.trim(), role, passwordDigest(password, salt), salt, JSON.stringify(safePermissions), new Date().toISOString()]);
  return { id, username: normalized, displayName: displayName.trim(), role, permissions: safePermissions };
}

async function ensureDefaultUsers(): Promise<void> {
  const count = Number((await dbGet<{ count: number }>('SELECT COUNT(*) AS count FROM users'))?.count ?? 0);
  if (count) return;
  await createUser('admin', 'Administrator', 'admin', process.env.ZPP_ADMIN_PASSWORD ?? 'Admin@123', 'usr_default_admin');
  await createUser('staff', 'Sample Staff', 'staff', process.env.ZPP_STAFF_PASSWORD ?? 'Staff@123', 'usr_default_staff');
}

function defaultPricingSettings(): PricingSettings {
  const effectiveDate=manilaDateKey();
  return {
    effectiveDate,
    gold:{base:8500,overrides:{}},
    silver:{base:105,overrides:{}},
    platinum:{base:2450,overrides:{}},
    auto:{enabled:false,lastFetchDate:'',lastAppliedDate:'',lastFetchedAt:'',usdPhp:0,spotUsd:{},draft:null},
    dailyFormula:{effectiveDate,baseRates:{Gold:8500,Silver:105,Platinum:2450}},
    scrapboardRates:{...DEFAULT_SCRAPBOARD_RATES},
    scrapboardBulkRates:{...DEFAULT_SCRAPBOARD_RATES},
    staffRateEditingUnlocked:false,
    featured:{metal:'Gold',key:'18K-BUO',low:6360,high:6560}
  } as PricingSettings;
}

async function initializeDatabase(): Promise<void> {
  if (usesUpstream) return;
  if (tursoDatabaseUrl && !tursoAuthToken) throw new Error('TURSO_AUTH_TOKEN is required when TURSO_DATABASE_URL is configured');
  if (localDatabase) {
    localDatabase.exec('PRAGMA journal_mode=WAL');
    localDatabase.exec('PRAGMA foreign_keys=ON');
  }
  await dbBatch([
    ...schemaStatements.map(sql=>({sql})),
    {sql:"INSERT INTO settings (key, value) VALUES ('ledger_revision', '0') ON CONFLICT(key) DO NOTHING"},
    {sql:"INSERT INTO settings (key, value) VALUES ('pricing', ?) ON CONFLICT(key) DO NOTHING",args:[JSON.stringify(defaultPricingSettings())]}
  ]);
  try { await dbRun("ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]'"); } catch (error) { if (!String(error).includes('duplicate column')) throw error; }
  const permissionMigration = await dbGet<{ value: string }>("SELECT value FROM settings WHERE key = 'staff_permissions_migrated_v1'");
  if (!permissionMigration) {
    await dbRun("UPDATE users SET permissions = ? WHERE role = 'staff' AND (permissions IS NULL OR permissions = '[]')", [JSON.stringify(DEFAULT_STAFF_PERMISSIONS)]);
    await dbRun("INSERT INTO settings (key, value) VALUES ('staff_permissions_migrated_v1', '1') ON CONFLICT(key) DO NOTHING");
  }
  await migrateForSellingInventory();
  await ensureDefaultUsers();
}

const databaseReady = initializeDatabase();

const tableMap = {
  customers: 'customers',
  stock: 'inventory',
  inventoryPools: 'inventory_pools',
  liquidationBatches: 'liquidation_batches',
  liquidations: 'liquidations',
  refiningBatches: 'refining_batches',
  retailSales: 'retail_sales',
  pricingHistory: 'pricing_history'
} as const;

function sendJson(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  response.end(JSON.stringify(value));
}

function cookies(request: IncomingMessage): Record<string, string> {
  return Object.fromEntries((request.headers.cookie ?? '').split(';').map(value => value.trim()).filter(Boolean).map(value => {
    const index = value.indexOf('=');
    return [decodeURIComponent(value.slice(0, index)), decodeURIComponent(value.slice(index + 1))];
  }));
}

function signSession(userId: string, expiresAt: number): string {
  const payload = Buffer.from(JSON.stringify({ userId, expiresAt }), 'utf8').toString('base64url');
  const signature = createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

async function sessionUser(request: IncomingMessage): Promise<AuthUser | null> {
  const token = cookies(request).zpp_session;
  if (!token) return null;
  const [payload, suppliedSignature] = token.split('.');
  if (!payload || !suppliedSignature) return null;
  const expectedSignature = createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  const suppliedBuffer = Buffer.from(suppliedSignature);
  const expectedBuffer = Buffer.from(expectedSignature);
  if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) return null;
  let session: { userId: string; expiresAt: number };
  try {
    session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { userId: string; expiresAt: number };
  } catch {
    return null;
  }
  if (!session.userId || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) return null;
  const account = await dbGet<{
    username: string; displayName: string; role: UserRole; active: number; permissions: string;
  }>('SELECT username, display_name AS displayName, role, active, permissions FROM users WHERE id = ?', [session.userId]);
  if (!account?.active) return null;
  const permissions=JSON.parse(account.permissions || '[]');
  return { id: session.userId, username: account.username, displayName: account.displayName, role: account.role, permissions: account.role==='staff'?[...new Set([...DEFAULT_STAFF_PERMISSIONS,...permissions])]:[] };
}

async function publicStateFor(user: AuthUser): Promise<LedgerState> {
  const state = await loadState();
  if (user.role === 'admin') return state;
  return { ...state, liquidationBatches: [], liquidations: [], refiningBatches: [], retailSales: [], pricingHistory: [] };
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
      if (body.length > 10_000_000) reject(new Error('Request is too large'));
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(new Error('Invalid JSON')); }
    });
    request.on('error', reject);
  });
}

function isLedgerState(value: unknown): value is LedgerState {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<LedgerState>;
  return Object.keys(tableMap).every(key => Array.isArray(candidate[key as keyof LedgerState]));
}

function unchangedRecord(candidate: LedgerRecord, original: LedgerRecord): boolean {
  return JSON.stringify(candidate) === JSON.stringify(original);
}

async function saveStaffAdditions(candidate: LedgerState, user: AuthUser): Promise<void> {
  const current = await loadState();
  removeInventoryLocationFields(candidate.stock);
  if (!candidate.pricing || !current.pricing) throw new Error('Pricing settings are unavailable');
  const candidatePricing = JSON.parse(JSON.stringify(isolatedPricingUpdate(current.pricing, candidate.pricing, 'internal'))) as Record<string, any>;
  const currentPricing = JSON.parse(JSON.stringify(current.pricing)) as Record<string, any>;
  candidatePricing.gradeMultipliers = candidatePricing.gradeMultipliers ?? {};
  currentPricing.gradeMultipliers = currentPricing.gradeMultipliers ?? {};
  candidatePricing.dailyFormula = candidatePricing.dailyFormula ?? { effectiveDate: '', baseRates: {} };
  currentPricing.dailyFormula = currentPricing.dailyFormula ?? { effectiveDate: '', baseRates: {} };
  candidatePricing.dailyFormula.baseRates = candidatePricing.dailyFormula.baseRates ?? {};
  currentPricing.dailyFormula.baseRates = currentPricing.dailyFormula.baseRates ?? {};
  const permittedGrades: Record<string, Set<string>> = {
    gold: new Set(['24K', '23K', '22K', '21K', '20K', '18K', '18K-BUO', '17K', '16K', '14K', '12K', '10K', '9K', '8K', '5K', '98%', '73%']),
    silver: new Set(['999', '925', '900', '800', '750', '600']),
    platinum: new Set(['999', '950', '900', '850'])
  };
  const requestedOverrides: Record<string, Record<string, number>> = {};
  for (const metal of Object.keys(permittedGrades)) {
    requestedOverrides[metal] = candidatePricing[metal]?.overrides ?? {};
    for (const [grade, value] of Object.entries(requestedOverrides[metal])) {
      if (!permittedGrades[metal].has(grade) || !Number.isFinite(Number(value)) || Number(value) < 0) {
        throw new Error('Invalid staff rate override');
      }
      requestedOverrides[metal][grade] = Number(value);
    }
    candidatePricing[metal].overrides = {};
    currentPricing[metal].overrides = {};
  }
  if (JSON.stringify(candidatePricing) !== JSON.stringify(currentPricing)) {
    throw new Error('Staff may only change individual grade overrides');
  }
  const nextPricing = JSON.parse(JSON.stringify(current.pricing)) as Record<string, any>;
  for (const metal of Object.keys(permittedGrades)) nextPricing[metal].overrides = requestedOverrides[metal];
  const currentCustomers = new Map(current.customers.map(record => [record.id, record]));
  const currentStock = new Map(current.stock.map(record => [record.id, record]));
  if (current.customers.some(record => !candidate.customers.some(item => item.id === record.id && unchangedRecord(item, record)))) {
    throw new Error('Staff cannot edit or remove existing records');
  }
  // Buying can automatically attach a new Scrapboard purchase to an existing
  // automatic pool. That changes only the pool link/status on existing stock
  // rows and the bookkeeping fields on the automatic pool itself. Keep all
  // other staff edits to existing records blocked.
  const autoPoolStockFields = new Set(['status', 'inventoryPoolId']);
  for (const record of current.stock) {
    const next = candidate.stock.find(item => item.id === record.id);
    if (!next) throw new Error('Staff cannot edit or remove existing records');
    const changed = Object.keys({ ...record, ...next }).filter(key => JSON.stringify(record[key]) !== JSON.stringify(next[key]));
    if (changed.length && (!changed.every(key => autoPoolStockFields.has(key)) || next.status !== 'Available' || !next.inventoryPoolId)) {
      throw new Error('Staff cannot edit or remove existing records');
    }
  }
  const currentPools = new Map(current.inventoryPools.map(record => [record.id, record]));
  const autoPoolFields = new Set(['name', 'metal', 'karat', 'scrapboardCategoryKey', 'automaticMatchKey', 'itemIds', 'originalItems', 'originalWeight', 'weightAdjustment', 'originalCost', 'mergedFromPoolIds', 'mergedPoolHistory', 'remainingWeight', 'remainingCost', 'status', 'onHold', 'inventoryStatus', 'updatedAt']);
  const automaticPoolMergeTrace = (pool: LedgerRecord | undefined, sourceId: string) =>
    pool?.automatic === true && (
      (Array.isArray(pool.mergedFromPoolIds) && pool.mergedFromPoolIds.includes(sourceId)) ||
      (Array.isArray(pool.mergedPoolHistory) && pool.mergedPoolHistory.some((entry: any) => entry?.id === sourceId))
    );
  for (const record of current.inventoryPools) {
    const next = candidate.inventoryPools.find(item => item.id === record.id);
    if (!next) {
      if (automaticPoolMergeTrace(candidate.inventoryPools.find(pool => pool.automatic === true) as LedgerRecord, record.id)) continue;
      throw new Error('Staff cannot edit or remove existing records');
    }
    const changed = Object.keys({ ...record, ...next }).filter(key => JSON.stringify(record[key]) !== JSON.stringify(next[key]));
    if (changed.length && (!record.automatic || !next.automatic || !changed.every(key => autoPoolFields.has(key)))) {
      throw new Error('Staff cannot edit or remove existing records');
    }
  }
  if (candidate.inventoryPools.some(pool => !currentPools.has(pool.id) && pool.automatic !== true)) {
    throw new Error('Staff cannot create manual inventory pools');
  }
  const newCustomers = candidate.customers.filter(record => !currentCustomers.has(record.id));
  // Staff names are audit data, not user-editable purchase fields. Always
  // stamp newly created inventory with the authenticated account name.
  const newStock = candidate.stock.filter(record => !currentStock.has(record.id));
  newStock.forEach(record => { record.staff = user.displayName; });
  const staffRateOverridesUnlocked = currentPricing.staffRateEditingUnlocked === true;
  const knownCustomerIds = new Set([...current.customers, ...newCustomers].map(record => record.id));
  for (const customer of newCustomers) {
    if (!customer.id || !String(customer.name ?? '').trim()) throw new Error('Invalid customer record');
  }
  for (const item of newStock) {
    const status = String(item.status ?? '');
    if (!item.id || (item.customerId && !knownCustomerIds.has(String(item.customerId))) ||
        !['Gold', 'Silver', 'Platinum', 'Scrapboard'].includes(String(item.metal ?? '')) ||
        !['Jewelry', 'Scrap', 'Scrapboard'].includes(String(item.itemType ?? '')) ||
        !['Available', 'For Refining', 'On Hold'].includes(status) ||
        Number(item.netWeight) <= 0 || Number(item.currentWeight) !== Number(item.netWeight) ||
        Number(item.payout) < 0 || Number(item.cost) !== Number(item.payout)) {
      throw new Error('Invalid purchase record');
    }
    if (!staffRateOverridesUnlocked &&
        (Number(item.rate) !== Number(item.systemRate) || item.rateOverridden === true)) {
      throw new Error('Buying-rate overrides are locked by an administrator');
    }
  }
  candidate.pricing = nextPricing as unknown as PricingSettings;
  // Staff cannot mutate unrelated ledger stores through a full-state client
  // snapshot. Preserve the server copy and persist only new purchases plus
  // the narrowly-validated automatic-pool changes above.
  candidate.liquidationBatches = current.liquidationBatches;
  candidate.liquidations = current.liquidations;
  candidate.refiningBatches = current.refiningBatches;
  candidate.retailSales = current.retailSales;
  candidate.pricingHistory = current.pricingHistory;
  await saveState(candidate);
}

function buyingDraftKey(user: AuthUser): string {
  return `buying_draft:${user.id}`;
}

async function loadState(): Promise<LedgerState> {
  return ledgerStateFromRows(await readLedgerRows());
}

interface LedgerStoredRow { store: string; id: string; data: string }
async function readLedgerRows(): Promise<LedgerStoredRow[]> {
  // One SQL statement gives a consistent snapshot with one Turso round trip.
  const selects=Object.entries(tableMap).map(([key,table])=>`SELECT '${key}' AS store, id, data FROM ${table}`);
  selects.push("SELECT 'settings' AS store, key AS id, value AS data FROM settings WHERE key IN ('pricing', 'ledger_revision')");
  return dbAll<LedgerStoredRow>(selects.join(' UNION ALL '));
}

function ledgerStateFromRows(rows: LedgerStoredRow[]): LedgerState {
  const state = {} as LedgerState;
  for (const key of Object.keys(tableMap) as Array<keyof typeof tableMap>) state[key]=[];
  state.pricing=null;state._revision=0;
  for(const row of rows){
    if(row.store==='settings'){
      if(row.id==='pricing')state.pricing=JSON.parse(row.data) as PricingSettings;
      else if(row.id==='ledger_revision')state._revision=Number(row.data);
    }else if(Object.prototype.hasOwnProperty.call(tableMap,row.store)){
      (state[row.store as keyof typeof tableMap] as LedgerRecord[]).push(JSON.parse(row.data) as LedgerRecord);
    }
  }
  removeInventoryLocationFields(state.stock);
  return state;
}

export function ledgerDeltaStatements(state: LedgerState, rows: LedgerStoredRow[]): SqlStatement[] {
  const statements:SqlStatement[]=[];
  for(const [key,table] of Object.entries(tableMap) as Array<[keyof typeof tableMap,string]>){
    const stored=new Map(rows.filter(row=>row.store===key).map(row=>[row.id,row.data]));
    for(const record of state[key]){
      if(!record.id)throw new Error(`${key} contains a record without an id`);
      const serialized=JSON.stringify(record);
      if(stored.get(record.id)!==serialized)statements.push({sql:`INSERT INTO ${table} (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,args:[record.id,serialized]});
      stored.delete(record.id);
    }
    for(const id of stored.keys())statements.push({sql:`DELETE FROM ${table} WHERE id = ?`,args:[id]});
  }
  return statements;
}

async function loadCashflowSettings(): Promise<CashflowSettings> {
  const row = await dbGet<{ value: string }>("SELECT value FROM settings WHERE key = 'cashflow'");
  if (!row) return { days: {} };
  try {
    const parsed = JSON.parse(row.value) as Partial<CashflowSettings>;
    return { days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {} };
  } catch {
    return { days: {} };
  }
}

async function persistCashflowSettings(settings: CashflowSettings): Promise<void> {
  await dbRun("INSERT INTO settings (key, value) VALUES ('cashflow', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify(settings)]);
}

function validDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
}

function manilaDateKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

export function manilaCashflowDateKey(value: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(value.getTime()-4*60*60*1000));
}

function cashflowRecordDateKey(record: LedgerRecord): string {
  const recordedAt=Date.parse(String(record.recordedAt??''));
  return Number.isFinite(recordedAt)?manilaCashflowDateKey(new Date(recordedAt)):String(record.date??'');
}

function isReversedPurchaseRecord(record: LedgerRecord): boolean {
  return String(record.status ?? '') === 'Reversed' && !record.sourceRefiningBatchId && !record.inventorySplitFromId;
}

function cashflowPurchases(state: LedgerState, date: string) {
  const purchases = state.stock.filter(record => !isReversedPurchaseRecord(record) && !record.sourceRefiningBatchId && !record.inventorySplitFromId && cashflowRecordDateKey(record) === date);
  const totalPurchases = purchases.reduce((sum, record) => sum + Number(record.payout ?? 0), 0);
  const cashPurchases = purchases
    .filter(record => String(record.paymentMethod ?? '').toLowerCase() === 'cash')
    .reduce((sum, record) => sum + Number(record.payout ?? 0), 0);
  const grouped = new Map<string, {
    id: string; recordedAt: string; customerName: string; paymentMethod: string;
    payout: number; itemCount: number; items: string[];
  }>();
  for (const record of purchases) {
    const id = String(record.batchId ?? record.id);
    const existing = grouped.get(id) ?? {
      id,
      recordedAt: String(record.recordedAt ?? ''),
      customerName: String(record.customerName ?? '') || 'Walk-in seller',
      paymentMethod: String(record.paymentMethod ?? '') || 'Unspecified',
      payout: 0,
      itemCount: 0,
      items: []
    };
    existing.payout += Number(record.payout ?? 0);
    existing.itemCount += 1;
    existing.items.push(`${String(record.metal ?? '')} ${String(record.karat ?? '')}`.trim());
    grouped.set(id, existing);
  }
  const transactions = Array.from(grouped.values()).map(transaction => ({
    ...transaction,
    payout: Math.round(transaction.payout * 100) / 100
  })).sort((a, b) => (b.recordedAt || '').localeCompare(a.recordedAt || ''));
  return {
    purchaseCount: purchases.length,
    totalPurchases: Math.round(totalPurchases * 100) / 100,
    cashPurchases: Math.round(cashPurchases * 100) / 100,
    nonCashPurchases: Math.round((totalPurchases - cashPurchases) * 100) / 100,
    transactions
  };
}

export function cashflowSales(state: LedgerState, date: string) {
  const sales = state.liquidations.filter(record => String(record.date ?? '') === date);
  const cashSales = sales.filter(record => String(record.paymentStatus ?? '').toLowerCase() === 'paid').reduce((sum, record) => sum + Number(record.proceeds ?? 0), 0);
  const transactions = sales.map(record => ({
    id: `sale:${String(record.id)}`, recordType: 'sale', recordedAt: String(record.date ?? ''),
    customerName: String(record.buyer ?? 'Buyer'), paymentMethod: String(record.paymentStatus ?? 'Pending'),
    payout: Math.round(Number(record.proceeds ?? 0) * 100) / 100, itemCount: Number(record.itemCount ?? 0),
    items: [`${String(record.metal ?? 'Inventory')} sale`], saleId: String(record.id)
  }));
  return { sales, cashSales: Math.round(cashSales * 100) / 100, transactions };
}

export function cashPurchasesSinceSetting(records: LedgerRecord[], date: string, setting: CashflowDaySetting): number {
  const cashRecords=records.filter(record=>!isReversedPurchaseRecord(record)&&!record.sourceRefiningBatchId&&!record.inventorySplitFromId&&cashflowRecordDateKey(record)===date&&String(record.paymentMethod??'').toLowerCase()==='cash');
  const setAt=Date.parse(setting.setAt||'');
  const allPurchasesAreTimed=Number.isFinite(setAt)&&cashRecords.every(record=>Number.isFinite(Date.parse(String(record.recordedAt??''))));
  if(allPurchasesAreTimed){
    const amount=cashRecords.filter(record=>Date.parse(String(record.recordedAt))>setAt).reduce((sum,record)=>sum+Number(record.payout??0),0);
    return Math.round(amount*100)/100;
  }
  const currentTotal=cashRecords.reduce((sum,record)=>sum+Number(record.payout??0),0);
  return Math.round(Math.max(currentTotal-Number(setting.cashPaidBaseline??0),0)*100)/100;
}

export function cashflowBalanceForSettingRecords(records: LedgerRecord[], date: string, setting: CashflowDaySetting): number {
  return Math.round((setting.balanceBase-cashPurchasesSinceSetting(records,date,setting))*100)/100;
}

function cashflowBalanceForSetting(state: LedgerState, date: string, setting: CashflowDaySetting): number {
  return cashflowBalanceForSettingRecords(state.stock,date,setting);
}

export function cashflowCarriedBalance(records: LedgerRecord[], previousDate: string, date: string, previousSetting: CashflowDaySetting): number {
  const previousBalance=cashflowBalanceForSettingRecords(records,previousDate,previousSetting);
  const skippedCashPurchases=records
    .filter(record=>!isReversedPurchaseRecord(record)&&!record.sourceRefiningBatchId&&!record.inventorySplitFromId&&cashflowRecordDateKey(record)>previousDate&&cashflowRecordDateKey(record)<date&&String(record.paymentMethod??'').toLowerCase()==='cash')
    .reduce((sum,record)=>sum+Number(record.payout??0),0);
  return Math.round((previousBalance-skippedCashPurchases)*100)/100;
}

async function carryForwardCashflowSetting(state: LedgerState, date: string, settings: CashflowSettings): Promise<CashflowDaySetting | undefined> {
  if (settings.days[date]) return settings.days[date];
  const previousDate=Object.keys(settings.days).filter(key=>validDateKey(key)&&key<date).sort().pop();
  if (!previousDate) return undefined;
  const carriedBalance=cashflowCarriedBalance(state.stock,previousDate,date,settings.days[previousDate]);
  const createdAt=new Date(`${date}T04:00:00+08:00`).toISOString();
  const setting: CashflowDaySetting={
    balanceBase:carriedBalance,
    cashPaidBaseline:0,
    setAt:createdAt,
    setBy:'Automatic carry-over',
    adjustments:[{
      id:`cash_carry_${date}`,
      operation:'set',
      amount:carriedBalance,
      balanceAfter:carriedBalance,
      note:`Opening balance carried forward from ${previousDate}`,
      createdAt,
      createdBy:'System'
    }]
  };
  settings.days[date]=setting;
  await persistCashflowSettings(settings);
  return setting;
}

export function cashflowMovementTotals(
  totals: { cashPurchases: number },
  adjustments: Array<Pick<CashflowAdjustment, 'operation' | 'amount'>>,
  baseline?: CashflowMovementBaseline
): CashflowMovementBaseline {
  const round=(value:number)=>Math.round(value*100)/100;
  const grossCashIn=adjustments.filter(item=>item.operation==='add').reduce((sum,item)=>sum+Number(item.amount??0),0);
  const grossManualCashOut=adjustments.filter(item=>item.operation==='deduct').reduce((sum,item)=>sum+Number(item.amount??0),0);
  const grossCashOut=Number(totals.cashPurchases??0)+grossManualCashOut;
  return {
    cashIn:round(Math.max(grossCashIn-Number(baseline?.cashIn??0),0)),
    manualCashOut:round(Math.max(grossManualCashOut-Number(baseline?.manualCashOut??0),0)),
    cashOut:round(Math.max(grossCashOut-Number(baseline?.cashOut??0),0))
  };
}

export function cashflowMovementTotalsForRecords(
  records: LedgerRecord[],
  date: string,
  adjustments: Array<Pick<CashflowAdjustment, 'operation' | 'amount' | 'createdAt'>>,
  baseline?: CashflowMovementBaseline
): CashflowMovementBaseline {
  const resets=adjustments.filter(item=>item.operation==='reset'&&Number.isFinite(Date.parse(String(item.createdAt??''))));
  const latestReset=resets.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if(latestReset){
    const resetAt=Date.parse(latestReset.createdAt);
    const cashRecords=records.filter(record=>!isReversedPurchaseRecord(record)&&!record.sourceRefiningBatchId&&!record.inventorySplitFromId&&cashflowRecordDateKey(record)===date&&String(record.paymentMethod??'').toLowerCase()==='cash');
    const movementAdjustments=adjustments.filter(item=>item.operation==='add'||item.operation==='deduct');
    const allMovementsAreTimed=cashRecords.every(record=>Number.isFinite(Date.parse(String(record.recordedAt??''))))&&movementAdjustments.every(item=>Number.isFinite(Date.parse(String(item.createdAt??''))));
    if(allMovementsAreTimed){
      const round=(value:number)=>Math.round(value*100)/100;
      const cashPurchases=cashRecords.filter(record=>Date.parse(String(record.recordedAt))>resetAt).reduce((sum,record)=>sum+Number(record.payout??0),0);
      const cashIn=movementAdjustments.filter(item=>item.operation==='add'&&Date.parse(item.createdAt)>resetAt).reduce((sum,item)=>sum+Number(item.amount??0),0);
      const manualCashOut=movementAdjustments.filter(item=>item.operation==='deduct'&&Date.parse(item.createdAt)>resetAt).reduce((sum,item)=>sum+Number(item.amount??0),0);
      return {cashIn:round(cashIn),manualCashOut:round(manualCashOut),cashOut:round(cashPurchases+manualCashOut)};
    }
  }
  const cashPurchases=records.filter(record=>!isReversedPurchaseRecord(record)&&!record.sourceRefiningBatchId&&!record.inventorySplitFromId&&cashflowRecordDateKey(record)===date&&String(record.paymentMethod??'').toLowerCase()==='cash').reduce((sum,record)=>sum+Number(record.payout??0),0);
  return cashflowMovementTotals({cashPurchases},adjustments,baseline);
}

async function cashflowSnapshot(date: string) {
  const state = await loadState();
  const totals = cashflowPurchases(state, date);
  const sales = cashflowSales(state, date);
  const settings=await loadCashflowSettings();
  const setting = await carryForwardCashflowSetting(state,date,settings);
  const adjustments = setting?.adjustments ?? [];
  const movements=cashflowMovementTotalsForRecords(state.stock,date,adjustments,setting?.movementBaseline);
  const cashPurchasesAfterSetting=setting?cashPurchasesSinceSetting(state.stock,date,setting):0;
  const cashOnHand = setting ? cashflowBalanceForSetting(state,date,setting) : null;
  return {
    date,
    ...totals, sales: sales.sales, cashSales: sales.cashSales, transactions: [...totals.transactions, ...sales.transactions],
    configured: Boolean(setting),
    cashOnHand,
    // Liquidation proceeds are not part of the physical cashflow ledger.
    // Only Admin-added cash is treated as cash in.
    cashIn: movements.cashIn,
    cashOut: movements.cashOut,
    manualCashOut: movements.manualCashOut,
    netCashflow: Math.round((movements.cashIn - movements.cashOut) * 100) / 100,
    balanceBase: setting?.balanceBase ?? null,
    cashPurchasesAfterSetting,
    setAt: setting?.setAt ?? '',
    setBy: setting?.setBy ?? '',
    adjustments: adjustments.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  };
}

class LedgerRevisionConflict extends Error {}
export function assertPricingRevision(expected: number, current: number): void {
  if(!Number.isInteger(expected)||expected!==current)throw new LedgerRevisionConflict('The ledger changed in another session. Refresh and try again.');
}

async function currentLedgerRevision(): Promise<number> {
  const row = await dbGet<{ value: string }>("SELECT value FROM settings WHERE key = 'ledger_revision'");
  return Number(row?.value ?? 0);
}

export function validateLedgerIntegrity(state: LedgerState): void {
  const stockIds = new Set(state.stock.map(record => record.id));
  const stockById = new Map(state.stock.map(record => [record.id, record]));
  if (stockIds.size !== state.stock.length) throw new Error('Inventory contains duplicate record IDs');
  // Older versions stored source rows as `Pooled`. They are historical records,
  // so keep accepting them instead of blocking every unrelated ledger update.
  const inventoryStatuses=new Set(['Available','For Liquidation','For Refining','On Hold','Liquidated','Refined','Sold','Pooled','Reversed']);
  for (const item of state.stock) {
    if (!inventoryStatuses.has(String(item.status??''))) throw new Error(`Inventory item ${item.id} has an invalid status`);
  }
  const poolIds=new Set<string>();
  const pooledItemIds=new Set<string>();
  for(const pool of state.inventoryPools){
    if(!pool.id||poolIds.has(pool.id)) throw new Error('Inventory pools contain a missing or duplicate ID');
    poolIds.add(pool.id);
    const itemIds=Array.isArray(pool.itemIds)?pool.itemIds.map(String):[];
    if(itemIds.length<1||new Set(itemIds).size!==itemIds.length) throw new Error(`Inventory pool ${pool.id} must contain at least one unique item`);
    const items=itemIds.map(id=>stockById.get(id));
    if(items.some(item=>!item)) throw new Error(`Inventory pool ${pool.id} references a missing inventory item`);
    const metals=new Set(items.map(item=>String(item!.metal??''))),grades=new Set(items.map(item=>String(item!.karat??'')));
    const expectedMetal=metals.size===1?Array.from(metals)[0]:'Mixed';
    const expectedKarat=metals.size===1&&grades.size===1?Array.from(grades)[0]:'Mixed';
    if(String(pool.metal??'')!==expectedMetal||String(pool.karat??'')!==expectedKarat) throw new Error(`Inventory pool ${pool.id} has an invalid composition label`);
    const legacyPool=items.every(item=>item!.status==='Pooled'&&!item!.inventoryPoolId&&Number(item!.currentWeight||0)<=0);
    if(legacyPool) continue;
    for(const item of items){
      if(pooledItemIds.has(item!.id)||item!.inventoryPoolId!==pool.id) throw new Error(`Inventory item ${item!.id} has an invalid pool link`);
      pooledItemIds.add(item!.id);
    }
    const remainingWeight=Math.round(items.reduce((sum,item)=>sum+Number(item!.currentWeight||0),0)*100)/100;
    const remainingCost=Math.round(items.reduce((sum,item)=>sum+Number(item!.cost||0),0)*100)/100;
    const originalWeight=Number(pool.originalWeight||0),originalCost=Number(pool.originalCost||0),weightAdjustment=Math.max(0,Number(pool.weightAdjustment||0));
    if(originalWeight<=0||originalCost<0||remainingWeight>originalWeight+weightAdjustment+0.005||remainingCost>originalCost+0.01) throw new Error(`Inventory pool ${pool.id} has invalid totals`);
    const expectedStatus=remainingWeight<=0?'FULLY LIQUIDATED':pool.onHold===true?'ON HOLD':remainingWeight<originalWeight+weightAdjustment-0.005?'PARTIALLY LIQUIDATED':'ACTIVE';
    if(String(pool.status??'')!==expectedStatus||Math.abs(Number(pool.remainingWeight)-remainingWeight)>.005||Math.abs(Number(pool.remainingCost)-remainingCost)>.01) throw new Error(`Inventory pool ${pool.id} has an invalid status or remaining balance`);
  }
  for(const item of state.stock){
    if(item.inventoryPoolId&&!poolIds.has(String(item.inventoryPoolId))) throw new Error(`Inventory item ${item.id} references a missing pool`);
  }
  const consumedBy = new Map<string, string>();
  const claimInventory = (itemId: string, owner: string) => {
    if (!stockIds.has(itemId)) throw new Error(`${owner} references a missing inventory item`);
    const existing = consumedBy.get(itemId);
    if (existing) throw new Error(`Inventory item ${itemId} is already assigned to ${existing}`);
    consumedBy.set(itemId, owner);
  };
  for (const liquidation of state.liquidations) {
    const lines = Array.isArray(liquidation.lines) ? liquidation.lines as LedgerRecord[] : [];
    for (const line of lines) {
      if (line.pooledAllocation === true) {
        if (!stockIds.has(String(line.itemId ?? ''))) throw new Error(`liquidation ${liquidation.id} references a missing inventory item`);
        if (liquidation.poolId) {
          const pool=state.inventoryPools.find(item=>item.id===liquidation.poolId);
          // A completed pooled allocation is a historical trace. Pool merges and
          // later returns can legitimately remove its source item from the
          // pool's current itemIds list, so validate the pool identity but do
          // not require the old line item to remain a current pool member.
          if(!pool) throw new Error(`liquidation ${liquidation.id} references a missing inventory pool`);
        }
      } else claimInventory(String(line.itemId ?? ''), `liquidation ${liquidation.id}`);
    }
    if(liquidation.poolId&&!poolIds.has(String(liquidation.poolId))) throw new Error(`liquidation ${liquidation.id} references a missing inventory pool`);
  }
  const openRefiningItemIds = new Set<string>();
  for (const batch of state.refiningBatches) {
    const itemIds = Array.isArray(batch.itemIds) ? batch.itemIds.map(String) : [];
    if (!batch.id || !itemIds.length) throw new Error(`Refining batch ${batch.id || '(unknown)'} has no items`);
    const isOpen = String(batch.status ?? 'Completed') === 'Open';
    for (const itemId of itemIds) {
      const item = stockById.get(itemId);
      if (!item) throw new Error(`Refining batch ${batch.id} references a missing inventory item`);
      if (isOpen) {
        if (openRefiningItemIds.has(itemId) || consumedBy.has(itemId)) throw new Error(`Inventory item ${itemId} is already assigned to another transaction`);
        if (item.status !== 'For Refining' || item.refiningBatchId !== batch.id || Number(item.currentWeight) <= 0) {
          throw new Error(`Inventory item ${itemId} is not linked to refining batch ${batch.id}`);
        }
        openRefiningItemIds.add(itemId);
      } else {
        claimInventory(itemId, `refining batch ${batch.id}`);
      }
    }
    if (isOpen && batch.outputItemId) throw new Error(`Open refining batch ${batch.id} cannot have an output item`);
    if (batch.outputItemId && !stockIds.has(String(batch.outputItemId))) {
      throw new Error(`Refining batch ${batch.id} references a missing output inventory item`);
    }
  }
  const retailAllocatedWeight=new Map<string,number>();
  for (const sale of state.retailSales) {
    if(!sale.itemId) continue;
    const itemId=String(sale.itemId);
    if(sale.inventoryAllocation===true){
      const item=stockById.get(itemId),weight=Number(sale.weight),cost=Number(sale.cost);
      if(!item||weight<=0||cost<0) throw new Error(`retail sale ${sale.id} has an invalid inventory allocation`);
      retailAllocatedWeight.set(itemId,(retailAllocatedWeight.get(itemId)||0)+weight);
    } else claimInventory(itemId, `retail sale ${sale.id}`);
  }
  for(const [itemId,soldWeight] of retailAllocatedWeight){
    const item=stockById.get(itemId)!;
    const effectiveWeight=Number(item.netWeight||0)+Math.max(0,Number(item.inventoryWeightAdjustment||0));
    if(Number(item.currentWeight||0)+soldWeight>effectiveWeight+0.005) throw new Error(`Retail allocations for inventory item ${itemId} exceed its available weight`);
  }
  const pendingItemIds=new Set<string>();
  for (const batch of state.liquidationBatches) {
    if (!batch.id || !String(batch.name??'').trim() || !String(batch.buyer??'').trim()) throw new Error('Liquidation batch name and buyer are required');
    const lines=Array.isArray(batch.lines)?batch.lines as LedgerRecord[]:[];
    if (!lines.length) throw new Error(`Liquidation batch ${batch.id} has no items`);
    const metals=new Set<string>();
    for (const line of lines) {
      const itemId=String(line.itemId??'');
      const item=stockById.get(itemId);
      if (!item) throw new Error(`Liquidation batch ${batch.id} references a missing inventory item`);
      if (!['Available','For Refining','On Hold'].includes(String(line.previousStatus??''))) throw new Error(`Liquidation batch ${batch.id} has an invalid previous status`);
      if (line.pooledAllocation === true) {
        const effectiveWeight=Number(item.netWeight)+Math.max(0,Number(item.inventoryWeightAdjustment||0));
        if (Number(line.weight)<=0 || Number(line.cost)<0 || Number(item.currentWeight)+Number(line.weight)>effectiveWeight+0.005) {
          throw new Error(`Liquidation batch ${batch.id} has invalid pooled allocation totals`);
        }
      } else {
        if (pendingItemIds.has(itemId)) throw new Error(`Inventory item ${itemId} belongs to more than one open liquidation batch`);
        if (consumedBy.has(itemId)) throw new Error(`Inventory item ${itemId} is already used by a completed transaction`);
        if (item.status!=='For Liquidation' || item.liquidationBatchId!==batch.id) throw new Error(`Inventory item ${itemId} is not linked to liquidation batch ${batch.id}`);
        if (Number(item.currentWeight)<=0 || Number(line.weight)<=0 || Number(line.cost)<0 ||
            Math.abs(Number(item.currentWeight)-Number(line.weight))>.005 || Math.abs(Number(item.cost)-Number(line.cost))>.01) {
          throw new Error(`Liquidation batch ${batch.id} has invalid item totals`);
        }
        pendingItemIds.add(itemId);
      }
      metals.add(String(item.metal??''));
    }
    const expectedMetal=metals.size===1?Array.from(metals)[0]:'Mixed';
    if (!metals.size || String(batch.metal??'')!==expectedMetal) throw new Error(`Liquidation batch ${batch.id} has an invalid metal label`);
  }
  for (const item of state.stock) {
    const pending=pendingItemIds.has(item.id);
    if (item.status==='For Liquidation'&&!pending) throw new Error(`Inventory item ${item.id} is missing its liquidation batch`);
    if (item.status!=='For Liquidation'&&item.liquidationBatchId) throw new Error(`Inventory item ${item.id} has a stale liquidation batch link`);
    if (item.refiningBatchId && !openRefiningItemIds.has(item.id)) throw new Error(`Inventory item ${item.id} has a stale refining batch link`);
  }
}

async function saveState(state: LedgerState): Promise<void> {
  removeInventoryLocationFields(state.stock);
  validateLedgerIntegrity(state);
  const storedRows=await readLedgerRows();
  const currentRevision=Number(storedRows.find(row=>row.store==='settings'&&row.id==='ledger_revision')?.data??0);
  if (!Number.isInteger(state._revision) || state._revision !== currentRevision) {
    throw new LedgerRevisionConflict('The ledger changed in another session. Refresh and try again.');
  }
  const nextRevision=currentRevision+1;
  const currentPricingRow=storedRows.find(row=>row.store==='settings'&&row.id==='pricing');
  if (state.pricing) state.pricing = isolatedPricingUpdate(currentPricingRow ? JSON.parse(currentPricingRow.data) : null, state.pricing, 'internal');
  const statements=ledgerDeltaStatements(state,storedRows);
  statements.push({
    sql: "INSERT INTO settings (key, value) VALUES ('pricing', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    args: [JSON.stringify(state.pricing)]
  });
  // Every mutation checks the revision inside the same write transaction.
  // A concurrent save cannot apply a stale delta after the snapshot was read.
  const guarded=statements.map(statement=>({
    sql:statement.sql.startsWith('DELETE ')
      ?statement.sql+" AND (SELECT CAST(value AS INTEGER) FROM settings WHERE key='ledger_revision') = ?"
      :statement.sql.replace('VALUES (?, ?)',"SELECT ?, ? WHERE (SELECT CAST(value AS INTEGER) FROM settings WHERE key='ledger_revision') = ?")
        .replace("VALUES ('pricing', ?)","SELECT 'pricing', ? WHERE (SELECT CAST(value AS INTEGER) FROM settings WHERE key='ledger_revision') = ?"),
    args:[...(statement.args??[]),currentRevision]
  }));
  guarded.push({sql:"UPDATE settings SET value = ? WHERE key = 'ledger_revision' AND CAST(value AS INTEGER) = ?",args:[String(nextRevision),currentRevision]});
  const changes=await dbBatch(guarded);
  if(changes.at(-1)!==1)throw new LedgerRevisionConflict('The ledger changed in another session. Refresh and try again.');
  state._revision=nextRevision;
}

async function savePricingState(pricing: PricingSettings, pricingHistory?: LedgerRecord[], expectedRevision?: number): Promise<number> {
  const currentRevision=await currentLedgerRevision();
  const guardedRevision=expectedRevision??currentRevision;
  assertPricingRevision(guardedRevision,currentRevision);
  const nextRevision=currentRevision+1;
  const statements: SqlStatement[] = [];
  if (pricingHistory) {
    statements.push({ sql: "DELETE FROM pricing_history WHERE (SELECT CAST(value AS INTEGER) FROM settings WHERE key='ledger_revision') = ?", args:[guardedRevision] });
    for (const record of pricingHistory) {
      if (!record.id) throw new Error('Pricing history contains a record without an id');
      statements.push({
        sql: "INSERT INTO pricing_history (id, data) SELECT ?, ? WHERE (SELECT CAST(value AS INTEGER) FROM settings WHERE key='ledger_revision') = ?",
        args: [record.id, JSON.stringify(record),guardedRevision]
      });
    }
  }
  statements.push(
    {
      sql: "INSERT INTO settings (key, value) SELECT 'pricing', ? WHERE (SELECT CAST(value AS INTEGER) FROM settings WHERE key='ledger_revision') = ? ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      args: [JSON.stringify(pricing),guardedRevision]
    },
    {
      sql: "UPDATE settings SET value = ? WHERE key = 'ledger_revision' AND CAST(value AS INTEGER) = ?",
      args: [String(nextRevision),guardedRevision]
    }
  );
  const changes=await dbBatch(statements);
  if(changes.at(-1)!==1)throw new LedgerRevisionConflict('The ledger changed in another session. Refresh and try again.');
  return nextRevision;
}

export function staffEditablePricing(currentPricing: PricingSettings, candidatePricing: PricingSettings): PricingSettings {
  const current = JSON.parse(JSON.stringify(currentPricing)) as Record<string, any>;
  const candidate = JSON.parse(JSON.stringify(candidatePricing)) as Record<string, any>;
  if (current.staffRateEditingUnlocked !== true) throw new Error('Daily buying rates are locked by an administrator');
  const metals = ['gold', 'silver', 'platinum'];
  const permittedBaseRates = new Set(['Gold', 'Silver', 'Platinum', 'Silver925']);
  const candidateFormula = candidate.dailyFormula ?? { effectiveDate: '', baseRates: {} };
  const candidateBaseRates = candidateFormula.baseRates ?? {};
  const candidateScrapboardRates = candidate.scrapboardRates ?? {};
  const candidateBulkRates = candidate.scrapboardBulkRates ?? candidate.scrapboardRates ?? {};
  const permittedScrapboardRates=new Set(Object.keys(current.scrapboardRates??{}));
  for(const rates of [candidateScrapboardRates,candidateBulkRates]){
    if (Object.keys(rates).length !== permittedScrapboardRates.size ||
        Object.entries(rates).some(([key,value]) => !permittedScrapboardRates.has(key) || !Number.isFinite(Number(value)) || Number(value) <= 0)) {
      throw new Error('Invalid scrapboard daily buying rate');
    }
  }
  if (typeof candidateFormula.effectiveDate !== 'string' || !candidateFormula.effectiveDate ||
      Object.entries(candidateBaseRates).some(([metal, value]) => !permittedBaseRates.has(metal) || !Number.isFinite(Number(value)) || Number(value) <= 0)) {
    throw new Error('Invalid staff daily buying rate');
  }
  const immutableCandidate = JSON.parse(JSON.stringify(candidate)) as Record<string, any>;
  const immutableCurrent = JSON.parse(JSON.stringify(current)) as Record<string, any>;
  delete immutableCandidate.dailyFormula; delete immutableCurrent.dailyFormula;
  delete immutableCandidate.scrapboardRates; delete immutableCurrent.scrapboardRates;
  delete immutableCandidate.scrapboardBulkRates; delete immutableCurrent.scrapboardBulkRates;
  delete immutableCandidate.effectiveDate; delete immutableCurrent.effectiveDate;
  for(const key of ['scrapboardCategorySettings','scrapboardItemSettings'] as const){
    immutableCandidate[key]=pricingCatalogSettings(candidate as PricingSettings,key);
    immutableCurrent[key]=pricingCatalogSettings(current as PricingSettings,key);
  }
  for (const metal of metals) {
    immutableCandidate[metal] = immutableCandidate[metal] ?? {};
    immutableCurrent[metal] = immutableCurrent[metal] ?? {};
    delete immutableCandidate[metal].overrides;
    delete immutableCurrent[metal].overrides;
  }
  if (JSON.stringify(immutableCandidate) !== JSON.stringify(immutableCurrent)) {
    throw new Error('Staff may only edit daily buying rates');
  }
  const next = JSON.parse(JSON.stringify(current)) as Record<string, any>;
  next.dailyFormula = { effectiveDate: candidateFormula.effectiveDate, baseRates: candidateBaseRates };
  next.scrapboardRates = Object.fromEntries(Object.entries(candidateScrapboardRates).map(([key,value])=>[key,Number(value)]));
  next.scrapboardBulkRates = Object.fromEntries(Object.entries(candidateBulkRates).map(([key,value])=>[key,Number(value)]));
  next.effectiveDate = String(candidate.effectiveDate||candidateFormula.effectiveDate);
  for (const metal of metals) next[metal].overrides = candidate[metal]?.overrides ?? {};
  return next as PricingSettings;
}

function serveFile(response: ServerResponse, filename: string, contentType: string): void {
  const filepath = path.join(publicDirectory, filename);
  if (!fs.existsSync(filepath)) return sendJson(response, 404, { error: 'File not found' });
  response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  fs.createReadStream(filepath).pipe(response);
}

function readRawBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[]=[];
    let size=0;
    request.on('data',(chunk: Buffer)=>{
      size+=chunk.length;
      if(size>10_000_000){ reject(new Error('Request is too large')); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end',()=>resolve(Buffer.concat(chunks)));
    request.on('error',reject);
  });
}

async function proxyApiRequest(request: IncomingMessage,response: ServerResponse,url: URL): Promise<void> {
  const headers=new Headers();
  for(const [name,value] of Object.entries(request.headers)){
    if(!value||['host','connection','content-length'].includes(name.toLowerCase())) continue;
    headers.set(name,Array.isArray(value)?value.join(', '):value);
  }
  const method=request.method||'GET';
  const body=method==='GET'||method==='HEAD'?undefined:await readRawBody(request);
  const upstreamResponse=await fetch(`${upstreamApiUrl}${url.pathname}${url.search}`,{
    method,headers,body,redirect:'manual'
  });
  const responseHeaders:Record<string,string|string[]>={};
  upstreamResponse.headers.forEach((value,name)=>{
    if(!['connection','content-encoding','content-length','transfer-encoding','set-cookie'].includes(name.toLowerCase())) responseHeaders[name]=value;
  });
  const cookies=typeof upstreamResponse.headers.getSetCookie==='function'
    ? upstreamResponse.headers.getSetCookie()
    : (upstreamResponse.headers.get('set-cookie')?[upstreamResponse.headers.get('set-cookie')!]:[]);
  if(cookies.length) responseHeaders['set-cookie']=cookies.map(cookie=>cookie.replace(/;\s*Secure/gi,'').replace(/;\s*Domain=[^;]+/gi,''));
  response.writeHead(upstreamResponse.status,responseHeaders);
  response.end(Buffer.from(await upstreamResponse.arrayBuffer()));
}

export async function requestHandler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? `${host}:${port}`}`);
  try {
    if (url.pathname === '/api/market') return sendJson(response, 410, { error: 'Internet pricing is disabled. Enter buying rates manually in Daily Rate Setup.' });
    if(usesUpstream&&url.pathname.startsWith('/api/')) return await proxyApiRequest(request,response,url);
    await databaseReady;
    if (request.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(response, 200, { ok: true, database: usesTurso ? 'turso' : databaseFile, persistent: usesTurso || !isVercel });
    }
    if (request.method === 'POST' && url.pathname === '/api/login') {
      const body = await readJsonBody(request) as Record<string, unknown>;
      const username = String(body.username ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      const row = await dbGet<{
          id: string; username: string; display_name: string; role: UserRole;
          password_hash: string; salt: string; active: number; permissions: string;
        }>(`SELECT id, username, display_name, role, password_hash, salt, active, permissions
        FROM users WHERE username = ?`, [username]);
      const suppliedHash = row ? passwordDigest(password, row.salt) : passwordDigest(password, 'invalid-login-salt');
      const valid = Boolean(row?.active &&
        timingSafeEqual(Buffer.from(suppliedHash, 'hex'), Buffer.from(row.password_hash, 'hex')));
      if (!valid || !row) return sendJson(response, 401, { error: 'Invalid username or password' });
      const permissions=JSON.parse(row.permissions || '[]');
      const user: AuthUser = { id: row.id, username: row.username, displayName: row.display_name, role: row.role, permissions: row.role==='staff'?[...new Set([...DEFAULT_STAFF_PERMISSIONS,...permissions])]:[] };
      const token = signSession(user.id, Date.now() + sessionLifetimeMs);
      const secure = isVercel ? '; Secure' : '';
      const state=url.searchParams.get('includeState')==='1'?await publicStateFor(user):undefined;
      return sendJson(response, 200, { user, state }, { 'Set-Cookie': `zpp_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
    }
    if (request.method === 'POST' && url.pathname === '/api/logout') {
      const secure = isVercel ? '; Secure' : '';
      return sendJson(response, 200, { ok: true }, { 'Set-Cookie': `zpp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` });
    }
    if (request.method === 'GET' && url.pathname === '/api/session') {
      const user = await sessionUser(request);
      const state=user&&url.searchParams.get('includeState')==='1'?await publicStateFor(user):undefined;
      return sendJson(response, 200, user ? { authenticated: true, user, state } : { authenticated: false });
    }
    const user = await sessionUser(request);
    if (url.pathname.startsWith('/api/') && !user) return sendJson(response, 401, { error: 'Sign in required' });
    if (request.method === 'GET' && url.pathname === '/api/state') return sendJson(response, 200, await publicStateFor(user!));
    if (request.method === 'GET' && url.pathname === '/api/cashflow') {
      const date = url.searchParams.get('date') || manilaCashflowDateKey();
      if (!validDateKey(date)) return sendJson(response, 400, { error: 'Invalid cashflow date' });
      return sendJson(response, 200, await cashflowSnapshot(date));
    }
    if (request.method === 'PUT' && url.pathname === '/api/cashflow') {
      if (user!.role !== 'admin') return sendJson(response, 403, { error: 'Administrator access required' });
      const body = await readJsonBody(request) as Record<string, unknown>;
      const date = String(body.date ?? manilaCashflowDateKey());
      const operation = String(body.operation ?? 'set') as CashflowAdjustment['operation'];
      const amount = Number(body.amount ?? body.balance);
      const note = String(body.note ?? '').trim();
      if (!validDateKey(date)) return sendJson(response, 400, { error: 'Invalid cashflow date' });
      if (!['set', 'add', 'deduct', 'reset'].includes(operation)) return sendJson(response, 400, { error: 'Invalid cash adjustment type' });
      if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000_000) {
        return sendJson(response, 400, { error: 'Enter a valid non-negative cash amount' });
      }
      if (note.length > 500) return sendJson(response, 400, { error: 'Cashflow notes must be 500 characters or fewer' });
      const state = await loadState();
      const totals = cashflowPurchases(state, date);
      const settings = await loadCashflowSettings();
      const previous = await carryForwardCashflowSetting(state,date,settings);
      if (!previous && operation !== 'set' && operation !== 'add') return sendJson(response, 400, { error: 'Set the cash on hand before deducting cash' });
      const currentBalance = previous ? cashflowBalanceForSetting(state,date,previous) : 0;
      if (operation === 'reset') {
        if (!previous) return sendJson(response, 400, { error: 'Set the cash on hand before resetting IN and OUT' });
        const createdAt=new Date().toISOString();
        const grossMovements=cashflowMovementTotals(totals,previous.adjustments??[]);
        const adjustment:CashflowAdjustment={
          id:`cash_${randomBytes(8).toString('hex')}`,
          operation:'reset',amount:0,balanceAfter:currentBalance,
          note:note||'IN and OUT counters reset',createdAt,createdBy:user!.displayName
        };
        settings.days[date]={
          ...previous,
          movementBaseline:grossMovements,
          adjustments:[...(previous.adjustments??[]),adjustment]
        };
        await persistCashflowSettings(settings);
        return sendJson(response, 200, await cashflowSnapshot(date));
      }
      const nextBalance = operation === 'set' ? amount : operation === 'add' ? currentBalance + amount : currentBalance - amount;
      if (nextBalance < 0) return sendJson(response, 400, { error: 'The deduction is greater than the current cash on hand' });
      const createdAt = new Date().toISOString();
      const adjustment: CashflowAdjustment = {
        id: `cash_${randomBytes(8).toString('hex')}`,
        operation,
        amount: Math.round(amount * 100) / 100,
        balanceAfter: Math.round(nextBalance * 100) / 100,
        note,
        createdAt,
        createdBy: user!.displayName
      };
      settings.days[date] = {
        balanceBase: adjustment.balanceAfter,
        cashPaidBaseline: totals.cashPurchases,
        setAt: createdAt,
        setBy: user!.displayName,
        movementBaseline: previous?.movementBaseline,
        adjustments: [...(previous?.adjustments ?? []), adjustment]
      };
      await persistCashflowSettings(settings);
      return sendJson(response, 200, await cashflowSnapshot(date));
    }
    if (request.method === 'GET' && url.pathname === '/api/pricing') {
      const state = await loadState();
      return sendJson(response, 200, { pricing: state.pricing, revision: state._revision });
    }
    if (request.method === 'PUT' && url.pathname === '/api/pricing') {
      const body = await readJsonBody(request) as Record<string, unknown>;
      const pricing = body.pricing;
      const pricingHistory = body.pricingHistory;
      if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) {
        return sendJson(response, 400, { error: 'Invalid pricing settings' });
      }
      if (pricingHistory !== undefined && (!Array.isArray(pricingHistory) || pricingHistory.some(record => !record || typeof record !== 'object'))) {
        return sendJson(response, 400, { error: 'Invalid pricing history' });
      }
      if (user!.role !== 'admin' && pricingHistory !== undefined) return sendJson(response, 403, { error: 'Only administrators can save rate-sheet history' });
      const current = await loadState();
      const scope = body.scope ?? 'internal';
      if (scope !== 'internal' && scope !== 'public' && scope !== 'catalog' && scope !== 'catalog-management') return sendJson(response, 400, { error: 'Invalid pricing scope' });
      if (scope === 'public') {
        if (user!.role !== 'admin') return sendJson(response, 403, { error: 'Only administrators can edit public daily rates' });
        if (!validatePublicDailyRates((pricing as PricingSettings).publicDailyRates)) return sendJson(response, 400, { error: 'Invalid public daily rates' });
        if (pricingHistory !== undefined) return sendJson(response, 400, { error: 'Public rates cannot change internal rate history' });
      }
      if((scope==='catalog'||scope==='catalog-management')&&user!.role!=='admin')return sendJson(response,403,{error:'Only administrators can manage categories or items'});
      const expectedRevision=Number(body.revision);
      assertPricingRevision(expectedRevision,Number(current._revision||0));
      const candidatePricing = migrateLegacyCatalogPricing(isolatedPricingUpdate(current.pricing, pricing as PricingSettings, scope));
      if(scope==='catalog'||scope==='catalog-management')validateCatalogManagementCandidate(current as unknown as Record<string,any>,candidatePricing);
      const nextPricing = user!.role === 'admin'
        ? candidatePricing
        : staffEditablePricing(current.pricing as PricingSettings, candidatePricing);
      const revision = await savePricingState(nextPricing, user!.role === 'admin' ? pricingHistory as LedgerRecord[] | undefined : undefined,expectedRevision);
      return sendJson(response, 200, { ok: true, revision });
    }
    if (request.method === 'GET' && url.pathname === '/api/buying-draft') {
      const row = await dbGet<{ value: string }>('SELECT value FROM settings WHERE key = ?', [buyingDraftKey(user!)]);
      if (!row) return sendJson(response, 200, { items: [], form: {} });
      try { return sendJson(response, 200, JSON.parse(row.value)); }
      catch { return sendJson(response, 200, { items: [], form: {} }); }
    }
    if (request.method === 'PUT' && url.pathname === '/api/buying-draft') {
      const body = await readJsonBody(request) as Record<string, unknown>;
      const items = Array.isArray(body.items) ? body.items : [];
      const form = body.form && typeof body.form === 'object' && !Array.isArray(body.form) ? body.form : {};
      if (items.length > 100 || items.some(item => !item || typeof item !== 'object')) {
        return sendJson(response, 400, { error: 'Invalid buying draft' });
      }
      const savedDate = manilaDateKey();
      await dbRun("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [buyingDraftKey(user!), JSON.stringify({ items, form, savedDate })]);
      return sendJson(response, 200, { ok: true, savedDate });
    }
    if (request.method === 'DELETE' && url.pathname === '/api/buying-draft') {
      await dbRun('DELETE FROM settings WHERE key = ?', [buyingDraftKey(user!)]);
      return sendJson(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/admin/verify') {
      const body = await readJsonBody(request) as Record<string, unknown>;
      const username = String(body.username ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      const row = await dbGet<{
          id: string; username: string; display_name: string; role: UserRole;
          password_hash: string; salt: string; active: number;
        }>(`SELECT id, username, display_name, role, password_hash, salt, active
        FROM users WHERE username = ?`, [username]);
      const suppliedHash = row ? passwordDigest(password, row.salt) : passwordDigest(password, 'invalid-admin-verification-salt');
      const valid = Boolean(row?.active && row.role === 'admin' &&
        timingSafeEqual(Buffer.from(suppliedHash, 'hex'), Buffer.from(row.password_hash, 'hex')));
      if (!valid || !row) return sendJson(response, 401, { error: 'Invalid administrator username or password' });
      return sendJson(response, 200, { verified: true, admin: { id: row.id, username: row.username, displayName: row.display_name } });
    }
    if (request.method === 'PUT' && url.pathname === '/api/state') {
      const body = await readJsonBody(request);
      if (!isLedgerState(body)) return sendJson(response, 400, { error: 'Invalid ledger state' });
      if (user!.role === 'admin') {
        try { await saveState(body); }
        catch (error) {
          if (error instanceof LedgerRevisionConflict) return sendJson(response, 409, { error: error.message });
          throw error;
        }
      }
      else {
        try { await saveStaffAdditions(body, user!); }
        catch (error) { return sendJson(response, 403, { error: error instanceof Error ? error.message : 'Staff action is not permitted' }); }
      }
      return sendJson(response, 200, { ok: true, revision: body._revision });
    }
    if (request.method === 'GET' && url.pathname === '/api/users') {
      if (user!.role !== 'admin') return sendJson(response, 403, { error: 'Administrator access required' });
      const users = await dbAll<{ id: string; username: string; displayName: string; role: UserRole; active: number; permissions: string; createdAt: string }>(`SELECT id, username, display_name AS displayName, role, active, permissions, created_at AS createdAt
        FROM users ORDER BY role, display_name`);
      return sendJson(response, 200, { users: users.map(user => ({ ...user, permissions: JSON.parse(String(user.permissions || '[]')) })) });
    }
    if (request.method === 'POST' && url.pathname === '/api/users') {
      if (user!.role !== 'admin') return sendJson(response, 403, { error: 'Administrator access required' });
      const body = await readJsonBody(request) as Record<string, unknown>;
      const username = String(body.username ?? '').trim().toLowerCase();
      const displayName = String(body.displayName ?? '').trim();
      const password = String(body.password ?? '');
      const role = String(body.role ?? 'staff') as UserRole;
      const permissions = Array.isArray(body.permissions) ? body.permissions.map(String).filter(Boolean) : DEFAULT_STAFF_PERMISSIONS;
      if (!/^[a-z0-9._-]{3,40}$/.test(username)) return sendJson(response, 400, { error: 'Username must be 3–40 letters, numbers, dots, dashes, or underscores' });
      if (!displayName) return sendJson(response, 400, { error: 'Display name is required' });
      if (password.length < 8) return sendJson(response, 400, { error: 'Password must be at least 8 characters' });
      if (!['admin', 'staff'].includes(role)) return sendJson(response, 400, { error: 'Role must be Admin or Staff' });
      try {
        const created = await createUser(username, displayName, role, password, undefined, permissions);
        return sendJson(response, 201, { user: created });
      } catch (error) {
        if (String(error).includes('UNIQUE')) return sendJson(response, 409, { error: 'Username already exists' });
        throw error;
      }
    }
    const userEditMatch = url.pathname.match(/^\/api\/users\/([^/]+)$/);
    if (request.method === 'PATCH' && userEditMatch) {
      if (user!.role !== 'admin') return sendJson(response, 403, { error: 'Administrator access required' });
      const targetId = decodeURIComponent(userEditMatch[1]);
      const target = await dbGet<{
          id: string; username: string; displayName: string; role: UserRole; active: number; permissions: string; createdAt: string;
        }>(`SELECT id, username, display_name AS displayName, role, active, created_at AS createdAt
        , permissions FROM users WHERE id = ?`, [targetId]);
      if (!target) return sendJson(response, 404, { error: 'Account not found' });
      const body = await readJsonBody(request) as Record<string, unknown>;
      const displayName = String(body.displayName ?? '').trim();
      const role = String(body.role ?? '') as UserRole;
      const active = body.active === true ? 1 : body.active === false ? 0 : -1;
      const password = String(body.password ?? '');
      const permissions = Array.isArray(body.permissions) ? [...new Set(body.permissions.map(String).filter(Boolean))] : JSON.parse(target.permissions || '[]');
      if (!displayName) return sendJson(response, 400, { error: 'Display name is required' });
      if (!['admin', 'staff'].includes(role)) return sendJson(response, 400, { error: 'Role must be Admin or Staff' });
      if (active < 0) return sendJson(response, 400, { error: 'Account status is required' });
      if (password && password.length < 8) return sendJson(response, 400, { error: 'New password must be at least 8 characters' });
      if (target.id === user!.id && (role !== 'admin' || !active)) {
        return sendJson(response, 400, { error: 'You cannot demote or disable the account currently signed in' });
      }
      if (target.role === 'admin' && target.active && (role !== 'admin' || !active)) {
        const activeAdminCount = Number((await dbGet<{ count: number }>("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1"))?.count ?? 0);
        if (activeAdminCount <= 1) return sendJson(response, 400, { error: 'At least one active administrator is required' });
      }
      if (password) {
        const salt = randomBytes(16).toString('hex');
          await dbRun('UPDATE users SET display_name = ?, role = ?, active = ?, permissions = ?, password_hash = ?, salt = ? WHERE id = ?',
          [displayName, role, active, JSON.stringify(role === 'admin' ? [] : permissions), passwordDigest(password, salt), salt, targetId]);
      } else {
        await dbRun('UPDATE users SET display_name = ?, role = ?, active = ?, permissions = ? WHERE id = ?', [displayName, role, active, JSON.stringify(role === 'admin' ? [] : permissions), targetId]);
      }
      return sendJson(response, 200, { user: { id: target.id, username: target.username, displayName, role, active: Boolean(active), permissions: role === 'admin' ? [] : permissions, createdAt: target.createdAt } });
    }
    if (request.method === 'DELETE' && userEditMatch) {
      if (user!.role !== 'admin') return sendJson(response, 403, { error: 'Administrator access required' });
      const targetId = decodeURIComponent(userEditMatch[1]);
      const target = await dbGet<{
        id: string; username: string; role: UserRole; active: number;
      }>('SELECT id, username, role, active FROM users WHERE id = ?', [targetId]);
      if (!target) return sendJson(response, 404, { error: 'Account not found' });
      if (target.id === user!.id) return sendJson(response, 400, { error: 'You cannot delete the account currently signed in' });
      if (target.role === 'admin' && target.active) {
        const activeAdminCount = Number((await dbGet<{ count: number }>("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1"))?.count ?? 0);
        if (activeAdminCount <= 1) return sendJson(response, 400, { error: 'At least one active administrator is required' });
      }
      await dbRun('DELETE FROM users WHERE id = ?', [targetId]);
      return sendJson(response, 200, { ok: true, deletedUser: target.username });
    }
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return serveFile(response, 'index.html', 'text/html; charset=utf-8');
    if (request.method === 'GET' && url.pathname === '/app.js') return serveFile(response, 'app.js', 'text/javascript; charset=utf-8');
    if (request.method === 'GET' && url.pathname === '/receipt-print.html') return serveFile(response, 'receipt-print.html', 'text/html; charset=utf-8');
    if (request.method === 'GET' && url.pathname === '/receipt-print.js') return serveFile(response, 'receipt-print.js', 'text/javascript; charset=utf-8');
    return sendJson(response, 404, { error: 'Not found' });
  } catch (error) {
    console.error(error);
    if(error instanceof LedgerRevisionConflict)return sendJson(response,409,{error:error.message});
    return sendJson(response, 500, { error: error instanceof Error ? error.message : 'Server error' });
  }
}

export default requestHandler;

const isDirectRun = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const server = http.createServer(requestHandler);
  server.listen(port, host, () => {
    console.log(`Scrapboard Trading: http://${host}:${port}`);
    console.log(usesUpstream ? `Database: live Vercel/Turso via ${upstreamApiUrl}` : usesTurso ? 'Database: Turso' : `SQLite database: ${databaseFile}`);
  });
}
