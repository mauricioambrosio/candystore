// Overlapping changes to different records.
// Runs offline: the MySQL pool is replaced with a small in-memory fake.
const fs = require('fs');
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

const TIMEOUT = 5000;
const KEYS = {
    Products: 'pid', Flavors: 'fid', Ingredients: 'iid', User_Orders: 'uoid',
    User_Order_Lines: 'uolid', Customized_Flavors: 'cfid'
};

let tables;       // rows by table name
let held;         // waiting SELECT callbacks, or null when queries answer right away
let onHeld;       // called each time a SELECT starts waiting
let afterSelect;  // runs once, right after the first SELECT has read its rows

function query(sql, callback) {
    let error = null;
    let result;
    try {
        result = run(sql);
    } catch (err) {
        error = err;
    }
    if (afterSelect && sql.startsWith('SELECT')) {
        afterSelect();
        afterSelect = null;
    }
    const answer = () => callback(error, result);
    if (held && sql.startsWith('SELECT')) {
        held.push(answer);
        onHeld();
    } else setImmediate(answer);
}

const literal = text => text === 'NULL' ? null : /^["']/.test(text) ? text.slice(1, -1) : Number(text);

// answers only the statements used by the routes under test
function run(sql) {
    const table = sql.match(/(?:FROM|INTO|UPDATE)\s+(\w+)/)[1];
    const rows = tables[table];

    if (sql.startsWith('INSERT')) {
        const insert = sql.split(';')[0];
        const columns = insert.match(/\(([^)]*)\)\s*VALUES/)[1].split(',').map(name => name.trim());
        const values = insert.slice(insert.indexOf('VALUES') + 6).trim();
        // like a real database, reject a list with missing or extra commas
        if (!/^\([^()]*\)(\s*,\s*\([^()]*\))*$/.test(values)) throw new Error('syntax error near ' + values);

        let insertId;
        for (const [, list] of values.matchAll(/\(([^()]*)\)/g)) {
            insertId = rows.length + 1;
            const row = { [KEYS[table]]: insertId };
            list.split(',').forEach((value, i) => { row[columns[i]] = literal(value.trim()); });
            if (table === 'User_Orders') row.status = 'Open';
            rows.push(row);
        }
        return sql.includes('LAST_INSERT_ID') ? [{ insertId }, []] : { insertId };
    }

    // conditions such as "pid=1 or pid=2", "pid IN (1,2)" and "uoid = 1 AND status = 'Open'"
    const where = sql.match(/WHERE (.+?)(?: ORDER BY .+)?;?$/s)[1];
    const inList = where.match(/^(\w+) IN \(([^)]*)\)$/);
    const matches = row => inList
        ? inList[2].split(',').map(literal).includes(row[inList[1]])
        : where.split(/ or /i).some(part => part.split(/ and /i).every(condition => {
            const [, field, value] = condition.match(/(\w+)\s*=\s*(\S+)/);
            return String(row[field]) === String(literal(value));
        }));
    const found = rows.filter(matches);

    if (sql.startsWith('UPDATE')) {
        const changes = [...sql.slice(sql.indexOf('SET') + 3, sql.indexOf('WHERE'))
            .matchAll(/(\w+)\s*=\s*('[^']*'|"[^"]*"|[^\s,]+)/g)];
        found.forEach(row => changes.forEach(([, name, value]) => { row[name] = literal(value); }));
        return { affectedRows: found.length };
    }

    // without ORDER BY a database may return rows in any order
    const list = found.map(row => ({ ...row }));
    return sql.includes('ORDER BY uolid') ? list : list.reverse();
}

const connection = {
    escape: mysql.escape,
    query,
    beginTransaction: callback => setImmediate(callback, null),
    commit: callback => setImmediate(callback, null),
    rollback: callback => setImmediate(callback),
    release: () => {}
};
mysql.createPool = () => ({
    escape: mysql.escape,
    query,
    getConnection: callback => setImmediate(callback, null, connection)
});

const express = require('express');
const app = express();
app.use(express.json());
for (const name of ['orders', 'products', 'flavors', 'ingredients'])
    app.use('/' + name, require('../routes/' + name));

let server;
let base;
const original = { log: console.log, error: console.error };

before(() => new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
        base = 'http://127.0.0.1:' + server.address().port;
        resolve();
    });
}));

after(() => {
    Object.assign(console, original);
    server.closeAllConnections();
    server.close();
});

beforeEach(() => {
    const order = { uid: 1, status: 'Open', status_changer_eid: null };
    const items = key => [1, 2].map(id => ({ [key]: id, name: `Old ${id}`, price: id, vendor: 'Old', active: 1 }));
    tables = {
        Products: [{ pid: 0, name: 'Custom', price: 0.5, active: 1 }, ...items('pid')],
        Flavors: items('fid'),
        Ingredients: items('iid'),
        User_Orders: [{ uoid: 1, ...order }, { uoid: 2, ...order }],
        User_Order_Lines: [],
        Customized_Flavors: []
    };
    held = null;
    afterSelect = null;
    console.log = console.error = () => {};
});

const customer = { uid: 1 };
const employee = { eid: 3, rid: 1 };

async function send(method, url, user, body) {
    const res = await fetch(base + url, {
        method,
        headers: {
            'content-type': 'application/json',
            'x-auth-token': jwt.sign(user, process.env.CANDY_STORE_JWT_PRIVATE_KEY, { expiresIn: '1h' })
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT)
    });
    return { status: res.status, text: await res.text() };
}

// start two requests so that both are waiting for the database before either gets an answer
async function overlap(first, second) {
    held = [];
    const waiting = count => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('request did not reach the database')), TIMEOUT);
        onHeld = () => {
            if (held.length === count) { clearTimeout(timer); resolve(); }
        };
    });

    let reached = waiting(1);
    const a = first();
    await reached;
    reached = waiting(2);
    const b = second();
    await reached;

    const answers = held;
    held = null;
    answers.forEach(answer => answer());
    return Promise.all([a, b]);
}

test('every source file uses strict mode, so an undeclared variable fails', () => {
    const root = path.join(__dirname, '..');
    const files = ['index.js'];
    for (const folder of ['routes', 'helpers', 'middlewares', 'models'])
        for (const name of fs.readdirSync(path.join(root, folder))) files.push(path.join(folder, name));
    for (const file of files)
        assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /^(['"])use strict\1;/, file);
});

test('overlapping status changes each change their own order', async () => {
    const answers = await overlap(
        () => send('PUT', '/orders/status/1', employee, { status: 'Processed' }),
        () => send('PUT', '/orders/status/2', employee, { status: 'Cancelled' })
    );
    assert.deepEqual(tables.User_Orders.map(order => order.status), ['Processed', 'Cancelled']);
    assert.deepEqual(answers.map(({ text }) => JSON.parse(text)).map(({ uoid, status }) => [uoid, status]),
        [[1, 'Processed'], [2, 'Cancelled']]);
});

for (const [url, table] of [['/products', 'Products'], ['/flavors', 'Flavors'], ['/ingredients', 'Ingredients']]) {
    test(`overlapping updates to ${url} each change their own record`, async () => {
        const answers = await overlap(
            () => send('PUT', url + '/1', employee, { name: 'New 1' }),
            () => send('PUT', url + '/2', employee, { name: 'New 2' })
        );
        assert.deepEqual(answers.map(({ text }) => JSON.parse(text).name), ['New 1', 'New 2']);
        const key = KEYS[table];
        assert.deepEqual([1, 2].map(id => tables[table].find(row => row[key] === id).name), ['New 1', 'New 2']);
    });
}
