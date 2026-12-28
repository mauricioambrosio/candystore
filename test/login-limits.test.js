// Failed logins are limited, and new passwords have a minimum length.
// Runs the real index.js offline: the MySQL pool is replaced with a small in-memory fake,
// and only the clock's date is faked, so nothing waits.
'use strict';

const path = require('path');

// throwaway settings, set before anything loads config
Object.assign(process.env, {
    NODE_CONFIG_DIR: path.join(__dirname, '..', 'config'),
    CANDY_STORE_JWT_PRIVATE_KEY: 'test-only-key',
    CANDY_STORE_MYSQL_HOST: 'unused',
    CANDY_STORE_MYSQL_USER: 'unused',
    CANDY_STORE_MYSQL_PASSWORD: 'unused',
    CANDY_STORE_MYSQL_DB: 'unused',
    CANDY_STORE_MONGO_DB: 'unused'
});

const { test, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');

const MINUTE = 60 * 1000;
const WRONG = { status: 400, text: 'Invalid email or password.', retryAfter: null };

let tables;   // rows by table name
let selects;  // number of SELECT statements received
let failing;  // true while the database fails
let held;     // waiting SELECT callbacks, or null when queries answer right away

// compares like MySQL: case, accents, trailing spaces and invisible characters do not count
const collator = new Intl.Collator('en', { sensitivity: 'base' });
const sameEmail = (a, b) => collator.compare(a.trimEnd(), b.trimEnd()) === 0;

mysql.createPool = () => ({
    escape: mysql.escape,
    getConnection: () => {},
    query(sql, callback) {
        const answer = () => failing ? callback(new Error('fake database failure')) : callback(null, run(sql));
        if (sql.startsWith('SELECT')) selects++;
        if (held && sql.startsWith('SELECT')) held.push(answer);
        else setImmediate(answer);
    }
});

// answers only the statements used by the routes under test
function run(sql) {
    const table = sql.match(/(?:FROM|INTO)\s+(\w+)/)[1];
    if (sql.startsWith('INSERT')) {
        const [email, password] = [...sql.slice(sql.indexOf('VALUES')).matchAll(/'([^']*)'/g)].map(m => m[1]);
        tables[table].push({ uid: 9, eid: 9, rid: 1, email, password });
        return {};
    }
    const email = sql.match(/WHERE email='([^']*)'$/)[1];
    return tables[table].filter(row => sameEmail(row.email, email));
}

// keeps the test offline: the model connects when it is loaded
require('mongoose').connect = async () => {};

const original = { log: console.log, error: console.error };
let server;
let base;

before(async () => {
    console.log = console.error = () => {};
    // index.js starts the server itself: use a free port and keep the server, to close it later
    const listen = express.application.listen;
    express.application.listen = function () {
        server = listen.call(this, 0, '127.0.0.1');
        return server;
    };
    require('../index');
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
});

after(() => {
    mock.timers.reset();
    Object.assign(console, original);
    server.closeAllConnections();
    server.close();
});

const hash = password => bcrypt.hashSync(password, 4);
const right = hash('right');
const long = 'x'.repeat(128);

beforeEach(() => {
    mock.timers.tick(15 * MINUTE);  // earlier failures expire
    selects = 0;
    failing = false;
    held = null;
    tables = {
        Users: [
            { uid: 1, email: 'ana@example.com', password: right },
            { uid: 2, email: 'ben@example.com', password: right },
            { uid: 3, email: 'long@example.com', password: hash(long) }
        ],
        Employees: [{ eid: 1, rid: 2, email: 'ana@example.com', password: right }]
    };
});

async function post(url, body, headers) {
    const res = await fetch(base + '/api' + url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000)
    });
    return { status: res.status, text: await res.text(), retryAfter: res.headers.get('retry-after') };
}

// the host's router puts the real address last
const login = (email, password, { url = '/login/c', ip = '192.0.2.1', forged } = {}) =>
    post(url, { email, password }, { 'x-forwarded-for': forged ? `${forged}, ${ip}` : ip });

async function fail(times, email, options) {
    for (let i = 0; i < times; i++) assert.deepEqual(await login(email, 'wrong', options), WRONG);
}

async function assertBlocked(email, options) {
    const res = await login(email, 'right', options);
    assert.equal(res.status, 429);
    assert.match(res.text, /^Too many login attempts\. Please try again in \d+ minutes?\.$/);
}

