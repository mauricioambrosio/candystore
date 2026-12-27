// Every failed database call must be logged on the server and answered with a general message.
// Runs offline: the MySQL pool is replaced with a small fake that fails on request.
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

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const DETAIL = "Access denied for user 'SECRET-USER'@'SECRET-HOST'";
const CARD = 'FAKE-CARD-NUMBER';

let failure;  // { on, nth }: which database call fails, counting matches from 1
let empty;    // the first SELECT matching this finds no rows
let matches;
let calls;
let taken = 0;  // connections taken from the pool and not given back
let logged;
calls = [];  // helpers/sqlconn.js connects once at startup
let started;
const startup = new Promise(resolve => { started = resolve; });

// same shape as an error from the mysql package
function dbError(sql) {
    return Object.assign(new Error('ER_FAKE: ' + DETAIL), { code: 'ER_FAKE', sqlMessage: DETAIL, sql });
}

function answer(call, callback, rows) {
    calls.push(call);
    if (empty && empty.test(call)) { rows = []; empty = null; }
    const fails = failure && failure.on.test(call) && ++matches === (failure.nth || 1);
    setImmediate(() => fails ? callback(dbError(call)) : callback(null, rows));
}

// one row that fits every table used by the routes under test
const ROW = {
    pid: 0, fid: 1, iid: 1, uoid: 5, uolid: 1, uid: 1, name: 'Test', price: 1, active: 1, vendor: null, insertId: 1,
    eid: 3, rid: 1, email: 'test@example.com', password: bcrypt.hashSync('correct', 4), firstname: 'A', lastname: 'B'
};

const connection = {
    escape: mysql.escape,
    query: (sql, callback) => answer(sql, callback, [{ ...ROW }]),
    beginTransaction: callback => answer('BEGIN', callback),
    commit: callback => answer('COMMIT', callback),
    rollback: callback => setImmediate(callback),
    release: () => { taken--; }
};

mysql.createPool = () => ({
    escape: mysql.escape,
    query: connection.query,
    getConnection: callback => answer('CONNECT', (err, conn) => {
        if (conn) taken++;
        callback(err, conn);
        started();
    }, connection)
});

// keeps the test offline: the model connects when it is loaded
require('mongoose').connect = async () => {};

require('express-async-errors');
const express = require('express');
const Review = require('../models/review');
const handleErrors = require('../middlewares/handleErrors');

const app = express();
app.use(express.json());
for (const name of ['products', 'flavors', 'ingredients', 'orders', 'stats', 'reviews', 'users', 'employees', 'login'])
    app.use('/' + name, require('../routes/' + name));
app.use(handleErrors);

let server;
let base;
const original = { log: console.log, error: console.error };

test('the startup check gives its connection back', async () => {
    await startup;
    await assertAllReturned();
});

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
    failure = null;
    empty = null;
    matches = 0;
    calls = [];
    logged = '';
    console.log = console.error = (...args) => { logged += require('util').format(...args) + '\n'; };
});

const customer = { uid: 1 };
const employee = { eid: 3, rid: 1 };
const admin = { eid: 3, rid: 2 };

async function send(method, url, user, body) {
    const headers = { 'content-type': 'application/json' };
    if (user) headers['x-auth-token'] = jwt.sign(user, process.env.CANDY_STORE_JWT_PRIVATE_KEY, { expiresIn: '1h' });
    const res = await fetch(base + url, {
        method, headers,
        body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(5000)
    });
    return { status: res.status, text: await res.text() };
}

// a connection may be given back just after the response is sent
async function assertAllReturned() {
    for (let i = 0; i < 20 && taken !== 0; i++) await new Promise(resolve => setTimeout(resolve, 5));
    const left = taken;
    taken = 0;
    assert.equal(left, 0, 'a database connection was not given back');
}

function assertHidden({ status, text }) {
    assert.equal(status, 500);
    assert.match(text, /^[A-Z][a-z ]+\.$/, 'the response should be one general sentence');
    assert.match(logged, /ER_FAKE.*SECRET-HOST/, 'the error should be logged on the server');
    assert.ok(!logged.includes(CARD), 'the log contains the card number');
}

