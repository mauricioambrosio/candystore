// The memory used by the login limits is bounded, without giving up active blocks.
'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const constants = require('../helpers/constants');
const { LoginLimiter } = require('../helpers/loginLimiter');

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: 1e12 }));
afterEach(() => mock.timers.reset());

const fail = (limiter, email, address) => limiter.start('user', email, address).failed();
const isBlocked = (limiter, email, address) => {
    const attempt = limiter.start('user', email, address);
    if (attempt.retryAfter) return true;
    attempt.cancelled();
    return false;
};
const sizes = limiter => [limiter.pairs, limiter.addresses, limiter.accounts].map(list => list.keys.size);

test('expired entries are dropped', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 100; i++) fail(limiter, `a${i}@example.com`, `address-${i}`);
    assert.deepEqual(sizes(limiter), [100, 100, 100]);
    mock.timers.tick(constants.LOGIN_WINDOW_MS);
    fail(limiter, 'ana@example.com', 'home');
    assert.deepEqual(sizes(limiter), [1, 1, 1]);
});

test('successful and cancelled attempts leave nothing behind', () => {
    const limiter = new LoginLimiter();
    limiter.start('user', 'ana@example.com', 'home').succeeded();
    limiter.start('user', 'ana@example.com', 'home').cancelled();
    assert.deepEqual(sizes(limiter), [0, 0, 0]);
});

test('a flood of new entries stays within the maximum and does not lift blocks', () => {
    const limiter = new LoginLimiter(10);
    for (let i = 0; i < 5; i++) fail(limiter, 'ana@example.com', 'home');
    for (let i = 0; i < 1000; i++) {
        mock.timers.tick(1);
        fail(limiter, `a${i}@example.com`, `address-${i}`);
    }
    assert.deepEqual(sizes(limiter), [10, 10, 10]);
    assert.ok(isBlocked(limiter, 'ana@example.com', 'home'));
});

test('when every entry is blocked, only the oldest block is given up', () => {
    const limiter = new LoginLimiter(3);
    for (const name of ['a', 'b', 'c', 'd']) {
        mock.timers.tick(1);
        for (let i = 0; i < 5; i++) fail(limiter, `${name}@example.com`, name);
    }
    assert.deepEqual(['a', 'b', 'c', 'd'].map(name => limiter.pairs.wait(`user ${name}@example.com ${name}`, Date.now()) > 0),
        [false, true, true, true]);
});

test('a result that arrives after its entry was dropped changes nothing', () => {
    const limiter = new LoginLimiter();
    const slow = limiter.start('user', 'ana@example.com', 'home');
    mock.timers.tick(constants.LOGIN_WINDOW_MS);
    for (let i = 0; i < 5; i++) fail(limiter, 'ana@example.com', 'home');
    slow.cancelled();
    assert.ok(isBlocked(limiter, 'ana@example.com', 'home'));
});
