// The installed ASAR owns the trust anchor. Release data cannot supply keys,
// algorithms or signature URLs. A different signed object cannot be substituted.
const { constants, verify, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const publicCertificate = path.join(__dirname, 'project-release-cert.pem');
const projectKey = new X509Certificate(fs.readFileSync(publicCertificate)).publicKey;
const domain = Buffer.from('Tote desktop release manifest v1\0');
const signatureFile = 'release-manifest.json.sig';
const manifestLimit = 64 * 1024;
const signatureLimit = 1024;

function signatureInput(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > manifestLimit)
    throw Error('Invalid release manifest size.');
  return Buffer.concat([domain, bytes]);
}

function verifyManifest(bytes, signature, key = projectKey) {
  if (!Buffer.isBuffer(signature) || signature.length > signatureLimit ||
      key.asymmetricKeyType !== 'rsa' || signature.length * 8 !== key.asymmetricKeyDetails.modulusLength ||
      !verify('sha256', signatureInput(bytes), {
        key, padding:constants.RSA_PKCS1_PSS_PADDING, saltLength:constants.RSA_PSS_SALTLEN_DIGEST,
      }, signature))
    throw Error('Tote could not verify the release signature. Check for updates again later.');
  return JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(bytes));
}

module.exports = { publicCertificate, projectKey, signatureFile, manifestLimit, signatureLimit, signatureInput, verifyManifest };
