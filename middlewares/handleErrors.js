'use strict';

const sendError = require('../helpers/sendError');

// last middleware: replaces the default Express error page, which can show clients a stack trace
module.exports = (err, req, res, next) => {
    if (res.headersSent) return next(err);

    // errors caused by the request itself, for example broken JSON
    if (err.status >= 400 && err.status < 500) return res.status(err.status).send('Invalid request.');

    return sendError(res, 'Internal server error.', err);
};
