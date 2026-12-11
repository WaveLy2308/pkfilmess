import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../public/pkCatalogClient.js');

const PKCatalog = (globalThis as any).PKCatalog;

test('safeDomId and uniqueDomId generate valid, unique CSS selector IDs for emoji/slash/ampersand categories', () => {
  assert.ok(PKCatalog, 'PKCatalog should register on globalThis');

  const used = new Set<string>(['row-lancamentos-recente', 'row-series-especial']);
  const samples = [
    '⚡ Suspense / Thriller',
    '🕵️ Crime & Investigação',
    '🔍 Mistério & Suspense',
    '💥 Ação',
    'Ação',
    '🎬',
    '🔥',
    '👨‍👩‍👧‍👦 Família',
    '   ',
  ];

  const ids = samples.map((cat) => PKCatalog.uniqueDomId('row-', cat, used));
  const uniqueIds = new Set(ids);
  assert.equal(uniqueIds.size, ids.length, 'Every generated rowId must be unique');

  for (const id of ids) {
    assert.match(id, /^[a-z][a-z0-9-]*$/, `Invalid CSS ID generated: ${id}`);
  }
  assert.equal(ids[0], 'row-suspense-thriller');
  assert.equal(ids[1], 'row-crime-investigacao');
  assert.equal(ids[2], 'row-misterio-suspense');
});

test('escapeHtml safely escapes HTML meta-characters', () => {
  assert.equal(
    PKCatalog.escapeHtml('Crime & "Mistério" <script>\'test\'</script>'),
    'Crime &amp; &quot;Mistério&quot; &lt;script&gt;&#39;test&#39;&lt;/script&gt;'
  );
});

test('groupMovieCategories handles full redemuvi-catalog.json categories without invalid IDs', () => {
  const catalogPath = path.resolve(process.cwd(), 'public/data/redemuvi-catalog.json');
  const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const items = Array.isArray(raw) ? raw : raw.items;
  assert.ok(Array.isArray(items) && items.length > 0, 'Catalog seed should have items');

  const groups = PKCatalog.groupMovieCategories(items, {
    minItems: 3,
    divertidos: { ação: 'Adrenalina pura para você' },
    reservedIds: ['row-lancamentos-recente', 'row-series-especial'],
  });

  assert.ok(groups.length > 15, `Expected many categories, got ${groups.length}`);

  const rowIds = new Set<string>();
  for (const g of groups) {
    assert.ok(g.items.length >= 3, `Category ${g.category} has fewer than 3 items`);
    assert.match(g.rowId, /^[a-z][a-z0-9-]*$/, `Invalid rowId ${g.rowId} for ${g.category}`);
    assert.equal(rowIds.has(g.rowId), false, `Duplicate rowId ${g.rowId}`);
    rowIds.add(g.rowId);
  }

  assert.ok(
    groups.some((g: any) => g.category.includes('Suspense / Thriller')),
    'Should include ⚡ Suspense / Thriller category'
  );
  assert.ok(
    groups.some((g: any) => g.category.includes('Ação')),
    'Should include 💥 Ação category'
  );
});

test('groupMovieCategories handles ampersands, slashes, emojis, and duplicate slugs cleanly', () => {
  const sampleMovies = [
    { id: '1', nome: 'A', categoria: '🕵️ Crime & Investigação', isSerie: false },
    { id: '2', nome: 'B', categoria: '🕵️ Crime & Investigação', isSerie: false },
    { id: '3', nome: 'C', categoria: '🕵️ Crime & Investigação', isSerie: false },
    { id: '4', nome: 'D', categoria: '⚡ Suspense / Thriller', isSerie: false },
    { id: '5', nome: 'E', categoria: '⚡ Suspense / Thriller', isSerie: false },
    { id: '6', nome: 'F', categoria: '⚡ Suspense / Thriller', isSerie: false },
    { id: '7', nome: 'G', categoria: '🎬', isSerie: false },
    { id: '8', nome: 'H', categoria: '🎬', isSerie: false },
    { id: '9', nome: 'I', categoria: '🎬', isSerie: false },
    { id: '10', nome: 'J', categoria: '🔥', isSerie: false },
    { id: '11', nome: 'K', categoria: '🔥', isSerie: false },
    { id: '12', nome: 'L', categoria: '🔥', isSerie: false },
  ];

  const groups = PKCatalog.groupMovieCategories(sampleMovies, { minItems: 3 });
  assert.equal(groups.length, 4);
  assert.equal(groups[0].rowId, 'row-crime-investigacao');
  assert.equal(groups[1].rowId, 'row-suspense-thriller');
  assert.equal(groups[2].rowId, 'row-geral');
  assert.equal(groups[3].rowId, 'row-geral-2');
});
