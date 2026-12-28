'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyOverrideExpression: transform } = require('../dist/shared/util/OverrideExpression');

test('conversions accept scalar values, math, booleans and device metadata', () => {
  const device = { id: 'one', category: 'light', online: true };
  for (const [source, value, expected] of [
    ['Math.min(100, Math.max(0, Math.round(value / 10)))', 1234, 100],
    ['100 - value;', 25, 75],
    ['value === "open" ? "close" : "open"', 'open', 'close'],
    ['value == 1 && !false', '1', true],
    ['Number(value) * 2 + 1', '21', 43],
    ['String(value) + "K"', 2200, '2200K'],
    ['Boolean((parseInt(value, 16) >> 2) & 1)', '0c', true],
    ['(value ?? 0) + parseFloat("0.5")', null, 0.5],
    ['this.device.online && device.category === "light" ? value : 0', 10, 10],
    ['value || (1 / 0)', 12, 12],
  ]) assert.equal(transform(source, device, value), expected, source);

  assert.equal(transform('device.id + value', device, 1), 'one1');
  assert.equal(transform('device.id + value', {id:'two'}, 2), 'two2');
});

test('reject unsupported syntax even in branches that would not be taken', () => {
  const device = {online:true};
  for (const source of [
    'device', 'this', 'this.platform', 'device.local_key', 'device["online"]',
    'device.online = false', 'device.online++', 'value.constructor', 'device.constructor',
    'value.toString()', 'Math.random()', 'globalThis', 'process.env', 'require("fs")',
    'value; value + 1', 'value, 1', 'true ? value : process', 'false && device.private',
    'new Date()', '(() => value)()', '/abc/', '1n', '[]', '({})', 'null',
    'Number("invalid")', '1 / 0', 'value +', 'value?.x', '', true, {},
  ]) assert.throws(() => transform(source, device, 1), Error, String(source));
  assert.deepEqual(device, {online:true});
});

test('object values, prototype data, and accessors are rejected without invoking them', () => {
  let touched = false;
  const device = Object.create({ id:'inherited' });
  Object.defineProperty(device, 'name', { get() { touched = true; return 'value'; } });
  const object = { toString() { touched = true; return 'object'; } };
  device.model = object;
  for (const source of ['device.id', 'device.name', 'String(device.model)', 'value + 1']) {
    assert.throws(() => transform(source, device, object));
  }
  assert.equal(touched, false);
});

test('restrict source length, expression depth, operation count and intermediate string size', () => {
  const wide = level => level === 0 ? '1' : '(' + wide(level - 1) + '+' + wide(level - 1) + ')';
  assert.throws(() => transform(' '.repeat(512) + '1', {}, 1));
  assert.throws(() => transform('!'.repeat(33) + 'value', {}, 1));
  assert.throws(() => transform(wide(7), {}, 1));
  assert.throws(() => transform('Boolean(value + value)', {}, 'x'.repeat(2049)));
});
