import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tenantPool} from '../db/tenant.js';
import {openRegistry} from '../db/registry.js';
import {tenantColumns, registryColumns} from '../db/schema.js';
import {tempDir, cleanup} from './helpers.js';

const classes = new Set(['structure', 'general', 'sensitive', 'dispatch', 'token']);

function actualColumns(db){
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
  return Object.fromEntries(tables.map(table => [table, db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name).sort()]));
}

function assertClassified(db, declared){
  const actual = actualColumns(db);
  for (const [table, columns] of Object.entries(actual)) {
    assert.ok(declared[table], `Tabelle ${table} ist in db/schema.js nicht eingestuft.`);
    for (const column of columns) {
      assert.ok(classes.has(declared[table][column]), `Spalte ${table}.${column} ist in db/schema.js nicht eingestuft.`);
    }
  }
  for (const [table, columns] of Object.entries(declared)) {
    assert.ok(actual[table], `db/schema.js nennt die Tabelle ${table}, die es nicht gibt.`);
    assert.deepEqual(Object.keys(columns).sort(), actual[table], `Spalten von ${table} in db/schema.js stimmen nicht mit der Datenbank überein.`);
  }
}

test('Jede Spalte der Praxisdatenbank ist eingestuft', () => {
  const dir = tempDir();
  try { assertClassified(tenantPool(dir)('praxis'), tenantColumns); } finally { cleanup(dir); }
});

test('Jede Spalte der Registry ist eingestuft', () => {
  const dir = tempDir();
  try { assertClassified(openRegistry(dir).db, registryColumns); } finally { cleanup(dir); }
});

test('Jede Tabelle mit sensiblen Spalten hat einen Zeilenschlüssel', async () => {
  const {rowKeys} = await import('../db/schema.js');
  for (const [table, columns] of Object.entries(tenantColumns)) {
    if (Object.values(columns).includes('sensitive')) assert.ok(rowKeys[table], `rowKeys fehlt für ${table}.`);
  }
  for (const [table, keys] of Object.entries(rowKeys)) for (const key of keys) assert.ok(tenantColumns[table][key], `${table}.${key} gibt es nicht.`);
});
