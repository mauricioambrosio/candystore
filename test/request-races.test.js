// Overlapping requests must not share data (docs/findings-request-state.md, RS-1 and RS-2).
// Runs offline: the MySQL pool is replaced with a small in-memory fake.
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
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const KEY = process.env.CANDY_STORE_JWT_PRIVATE_KEY;
const TIMEOUT = 10000;

let tables;   // rows by table name
let updates;  // UPDATE statements received
let held;     // waiting SELECT callbacks, or null when queries answer right away
let onHeld;   // called each time a SELECT starts waiting

const fakePool = {
    escape: mysql.escape,
    getConnection: () => {},
    query(sql, callback) {
        const answer = () => callback(null, run(sql));
        if (held && sql.startsWith('SELECT')) {
            held.push(answer);
            onHeld();
        } else setImmediate(answer);
    }
};

// answers only the statements used by the routes under test
function run(sql) {
    const table = sql.match(/(?:FROM|INTO|UPDATE)\s+(\w+)/)[1];
    const id = table === 'Users' ? 'uid' : 'eid';

    if (sql.startsWith('INSERT')) {
        const [email, password, firstname, lastname] =
            [...sql.slice(sql.indexOf('VALUES')).matchAll(/'([^']*)'/g)].map(m => m[1]);
        tables[table].push({ [id]: tables[table].length + 1, email, password, firstname, lastname, rid: 1 });
        return {};
    }
    if (sql.startsWith('UPDATE')) {
        updates.push({
            id: Number(sql.match(/WHERE \w+=(\d+)/)[1]),
            firstname: sql.match(/firstname='([^']*)'/)[1]
        });
        return {};
    }
    const [, field, value] = sql.match(/WHERE (\w+)\s*=\s*'?([^']*)'?$/);
    return tables[table].filter(row => String(row[field]) === value);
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

mysql.createPool = () => fakePool;
const express = require('express');
const app = express();
app.use(express.json());
app.use('/login', require('../routes/login'));
app.use('/users', require('../routes/users'));
app.use('/employees', require('../routes/employees'));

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
    const password = bcrypt.hashSync('correct', 4);
    tables = {
        Users: [
            { uid: 1, email: 'ana@example.com', password, firstname: 'Ana', lastname: 'A' },
            { uid: 2, email: 'ben@example.com', password, firstname: 'Ben', lastname: 'B' }
        ],
        Employees: [
            { eid: 1, email: 'ana@example.com', password, firstname: 'Ana', lastname: 'A', rid: 2 },
            { eid: 2, email: 'ben@example.com', password, firstname: 'Ben', lastname: 'B', rid: 1 }
        ]
    };
    updates = [];
    held = null;
});

async function send(method, url, body, token) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers['x-auth-token'] = token;
    const res = await fetch(base + url, {
        method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT)
    });
    return { status: res.status, text: await res.text(), token: res.headers.get('x-auth-token') };
}

const signToken = payload => jwt.sign(payload, KEY, { expiresIn: '1h' });
const adminToken = signToken({ eid: 1, rid: 2 });

for (const [who, url] of [['customer', '/login/c'], ['employee', '/login/e']]) {
    test(`${who} login: a wrong password is rejected while the real owner logs in`, async () => {
        const [wrong, right] = await overlap(
            () => send('POST', url, { email: 'ana@example.com', password: 'wrong' }),
            () => send('POST', url, { email: 'ana@example.com', password: 'correct' })
        );
        assert.equal(wrong.status, 400);
        assert.equal(right.status, 200);
    });
}

for (const [who, url, table, id, token] of [
    ['customer signup', '/users', 'Users', 'uid', undefined],
    ['employee creation', '/employees', 'Employees', 'eid', adminToken]
]) {
    test(`${who}: overlapping requests each save their own details`, async () => {
        const person = name => ({
            email: `${name}@example.com`, password: `${name}-pass`, firstname: name, lastname: name
        });
        const results = await overlap(
            () => send('POST', url, person('carla'), token),
            () => send('POST', url, person('dario'), token)
        );

        const saved = tables[table].slice(2);
        assert.deepEqual(saved.map(row => row.email).sort(), ['carla@example.com', 'dario@example.com']);

        for (const [i, name] of ['carla', 'dario'].entries()) {
            const row = saved.find(r => r.email === `${name}@example.com`);
            assert.equal(row.firstname, name);
            assert.ok(await bcrypt.compare(`${name}-pass`, row.password));
            assert.equal(results[i].status, 200);
            assert.equal(JSON.parse(results[i].text).email, row.email);
            assert.equal(jwt.verify(results[i].token, KEY)[id], row[id]);
        }
    });
}

for (const [who, url, id] of [['customer', '/users/me', 'uid'], ['employee', '/employees/me', 'eid']]) {
    test(`${who} profile: overlapping updates each change their own record`, async () => {
        await overlap(
            () => send('PUT', url, { firstname: 'NewAna', lastname: 'A' }, signToken({ [id]: 1 })),
            () => send('PUT', url, { firstname: 'NewBen', lastname: 'B' }, signToken({ [id]: 2 }))
        );
        assert.deepEqual(updates.sort((a, b) => a.id - b.id), [
            { id: 1, firstname: 'NewAna' },
            { id: 2, firstname: 'NewBen' }
        ]);
    });
}
