const ALL = ['linux', 'darwin', 'win32', 'android'];
function productionPlatforms(release) {
  const platforms = release.releasePlatforms;
  if (!Array.isArray(platforms) || platforms.length < 1 || new Set(platforms).size !== platforms.length
    || platforms.some(p => !ALL.includes(p))) throw Error('Invalid production release platforms');
  return ALL.filter(p => platforms.includes(p));
}
function platforms(release, signed) { return signed ? productionPlatforms(release) : [...ALL]; }
function desktopMatrix(release, signed) {
  const selected = platforms(release, signed);
  return { include: [
    { os: 'ubuntu-22.04', platform: 'linux' },
    { os: 'macos-15', platform: 'darwin', arch: 'arm64' },
    { os: 'macos-15-intel', platform: 'darwin', arch: 'x64' },
    { os: 'windows-2022', platform: 'win32' },
  ].filter(job => selected.includes(job.platform)) };
}
module.exports = { ALL, productionPlatforms, platforms, desktopMatrix };
