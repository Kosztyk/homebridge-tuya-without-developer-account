'use strict';

const { parse } = require('acorn');

// Acorn is only a parser. Every operation below is chosen by this module.
// No reference to the accessory, platform or global object is exposed.
const fields = new Set(['id', 'uuid', 'model', 'category', 'product_id', 'product_name', 'name', 'online']);
const unary = new Map([
  ['!', a => !a], ['+', a => +a], ['-', a => -a], ['~', a => ~a],
]);
const binary = new Map([
  ['+', (a, b) => a + b], ['-', (a, b) => a - b], ['*', (a, b) => a * b],
  ['/', (a, b) => a / b], ['%', (a, b) => a % b], ['**', (a, b) => a ** b],
  ['<', (a, b) => a < b], ['<=', (a, b) => a <= b], ['>', (a, b) => a > b], ['>=', (a, b) => a >= b],
  ['==', (a, b) => a == b], ['!=', (a, b) => a != b], ['===', (a, b) => a === b], ['!==', (a, b) => a !== b],
  ['&', (a, b) => a & b], ['|', (a, b) => a | b], ['^', (a, b) => a ^ b],
  ['<<', (a, b) => a << b], ['>>', (a, b) => a >> b], ['>>>', (a, b) => a >>> b],
]);
const functions = new Map([
  ['Number', Number], ['String', String], ['Boolean', Boolean], ['parseInt', parseInt], ['parseFloat', parseFloat],
]);
const math = new Map([
  ['abs', Math.abs], ['ceil', Math.ceil], ['floor', Math.floor], ['max', Math.max], ['min', Math.min],
  ['pow', Math.pow], ['round', Math.round], ['sign', Math.sign], ['sqrt', Math.sqrt], ['trunc', Math.trunc],
]);

function invalid() {
  throw new TypeError('Invalid device override expression');
}

function scalar(value) {
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)
      || (typeof value === 'string' && value.length <= 4096)) return value;
  invalid();
}

function isMember(node) {
  return node.type === 'MemberExpression' && !node.computed && !node.optional && node.property.type === 'Identifier';
}

// Validate both sides of branches up front, then evaluate only the chosen side.
// Closures capture the validated operations, never the input device or value.
function compile(source) {
  const { body } = parse(source, { ecmaVersion: 2022 });
  if (body.length !== 1 || body[0].type !== 'ExpressionStatement') invalid();
  let budget = 128;
  function visit(node, depth) {
    if (--budget < 0 || depth > 32) invalid();
    const child = next => visit(next, depth + 1);
    switch (node.type) {
      case 'Literal': {
        if (node.regex || node.bigint !== undefined) invalid();
        const literal = scalar(node.value);
        return () => literal;
      }
      case 'Identifier':
        if (node.name !== 'value') invalid();
        return scope => scalar(scope.value);
      case 'MemberExpression': {
        const { object, property } = node;
        const isDevice = object.type === 'Identifier' && object.name === 'device';
        const isThisDevice = isMember(object) && object.object.type === 'ThisExpression' && object.property.name === 'device';
        if (!isMember(node) || !(isDevice || isThisDevice) || !fields.has(property.name)) invalid();
        return scope => {
          const field = Object.getOwnPropertyDescriptor(scope.device, property.name);
          if (!field || !Object.hasOwn(field, 'value')) invalid();
          return scalar(field.value);
        };
      }
      case 'UnaryExpression': {
        const op = unary.get(node.operator);
        if (!op) invalid();
        const argument = child(node.argument);
        return scope => scalar(op(argument(scope)));
      }
      case 'BinaryExpression': {
        const op = binary.get(node.operator);
        if (!op) invalid();
        const left = child(node.left), right = child(node.right);
        return scope => scalar(op(left(scope), right(scope)));
      }
      case 'LogicalExpression': {
        const left = child(node.left), right = child(node.right);
        if (node.operator === '&&') return scope => left(scope) && right(scope);
        if (node.operator === '||') return scope => left(scope) || right(scope);
        if (node.operator === '??') return scope => left(scope) ?? right(scope);
        return invalid();
      }
      case 'ConditionalExpression': {
        const test = child(node.test), consequent = child(node.consequent), alternate = child(node.alternate);
        return scope => test(scope) ? consequent(scope) : alternate(scope);
      }
      case 'CallExpression': {
        const { callee } = node;
        let fn;
        if (callee.type === 'Identifier') fn = functions.get(callee.name);
        if (isMember(callee) && callee.object.type === 'Identifier' && callee.object.name === 'Math') {
          fn = math.get(callee.property.name);
        }
        if (!fn || node.optional) invalid();
        const args = node.arguments.map(child);
        return scope => scalar(fn(...args.map(arg => arg(scope))));
      }
      default:
        invalid();
    }
  }
  return visit(body[0].expression, 1);
}

const expressions = new Map();
function applyOverrideExpression(source, device, value) {
  if (typeof source !== 'string' || source.length > 512) invalid();
  if (!expressions.has(source)) {
    const operation = compile(source);
    if (expressions.size >= 64) expressions.delete(expressions.keys().next().value);
    expressions.set(source, operation);
  }
  const result = expressions.get(source)({ device, value });
  if (result === null) invalid();
  return result;
}

module.exports = { applyOverrideExpression };
