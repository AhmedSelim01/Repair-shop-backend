const {parsePhoneNumberWithError} = require('libphonenumber-js');

const normalizePhone = (phone) => {
    if(typeof(phone) !== 'string' || !phone.trim()) {
        const err = new Error('Phone should be a string, and not be empty.');
        err.status = 400;
        throw err
    }

    try {
        const parsed = parsePhoneNumberWithError(phone, {defaultCountry: 'AE', extract: false});
        if(!parsed.isValid()){
            throw new Error('Phone is not validated.')
        }
        return parsed.number;
        
    } catch (err) {
        err.message = 'Invalid phone number for AE (expect international/E.164 or local)';
        err.status = 400;
        throw err 
    }
}

module.exports = normalizePhone