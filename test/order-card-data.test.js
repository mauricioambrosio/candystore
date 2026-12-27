// Order responses must not contain card data.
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
const jwt = require('jsonwebtoken');

const FAKE_CARD = 'FAKE-CARD-NUMBER';
const FAKE_EXPIRY = 'FAKE-CARD-EXPIRY';
let order;

// returns the columns a SELECT asks for, like a real database would
function run(sql) {
    if (sql.startsWith('UPDATE')) {
        order.status = sql.match(/status = ["'](\w+)["']/)[1];
        const eid = sql.match(/status_changer_eid =\s*(\w+)/)[1];
        order.status_changer_eid = eid === 'NULL' ? null : Number(eid);
        return {};
    }
    const columns = sql.match(/^SELECT (.+?) FROM User_Orders/)[1];
    if (columns === '*') return [{ ...order }];
    return [Object.fromEntries(columns.split(',').map(name => {
        assert.ok(name.trim() in order, `unknown column ${name}`);
        return [name.trim(), order[name.trim()]];
    }))];
}

mysql.createPool = () => ({
    escape: mysql.escape,
    getConnection: () => {},
    query: (sql, callback) => setImmediate(() => callback(null, run(sql)))
});

const express = require('express');
const app = express();
app.use(express.json());
app.use('/orders', require('../routes/orders'));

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
    order = {
        uoid: 5, uid: 1, date_time: '2026-01-01 10:00:00', total_price: 6, del_address: 'Test street 1',
        phone_number: '555', cc_number: FAKE_CARD, cc_expdate: FAKE_EXPIRY, paid: 0, status: 'Open',
        status_changer_eid: null
    };
});

for (const { name, url, payload, body, expected } of [
    {
        name: 'cancelling an order', url: '/orders/cancel/5', payload: { uid: 1 }, body: {},
        expected: { status: 'Cancelled', status_changer_eid: null }
    },
    {
        name: 'changing an order status', url: '/orders/status/5', payload: { eid: 3, rid: 1 },
        body: { status: 'Processed' }, expected: { status: 'Processed', status_changer_eid: 3 }
    }
]) {
    test(`${name} returns the updated order without card data`, async () => {
        const token = jwt.sign(payload, process.env.CANDY_STORE_JWT_PRIVATE_KEY, { expiresIn: '1h' });
        const res = await fetch(base + url, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', 'x-auth-token': token },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10000)
        });
        const text = await res.text();

        assert.equal(res.status, 200);
        assert.ok(!text.includes(FAKE_CARD), 'response contains the card number');
        assert.ok(!text.includes(FAKE_EXPIRY), 'response contains the card expiry date');

        // everything else is still returned
        const { cc_number, cc_expdate, ...rest } = order;
        assert.deepEqual(JSON.parse(text), { ...rest, ...expected });
    });
}
