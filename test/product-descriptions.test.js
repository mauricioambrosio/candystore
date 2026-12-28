// Products have an optional description.
// Runs offline: the MySQL pool is replaced with a small in-memory fake.
'use strict';

const path = require('path');

// throwaway settings, set before anything loads config
Object.assign(process.env, {
    NODE_CONFIG_DIR: path.join(__dirname, '..', 'config'),
    CANDY_STORE_JWT_PRIVATE_KEY: 'test-only-key',
    CANDY_STORE_MYSQL_HOST: 'unused',
    CANDY_STORE_MYSQL_USER: 'unused',
    CANDY_STORE_MYSQL_PASSWORD: 'unused',
    CANDY_STORE_MYSQL_DB: 'unused'
});

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql');
const jwt = require('jsonwebtoken');

let products;
let statements;  // INSERT and UPDATE statements received
let held;        // waiting SELECT callbacks, or null when queries answer right away
let poolConfig;

mysql.createPool = config => {
    poolConfig = config;
    return {
        escape: mysql.escape,
        getConnection: () => {},
        query(sql, callback) {
            const rows = run(sql);
            const answer = () => callback(null, rows);
            if (held && sql.startsWith('SELECT')) held.push(answer);
            else setImmediate(answer);
        }
    };
};

// a value as written by mysql.escape
const VALUE = String.raw`'(?:[^'\\]|\\.)*'|NULL|-?[\d.]+`;
function parse(value) {
    if (value === 'NULL') return null;
    if (!value.startsWith("'")) return Number(value);
    return value.slice(1, -1).replace(/\\(.)/gs, (_, c) => ({ n: '\n', r: '\r', t: '\t', 0: '\0' }[c] || c));
}

// answers only the statements used by the routes under test
function run(sql) {
    if (sql.startsWith('INSERT')) {
        statements.push(sql);
        const [, columns, values] = sql.match(
            new RegExp(String.raw`^INSERT INTO Products \(([\w,]+)\)\s+VALUES \(((?:${VALUE}|,)+)\);\s+SELECT LAST_INSERT_ID\(\);$`));
        const list = values.match(new RegExp(VALUE, 'g')).map(parse);
        const names = columns.split(',');
        assert.equal(list.length, names.length);
        const row = { pid: products.length + 1, name: null, price: null, description: null };
        names.forEach((name, i) => { row[name] = list[i]; });
        products.push(row);
        return [{ insertId: row.pid }, []];
    }
    if (sql.startsWith('UPDATE')) {
        statements.push(sql);
        // a column can also be set to itself, which keeps its value
        const set = String.raw`\w+\s*=\s*(?:${VALUE}|name|price)`;
        const [, changes, pid] = sql.match(
            new RegExp(String.raw`^UPDATE Products SET\s+(${set}(?:,${set})*) WHERE pid='(\d+)'$`));
        const row = products.find(row => row.pid === Number(pid));
        for (const [, name, value] of changes.matchAll(new RegExp(String.raw`(\w+)\s*=\s*(${VALUE})`, 'g')))
            row[name] = parse(value);
        return {};
    }
    const where = sql.match(/^SELECT \* FROM Products(?: WHERE pid ?= ?'?(\d+)'?)?$/);
    return products.filter(row => !where[1] || row.pid === Number(where[1])).map(row => ({ ...row }));
}

const express = require('express');
const app = express();
app.use(express.json());
app.use('/products', require('../routes/products'));

let server;
let base;

before(() => new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
        base = 'http://127.0.0.1:' + server.address().port;
        resolve();
    });
}));

after(() => {
    server.closeAllConnections();
    server.close();
});

beforeEach(() => {
    held = null;
    statements = [];
    products = [
        { pid: 1, name: 'Mint Gum', price: 1.5, active: 1, description: 'Cool.' },
        { pid: 2, name: 'Plain Gum', price: 1, active: 1, description: null }
    ];
});

const employee = { eid: 3, rid: 1 };

