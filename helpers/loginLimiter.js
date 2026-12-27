'use strict';

const constants = require('./constants');

// Limits failed logins per account + address, per address and per account.
// The counts are kept in memory: the app runs as one process. A restart clears them, and
// a second process would need a shared store.

// one form for every spelling of an email that MySQL treats as equal:
// it ignores case, accents and trailing spaces
function normalizeEmail(email) {
    return email.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trimEnd();
}

// the recent attempts of each key (an address, an account or both)
class AttemptList {
    constructor(limit, maxKeys) {
        this.limit = limit;
        this.maxKeys = maxKeys;
        this.keys = new Map();  // key => attempts, the key with the oldest last attempt first
    }

    recent(key, now) {
        const attempts = this.keys.get(key) || [];
        return attempts.filter(attempt => now - attempt.at < constants.LOGIN_WINDOW_MS);
    }

    // milliseconds until the key may try again, 0 if it may try now
    wait(key, now) {
        const attempts = this.recent(key, now);
        if (attempts.length < this.limit) return 0;
        return attempts[0].at + constants.LOGIN_WINDOW_MS - now;
    }

    add(key, attempt) {
        const attempts = this.recent(key, attempt.at);
        attempts.push(attempt);
        // set again, so that the key moves to the end
        this.keys.delete(key);
        this.makeRoom(attempt.at);
        this.keys.set(key, attempts);
    }

    // keep only the attempts that pass the test
    keep(key, test) {
        const attempts = (this.keys.get(key) || []).filter(test);
        if (attempts.length > 0) this.keys.set(key, attempts);
        else this.keys.delete(key);
    }

    makeRoom(now) {
        // the oldest keys come first, so expired ones are found without a timer
        for (const [key, attempts] of this.keys) {
            if (now - attempts[attempts.length - 1].at < constants.LOGIN_WINDOW_MS) break;
            this.keys.delete(key);
        }
        if (this.keys.size < this.maxKeys) return;

        // full: give up the oldest key that is not blocked, so that a flood of new keys
        // does not lift the active blocks
        let oldest = this.keys.keys().next().value;
        for (const [key, attempts] of this.keys) {
            if (attempts.length < this.limit) { oldest = key; break; }
        }
        this.keys.delete(oldest);
    }
}

class LoginLimiter {
    constructor(maxKeys = constants.LOGIN_MAX_KEYS) {
        this.pairs = new AttemptList(constants.LOGIN_LIMIT_ACCOUNT_AND_ADDRESS, maxKeys);
        this.addresses = new AttemptList(constants.LOGIN_LIMIT_ADDRESS, maxKeys);
        this.accounts = new AttemptList(constants.LOGIN_LIMIT_ACCOUNT, maxKeys);
    }

    // Counts an attempt as failed until its result is known, so that simultaneous requests
    // cannot pass the limit. Call it before any async work, then call one of the results.
    // Returns { retryAfter }, in seconds, if a limit is reached. That attempt is not counted.
    start(type, email, address) {
        const account = type + ' ' + normalizeEmail(email);
        const places = [
            [this.pairs, account + ' ' + address],
            [this.addresses, address],
            [this.accounts, account]
        ];

        const now = Date.now();
        const wait = Math.max(...places.map(([list, key]) => list.wait(key, now)));
        if (wait > 0) return { retryAfter: Math.ceil(wait / 1000) };

        const attempt = { at: now, finished: false };
        for (const [list, key] of places) list.add(key, attempt);

        const takeBack = () => {
            for (const [list, key] of places) list.keep(key, other => other !== attempt);
        };
        return {
            failed: () => { attempt.finished = true; },
            // the password was not checked, for example because the database failed
            cancelled: takeBack,
            succeeded: () => {
                takeBack();
                // Forget the earlier mistakes of this account at this address only. Attempts still
                // being checked stay counted. The address keeps its count: otherwise an attacker
                // could reset it by logging in to an account of their own.
                const [pairs, key] = places[0];
                pairs.keep(key, other => !other.finished);
            }
        };
    }
}

module.exports = { LoginLimiter, normalizeEmail };