async function assertLogsIn(email, options, password = 'right') {
    const res = await login(email, password, options);
    assert.equal(res.status, 200, res.text);
    return JSON.parse(res.text);
}

async function untilHeld(count) {
    for (let i = 0; i < 2000 && held.length < count; i++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.equal(held.length, count);
}

for (const url of ['/login/c', '/login/e']) {
    test(`${url}: the sixth attempt gets a 429, also with the right password`, async () => {
        await fail(5, 'ana@example.com', { url });
        assert.deepEqual(await login('ana@example.com', 'right', { url }), {
            status: 429, text: 'Too many login attempts. Please try again in 15 minutes.', retryAfter: '900'
        });
        assert.equal(selects, 5, 'a blocked attempt should not reach the database');
    });

    test(`${url}: simultaneous attempts cannot pass the limit`, async () => {
        const all = await Promise.all(Array.from({ length: 12 }, () => login('ana@example.com', 'wrong', { url })));
        assert.equal(all.filter(res => res.status === 400).length, 5);
        assert.equal(all.filter(res => res.status === 429).length, 7);
        assert.equal(selects, 5);
    });
}

test('the waiting time counts down, is rounded up, and blocked attempts do not extend it', async () => {
    await fail(5, 'ana@example.com');
    mock.timers.tick(5 * MINUTE + 1);
    let res = await login('ana@example.com', 'wrong');
    assert.deepEqual([res.text, res.retryAfter], ['Too many login attempts. Please try again in 10 minutes.', '600']);
    mock.timers.tick(10 * MINUTE - 2);
    res = await login('ana@example.com', 'wrong');
    assert.deepEqual([res.text, res.retryAfter], ['Too many login attempts. Please try again in 1 minute.', '1']);
    mock.timers.tick(1);
    await assertLogsIn('ana@example.com');
});

test('each failure expires on its own', async () => {
    await fail(1, 'ana@example.com');
    mock.timers.tick(10 * MINUTE);
    await fail(4, 'ana@example.com');
    mock.timers.tick(5 * MINUTE);
    await fail(1, 'ana@example.com');
    await assertBlocked('ana@example.com');
});

test('a login clears the earlier failures of that account at that address', async () => {
    await fail(4, 'ana@example.com');
    await assertLogsIn('ana@example.com');
    await fail(5, 'ana@example.com');
    await assertBlocked('ana@example.com');
    await assertLogsIn('ana@example.com', { ip: '192.0.2.2' });
});

test('a login does not clear failures that are still being checked', async () => {
    held = [];
    const wrong = [];
    for (let i = 1; i <= 4; i++) {
        wrong.push(login('ana@example.com', 'wrong'));
        await untilHeld(i);
    }
    const owner = login('ana@example.com', 'right');
    await untilHeld(5);
    const waiting = held;
    held = null;
    waiting[4]();
    assert.equal((await owner).status, 200);
    waiting.slice(0, 4).forEach(answer => answer());
    for (const res of await Promise.all(wrong)) assert.deepEqual(res, WRONG);
    await fail(1, 'ana@example.com');
    await assertBlocked('ana@example.com');
});

test('one address gets 20 failures, over all accounts and both routes', async () => {
    for (let i = 0; i < 10; i++) {
        await fail(1, `c${i}@example.com`);
        await fail(1, `e${i}@example.com`, { url: '/login/e' });
    }
    await assertBlocked('ana@example.com');
    await assertBlocked('ana@example.com', { url: '/login/e' });
    await assertLogsIn('ana@example.com', { ip: '192.0.2.2' });
});

test('logging in to another account does not reset the count of the address', async () => {
    for (let i = 0; i < 19; i++) await fail(1, `c${i}@example.com`);
    await assertLogsIn('ben@example.com');
    await assertLogsIn('ben@example.com');  // successful logins do not count either
    await fail(1, 'c19@example.com');
    await assertBlocked('ben@example.com');
});

test('one account gets 50 failures over all addresses, for customers and employees separately', async () => {
    for (let i = 1; i <= 10; i++) await fail(5, 'ana@example.com', { ip: `198.51.100.${i}` });
    await assertBlocked('ana@example.com', { ip: '203.0.113.1' });
    await assertLogsIn('ana@example.com', { ip: '203.0.113.1', url: '/login/e' });
    await assertLogsIn('ben@example.com', { ip: '203.0.113.1' });
});

test('one address alone cannot lock an account for the others', async () => {
    for (let i = 0; i < 60; i++) await login('ana@example.com', 'wrong');
    await assertLogsIn('ana@example.com', { ip: '192.0.2.2' });
});

test('a forged X-Forwarded-For does not get around the limit', async () => {
    for (let i = 1; i <= 5; i++) await fail(1, 'ana@example.com', { forged: `203.0.113.${i}` });
    await assertBlocked('ana@example.com', { forged: '203.0.113.6' });
    // and it cannot use up the attempts of the forged address
    await assertLogsIn('ana@example.com', { ip: '203.0.113.1' });
});

test('spellings that MySQL treats as equal share one count', async () => {
    const spellings = ['ANA@example.com', 'ána@example.com', 'a\u0301na@Example.com', '\uff41na@example.com'];
    for (const email of spellings) await assertLogsIn(email);
    for (const email of spellings) await fail(1, email);
    await fail(1, 'ana@example.com');
    for (const email of [...spellings, 'ana@example.com']) await assertBlocked(email);
});

test('a spelling with its own count cannot be used to log in', async () => {
    const email = 'ana\u200b@example.com';
    assert.ok(sameEmail(email, 'ana@example.com'), 'the fake database should find the account');
    assert.deepEqual(await login(email, 'right'), WRONG);
});

test('unknown emails are answered and limited like known ones, with the same work', async () => {
    const compare = mock.method(bcrypt, 'compare');
    try {
        const answers = {};
        for (const email of ['ana@example.com', 'nobody@example.com']) {
            answers[email] = [];
            for (let i = 0; i < 6; i++) answers[email].push(await login(email, 'wrong'));
        }
        assert.deepEqual(answers['nobody@example.com'], answers['ana@example.com']);
        const hashes = compare.mock.calls.map(call => call.arguments[1]);
        assert.equal(hashes.length, 10);
        // same cost as the hashes saved at signup
        for (const used of hashes.slice(5)) assert.equal(bcrypt.getRounds(used), 10);
    }
    finally {
        compare.mock.restore();
    }
});

test('a database failure does not count', async () => {
    failing = true;
    for (let i = 0; i < 25; i++)
        assert.deepEqual(await login('ana@example.com', 'right'), { status: 500, text: 'Unable to log in.', retryAfter: null });
    failing = false;
    await fail(5, 'ana@example.com');
    await assertBlocked('ana@example.com');
});

test('invalid requests do not count', async () => {
    for (let i = 0; i < 25; i++) assert.deepEqual(await login('ana@example.com', 'x'.repeat(129)), WRONG);
    for (let i = 0; i < 25; i++) assert.deepEqual(await login('not an email', 'wrong'), WRONG);
    assert.equal(selects, 0);
    await assertLogsIn('ana@example.com');
});

test('older accounts can log in with a short or a 128-character password', async () => {
    tables.Users[0].password = hash('a');
    await assertLogsIn('ana@example.com', {}, 'a');
    await assertLogsIn('long@example.com', {}, long);
});

const admin = jwt.sign({ eid: 1, rid: 2 }, process.env.CANDY_STORE_JWT_PRIVATE_KEY, { expiresIn: '10y' });
for (const [url, table, headers] of [['/users', 'Users', {}], ['/employees', 'Employees', { 'x-auth-token': admin }]]) {
    test(`${url}: new passwords need 8 to 64 characters`, async () => {
        const create = (password, email) =>
            post(url, { email, password, firstname: 'New', lastname: 'Person' }, headers);
        const before = tables[table].length;

        let res = await create('x'.repeat(7), 'new1@example.com');
        assert.equal(res.status, 400);
        assert.equal(res.text, '"password" length must be at least 8 characters long');
        res = await create('x'.repeat(65), 'new1@example.com');
        assert.equal(res.status, 400);
        assert.equal(res.text, '"password" length must be less than or equal to 64 characters long');
        assert.equal(tables[table].length, before);

        assert.equal((await create('x'.repeat(8), 'new1@example.com')).status, 200);
        assert.equal((await create('x'.repeat(64), 'new2@example.com')).status, 200);
        assert.equal(tables[table].length, before + 2);
    });
}