const order = flavors => ({
    cart: [{ pid: 0, amount: 1, flavors }], del_address: 'Test street 1', phone_number: '555',
    ccard: { cc_number: CARD, cc_cvv: '123', cc_expdate: '2030-01' }
});
const item = { name: 'Test', price: 1 };
const catalog = name => [
    ['GET', `/${name}`, null, undefined, /^SELECT/],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^BEGIN/],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^DELETE/],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^INSERT/],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^COMMIT/],
    ['POST', `/${name}/ingredients/1`, employee, { list: [] }, /^COMMIT/],
    ['POST', `/${name}/1`, employee, undefined, /^UPDATE/],
    ['DELETE', `/${name}/1`, employee, undefined, /^UPDATE/],
    ['POST', `/${name}`, employee, item, /^INSERT/],
    ['PUT', `/${name}/1`, employee, item, /^UPDATE/],
    ['GET', `/${name}/1`, null, undefined, /^SELECT/],
    ['GET', `/${name}/ingredients/1`, null, undefined, /^SELECT/],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^SELECT/, 1],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^SELECT/, 2],
    ['POST', `/${name}/ingredients/1`, employee, { list: [1] }, /^CONNECT/],
    ['POST', `/${name}`, employee, item, /^SELECT/],
    ...[1, 2].flatMap(n => [
        ['POST', `/${name}/1`, employee, undefined, /^SELECT/, n],
        ['DELETE', `/${name}/1`, employee, undefined, /^SELECT/, n],
        ['PUT', `/${name}/1`, employee, item, /^SELECT/, n]
    ])
];
const names = { firstname: 'A', lastname: 'B' };
const signup = { ...names, email: 'new@example.com', password: 'long enough' };
const login = { email: 'test@example.com', password: 'correct' };
const people = (name, own, create) => [
    ...[1, 2].map(n => ['POST', `/${name}`, create, signup, /^SELECT/, n]),
    ['POST', `/${name}`, create, signup, /^INSERT/],
    ...[1, 2].map(n => ['PUT', `/${name}/me`, own, names, /^SELECT/, n]),
    ['PUT', `/${name}/me`, own, names, /^UPDATE/],
    ['GET', `/${name}/me`, own, undefined, /^SELECT/],
    ['GET', `/${name}/1`, admin, undefined, /^SELECT/],
    ['GET', `/${name}`, admin, undefined, /^SELECT/]
];

for (const [method, url, user, body, on, nth] of [
    ...catalog('products'),
    ...catalog('flavors'),
    ['GET', '/ingredients', null, undefined, /^SELECT/],
    ['POST', '/ingredients', employee, { name: 'Test' }, /^INSERT/],
    ['PUT', '/ingredients/1', employee, { name: 'Test' }, /^SELECT/],
    ['PUT', '/ingredients/1', employee, { name: 'Test' }, /^UPDATE/],
    ...[1, 2, 3, 4, 5].map(n => ['GET', '/stats', employee, undefined, /^SELECT/, n]),
    ['GET', '/stats/products', employee, undefined, /^SELECT/],
    ['GET', '/stats/flavors', employee, undefined, /^SELECT/],
    ['GET', '/orders', employee, undefined, /^SELECT/],
    ['GET', '/orders/me', customer, undefined, /^SELECT/],
    ['GET', '/orders/5', employee, undefined, /^SELECT/],
    ['PUT', '/orders/cancel/5', customer, {}, /^UPDATE/],
    ['PUT', '/orders/status/5', employee, { status: 'Open' }, /^UPDATE/],
    ['POST', '/orders', customer, order([1]), /^BEGIN/],
    ['POST', '/orders', customer, order([1]), /^INSERT INTO User_Orders/],
    ['POST', '/orders', customer, order([1]), /^INSERT INTO User_Order_Lines/],
    ['POST', '/orders', customer, order([1]), /^SELECT \* FROM User_Order_Lines/],
    ['POST', '/orders', customer, order([1]), /^INSERT INTO Customized_Flavors/],
    ['POST', '/orders', customer, order([1]), /^COMMIT/],
    ['POST', '/orders', customer, order([]), /^COMMIT/],
    ...people('users', customer, null),
    ...people('employees', employee, admin),
    ['POST', '/login/c', null, login, /^SELECT/],
    ['POST', '/login/e', null, login, /^SELECT/],
    ['GET', '/ingredients/1', null, undefined, /^SELECT/],
    ['POST', '/ingredients', employee, { name: 'Test' }, /^SELECT/],
    ['PUT', '/ingredients/1', employee, { name: 'Test' }, /^SELECT/, 2],
    ...[1, 2].map(n => ['PUT', '/orders/cancel/5', customer, {}, /^SELECT/, n]),
    ...[1, 2].map(n => ['PUT', '/orders/status/5', employee, { status: 'Open' }, /^SELECT/, n]),
    // order checks: products and flavors exist, then their prices
    ...[1, 2, 3, 4].map(n => ['POST', '/orders', customer, order([1]), /^SELECT/, n]),
    ['POST', '/orders', customer, order([1]), /^CONNECT/]
]) {
    const call = on.source.slice(1) + (nth ? ` ${nth}` : '') + (body && body.list && !body.list.length ? ', empty list' : '')
        + (body && body.cart && !body.cart[0].flavors.length ? ', no flavors' : '');
    test(`${method} ${url} hides a database error (${call})`, async () => {
        failure = { on, nth };
        if (body === signup) empty = /WHERE email=/;  // the email is not taken yet
        assertHidden(await send(method, url, user, body));
        await assertAllReturned();
    });
}

