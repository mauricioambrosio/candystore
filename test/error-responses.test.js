// Database errors must be logged on the server and never sent to clients.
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

const DETAIL = "Access denied for user 'SECRET-USER'@'SECRET-HOST'";
const CARD = 'FAKE-CARD-NUMBER';

let failure;  // { on, nth }: which database call fails, counting matches from 1
let matches;
let logged;

// same shape as an error from the mysql package
function dbError(sql) {
    return Object.assign(new Error('ER_FAKE: ' + DETAIL), { code: 'ER_FAKE', sqlMessage: DETAIL, sql });
}

function answer(call, callback, rows) {
    const fails = failure && failure.on.test(call) && ++matches === (failure.nth || 1);
    setImmediate(() => fails ? callback(dbError(call)) : callback(null, rows));
}

// one row that fits every table used by the routes under test
const ROW = {
    pid: 0, fid: 1, iid: 1, uoid: 5, uolid: 1, uid: 1, name: 'Test', price: 1, active: 1, vendor: null, insertId: 1
};

const connection = {
    escape: mysql.escape,
    query: (sql, callback) => answer(sql, callback, [{ ...ROW }]),
    beginTransaction: callback => answer('BEGIN', callback),
    commit: callback => answer('COMMIT', callback),
    rollback: callback => setImmediate(callback),
    release: () => {}
};

mysql.createPool = () => ({
    escape: mysql.escape,
    query: connection.query,
    // helpers/sqlconn.js calls this once at startup
    getConnection: callback => setImmediate(() => callback(null, connection))
});

// keeps the test offline: the model connects when it is loaded
require('mongoose').connect = async () => {};

require('express-async-errors');
const express = require('express');
const Review = require('../models/review');
const handleErrors = require('../middlewares/handleErrors');

const app = express();
app.use(express.json());
for (const name of ['products', 'flavors', 'ingredients', 'orders', 'stats', 'reviews'])
    app.use('/' + name, require('../routes/' + name));
app.use(handleErrors);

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
    failure = null;
    matches = 0;
    logged = '';
    console.log = console.error = (...args) => { logged += require('util').format(...args) + '\n'; };
});

const customer = { uid: 1 };
const employee = { eid: 3, rid: 1 };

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
    ['PUT', `/${name}/1`, employee, item, /^UPDATE/]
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
    ['POST', '/orders', customer, order([]), /^COMMIT/]
]) {
    const call = on.source.slice(1) + (nth ? ` ${nth}` : '') + (body && body.list && !body.list.length ? ', empty list' : '')
        + (body && body.cart && !body.cart[0].flavors.length ? ', no flavors' : '');
    test(`${method} ${url} hides a database error (${call})`, async () => {
        failure = { on, nth };
        assertHidden(await send(method, url, user, body));
    });
}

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