async function send(method, url, body, user = employee) {
    const headers = { 'content-type': 'application/json' };
    if (user) headers['x-auth-token'] = jwt.sign(user, process.env.CANDY_STORE_JWT_PRIVATE_KEY, { expiresIn: '1h' });
    const res = await fetch(base + url, {
        method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    const text = await res.text();
    return { status: res.status, text, body: res.status === 200 ? JSON.parse(text) : undefined };
}

const add = description => send('POST', '/products', { name: 'New Gum', price: 2, description });
const edit = (body, id = 1) => send('PUT', `/products/${id}`, body);

async function untilHeld(count) {
    for (let i = 0; i < 300 && held.length < count; i++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.equal(held.length, count);
}

test('reading, deleting and restoring products return the description', async () => {
    assert.deepEqual((await send('GET', '/products', undefined, null)).body.map(p => p.description), ['Cool.', null]);
    assert.equal((await send('GET', '/products/1', undefined, null)).body.description, 'Cool.');
    assert.equal((await send('DELETE', '/products/1')).body.description, 'Cool.');
    assert.equal((await send('POST', '/products/1')).body.description, 'Cool.');
});

test('adding: the description is trimmed and saved', async () => {
    const res = await add('  Soft and sweet. \n');
    assert.equal(res.body.description, 'Soft and sweet.');
    assert.equal(products[2].description, 'Soft and sweet.');
    assert.equal(products[2].name, 'New Gum');
});

test('adding: no description, null and empty text are saved as null', async () => {
    for (const empty of [undefined, null, '', '   ']) {
        const res = await add(empty);
        assert.equal(res.status, 200);
        assert.equal(res.body.description, null);
    }
});

test('editing: the description is trimmed and saved, and the rest is kept', async () => {
    const res = await edit({ description: ' Fresh. ' });
    assert.deepEqual(res.body, { pid: 1, name: 'Mint Gum', price: 1.5, active: 1, description: 'Fresh.' });
});

test('editing: a missing description is kept, and not written', async () => {
    const res = await edit({ name: null, price: 3 });
    assert.deepEqual(res.body, { pid: 1, name: 'Mint Gum', price: 3, active: 1, description: 'Cool.' });
    assert.doesNotMatch(statements[0], /description/);
});

test('editing: null and empty text remove the description', async () => {
    for (const empty of [null, '', '   ']) {
        products[0].description = 'Cool.';
        assert.equal((await edit({ description: empty })).body.description, null);
        assert.equal(products[0].description, null);
    }
});

test('a description has at most 255 characters, not counting spaces around it', async () => {
    const longest = 'x'.repeat(255);
    assert.equal((await add(longest)).body.description, longest);
    assert.equal((await edit({ description: ` ${longest} ` })).body.description, longest);
    statements = [];
    for (const res of [await add(longest + 'x'), await edit({ description: longest + 'x' })]) {
        assert.equal(res.status, 400);
        assert.equal(res.text, '"description" length must be less than or equal to 255 characters long');
    }
    for (const wrong of [5, true, ['a'], { a: 1 }]) {
        assert.equal((await add(wrong)).status, 400);
        assert.equal((await edit({ description: wrong })).status, 400);
    }
    assert.deepEqual(statements, []);
});

test('only employees can set a description', async () => {
    for (const [user, status] of [[null, 403], [{ uid: 1 }, 401]]) {
        assert.equal((await send('POST', '/products', { name: 'New', price: 1, description: 'x' }, user)).status, status);
        assert.equal((await send('PUT', '/products/1', { description: 'x' }, user)).status, status);
    }
    assert.deepEqual(statements, []);
});

test('quotes, emoji and SQL-like text are saved as they are', async () => {
    assert.equal(poolConfig.charset, 'utf8mb4', 'the connection must be able to carry emoji');
    for (const text of [
        `It's "soft" \\ and \`sweet\``, 'Mango \u{1F96D} caf\u00e9 \u7cd6', "x'; DROP TABLE Products; -- ",
        "', price=0, name='", '%s ? ?? :name', 'two\nlines'
    ]) {
        assert.equal((await edit({ description: text })).body.description, text.trim());
        assert.equal((await add(text)).body.description, text.trim());
    }
    assert.equal(products[0].name, 'Mint Gum');
    assert.equal(products[0].price, 1.5);
});

test('simultaneous edits of two products keep to their own product', async () => {
    held = [];
    const first = edit({ description: 'First.' }, 1);
    await untilHeld(1);
    const second = edit({ description: 'Second.' }, 2);
    await untilHeld(2);
    const waiting = held;
    held = null;
    waiting.reverse().forEach(answer => answer());
    assert.equal((await first).body.description, 'First.');
    assert.equal((await second).body.description, 'Second.');
    assert.deepEqual(products.map(p => p.description), ['First.', 'Second.']);
});

test('simultaneous edits of different fields of one product are all kept', async () => {
    held = [];
    const price = edit({ price: 9 });
    await untilHeld(1);
    const description = edit({ description: 'Newer.' });
    await untilHeld(2);
    const name = edit({ name: 'Fresh Gum' });
    await untilHeld(3);  // all three have read the old product
    const waiting = held;
    held = null;
    waiting.forEach(answer => answer());
    for (const res of await Promise.all([price, description, name])) assert.equal(res.status, 200);
    assert.deepEqual(products[0], { pid: 1, name: 'Fresh Gum', price: 9, active: 1, description: 'Newer.' });
});