for (const [url, user, body] of [
    ['/products/ingredients/1', employee, { list: [1] }],
    ['/products/ingredients/1', employee, { list: [] }],
    ['/flavors/ingredients/1', employee, { list: [1] }],
    ['/flavors/ingredients/1', employee, { list: [] }],
    ['/orders', customer, order([1])],
    ['/orders', customer, order([])]
]) {
    const kind = JSON.stringify(body.list || body.cart[0].flavors);
    test(`POST ${url} with ${kind} gives its connection back`, async () => {
        assert.equal((await send('POST', url, user, body)).status, 200);
        await assertAllReturned();
    });
}

const review = { _id: 'x', uid: 1, pid: 1, score: 5, text: 'Good' };

for (const url of ['/reviews', '/reviews/pid/1', '/reviews/uid/1', '/reviews/x']) {
    test(`GET ${url} answers when the author no longer exists`, async t => {
        t.mock.method(Review, 'find', () => Object.assign(Promise.resolve([review]), { sort: async () => [review] }));
        empty = /FROM Users/;
        const { status, text } = await send('GET', url);
        assert.equal(status, 200);
        assert.deepEqual([JSON.parse(text)].flat(), [{ ...review, firstname: 'Deleted', lastname: 'user' }]);
    });
}

test('a review that does not exist gets 404', async t => {
    t.mock.method(Review, 'find', async () => []);
    const { status, text } = await send('GET', '/reviews/x');
    assert.equal(status, 404);
    assert.equal(text, 'Review with the given ID was not found.');
});

test('saving a review hides a database error', async t => {
    t.mock.method(Review.prototype, 'save', async () => { throw dbError(''); });
    assertHidden(await send('POST', '/reviews', customer, { pid: 1, score: 5 }));
});

test('an error no route handles is hidden too', async t => {
    t.mock.method(Review, 'find', () => { throw dbError(''); });
    assertHidden(await send('GET', '/reviews/1'));
});

test('a request with broken JSON still gets 400, without details', async () => {
    const { status, text } = await send('POST', '/products', employee, '{"name": BROKEN');
    assert.equal(status, 400);
    assert.equal(text, 'Invalid request.');
});

test('a review list hides an error while loading the author', async t => {
    t.mock.method(Review, 'find', () => ({ sort: async () => [{ _id: 'x', uid: 1, pid: 1, score: 5 }] }));
    failure = { on: /^SELECT/ };
    assertHidden(await send('GET', '/reviews'));
});

for (const name of ['products', 'flavors']) {
    test(`ingredients of a missing item in ${name} are not changed`, async () => {
        empty = new RegExp('FROM ' + name, 'i');
        const { status, text } = await send('POST', `/${name}/ingredients/1`, employee, { list: [1] });
        assert.equal(status, 400);
        assert.match(text, /does not exist\.$/);
        assert.deepEqual(calls.filter(call => !call.startsWith('SELECT')), []);
    });

    test(`ingredients in ${name} are not changed when the check fails`, async () => {
        failure = { on: /^SELECT/ };
        assertHidden(await send('POST', `/${name}/ingredients/1`, employee, { list: [1] }));
        assert.deepEqual(calls.filter(call => !call.startsWith('SELECT')), []);
    });
}
