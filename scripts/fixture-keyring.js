// A private, process-local test double. Never touch a developer's keychain.
const crypto = require('node:crypto');
module.exports = function fixtureKeyring() {
  const key = crypto.randomBytes(32);
  return {
    available:true, backend:'gnome_libsecret',
    async isAsyncEncryptionAvailable(){return this.available;},
    getSelectedStorageBackend(){return this.backend;},
    async encryptStringAsync(text) {
      const iv = crypto.randomBytes(12);
      const aes = crypto.createCipheriv('aes-256-gcm',key,iv);
      const data = Buffer.concat([aes.update(text,'utf8'),aes.final()]);
      return Buffer.concat([iv,aes.getAuthTag(),data]);
    },
    async decryptStringAsync(data) {
      const aes = crypto.createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      aes.setAuthTag(data.subarray(12,28));
      return {result:Buffer.concat([aes.update(data.subarray(28)),aes.final()]).toString('utf8')};
    },
  };
};
