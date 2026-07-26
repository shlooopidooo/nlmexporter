// web-ext configuration: keep repository metadata out of the built package.
module.exports = {
  ignoreFiles: [
    'package.json',
    'package-lock.json',
    'web-ext-config.cjs',
    'README.md',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'PRIVACY.md',
    'docs',
    '.github'
  ],
  build: {
    overwriteDest: true
  }
};
