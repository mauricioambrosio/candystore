const jwt = require('jsonwebtoken');
const config = require('config');
const constants = require('./constants');

const signOptions = { expiresIn: constants.TOKEN_EXPIRES_IN };

// generate json web token for types: user or employee
function genToken(entity, type) {
    var token;
    // sign user type token
    if (type === 'user') {

        const user = entity;

        token = jwt.sign(
            { uid: user.uid, email: user.email },
            config.get('jwtPrivateKey'),
            signOptions);
        return token;

    } 
    // sign employee type token
    else if (type === 'employee') {

        const employee = entity;

        token = jwt.sign(
            { eid: employee.eid, email: employee.email, rid: employee.rid },
            config.get('jwtPrivateKey'),
            signOptions);
        return token;
    }

    return console.log("Internal server error. Invalid type provided to genToken.");
}

module.exports = genToken;