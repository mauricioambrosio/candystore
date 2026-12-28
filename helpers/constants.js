'use strict';

// common constants used throughout the project
module.exports.CUSTOMIZED_ID = 0;
module.exports.ADMIN_ID = 2;
// largest amount of one order line
module.exports.MAX_ORDER_AMOUNT = 100;
module.exports.X_AUTH_TOKEN = 'x-auth-token';
module.exports.ACCESS_CONTROL_EXPOSE_HEADERS = 'Access-Control-Expose-Headers';
module.exports.USER = 'user';
module.exports.EMPLOYEE = 'employee';
// how long a login token stays valid (jsonwebtoken expiresIn format)
module.exports.TOKEN_EXPIRES_IN = '12h';
// length of new passwords
module.exports.MIN_PASSWORD_LENGTH = 8;
module.exports.MAX_PASSWORD_LENGTH = 64;
// failed logins allowed within the window
module.exports.LOGIN_WINDOW_MS = 15 * 60 * 1000;
module.exports.LOGIN_LIMIT_ACCOUNT_AND_ADDRESS = 5;
// higher, because several people can share an address
module.exports.LOGIN_LIMIT_ADDRESS = 20;
// one address cannot reach this alone, so one person cannot lock someone else out
module.exports.LOGIN_LIMIT_ACCOUNT = 50;
// most accounts, addresses and pairs of both to remember, each
module.exports.LOGIN_MAX_KEYS = 50000;
