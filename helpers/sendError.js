'use strict';

// log the full error on the server and send clients only a general message.
// the SQL text (err.sql) is left out of the log, because it can hold customer or card data
function sendError(res, message, err) {
    const { method, baseUrl, path } = res.req;
    console.error(`${method} ${baseUrl}${path} failed: ${message}`, (err && err.stack) || err || '');
    return res.status(500).send(message);
}

module.exports = sendError;
