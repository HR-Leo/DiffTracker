const fs = require('node:fs');

// Only permission errors from this disposable link may skip a test. Cleanup
// and the actual link replacement must still fail on any error.
function symlinkSkipReason(target, probe, type = 'file') {
    try {
        fs.symlinkSync(target, probe, type);
    } catch (error) {
        if (error.code !== 'EPERM' && error.code !== 'EACCES') { throw error; }
        return `${type} symlink creation denied: ${error.code}`;
    }
    fs.unlinkSync(probe);
}

module.exports = { symlinkSkipReason };
