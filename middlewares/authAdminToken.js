'use strict';

const jwt = require('jsonwebtoken');
const config = require('config');
const constants = require('../helpers/constants');

// middleware to check if request comes from authenticated admin employee based on json web token provided in header
function authAdminToken(req, res, next) {

    const token = req.header(constants.X_AUTH_TOKEN);
    if (!token) return res.status(403).send('Access denied. No token provided.');

    try {
        const decoded = jwt.verify(token, config.get('jwtPrivateKey'));
        // tokens issued before expiry was added have no exp: treat them as expired
        if (!decoded.exp) return res.status(401).send('Token expired.');

        // check if eid (employee id) exists and if rid (role id) of employee is equal to predifined admin id
        if (!decoded.eid || decoded.rid !== constants.ADMIN_ID) return res.status(401).send('Access denied. Not allowed to perform operation.');

        req.employee = decoded;

        next();
    }
    catch (e) {
        if (e instanceof jwt.TokenExpiredError) return res.status(401).send('Token expired.');
        res.status(400).send('Invalid token.');
    }
}
module.exports = authAdminToken;