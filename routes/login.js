'use strict';

const _ = require('lodash');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const router = express.Router();
const Joi = require('joi');
const constants = require('../helpers/constants');
const sqlconn = require('../helpers/sqlconn');
const sendError = require('../helpers/sendError');
const genToken = require('../helpers/genToken');
const { LoginLimiter, normalizeEmail } = require('../helpers/loginLimiter');

// shared by both routes, so that they count together per address
const limiter = new LoginLimiter();

// compared when the email does not exist, so that the answer takes as long as for a real account.
// 10 rounds, like the passwords saved by users.js and employees.js
const UNKNOWN_ACCOUNT_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

// login customer
router.post('/c', (req, res) => logIn(req, res, 'Users', constants.USER));

// login employee
router.post('/e', (req, res) => logIn(req, res, 'Employees', constants.EMPLOYEE));

async function logIn(req, res, table, type) {
    // validate post
    const { error } = validatePost(req.body);
    if (error) return res.status(400).send('Invalid email or password.');

    const loginReq = _.pick(req.body, ['email', 'password']);

    // must stay before the first await: it counts the attempt
    const attempt = limiter.start(type, loginReq.email, req.ip);
    if (attempt.retryAfter) return sendTooMany(res, attempt.retryAfter);

    try {
        const account = await findAccount(table, loginReq.email);
        // check if hash of provided password is the same as stored password hash
        const validPassword = await bcrypt.compare(loginReq.password, account ? account.password : UNKNOWN_ACCOUNT_HASH);
        // if email does not exist or password is not valid
        if (!account || !validPassword) {
            attempt.failed();
            return res.status(400).send('Invalid email or password.');
        }
        // generate and send json web token
        const token = genToken(account, type);
        attempt.succeeded();
        return res.send({ token: token, rid: type === constants.EMPLOYEE ? account.rid : -1 });
    }
    catch (err) {
        attempt.cancelled();
        return sendError(res, 'Unable to log in.', err);
    }
}

// get the account with this email, or undefined
async function findAccount(table, email) {
    const rows = await new Promise((resolve, reject) => {
        const query = 'SELECT * FROM ' + table + ' WHERE email=' + sqlconn.escape(email);
        sqlconn.query(query, (err, rows) => err ? reject(err) : resolve(rows));
    });
    // MySQL also ignores some characters that the limiter does not, such as zero-width spaces.
    // Without this check, each such spelling would get its own count for the same account
    return rows.find(row => normalizeEmail(row.email) === normalizeEmail(email));
}

function sendTooMany(res, seconds) {
    const minutes = Math.ceil(seconds / 60);
    return res.status(429).set('Retry-After', String(seconds))
        .send(`Too many login attempts. Please try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`);
}

// post validator
function validatePost(req) {
    const schema = {
        email: Joi.string().max(64).email().required(),
        // no minimum, and a higher maximum than for new passwords: older accounts can have either
        password: Joi.string().max(128).required()
    };
    return Joi.validate(req, schema);
}

module.exports = router;
