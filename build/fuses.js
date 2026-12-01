// Verrouille le binaire Electron du paquet (« fuses ») : impossible de le détourner pour exécuter du code arbitraire.
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

const bin = process.argv[2];
if (!bin) { console.error('usage: node build/fuses.js <binaire>'); process.exit(1); }

flipFuses(bin, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false, // ELECTRON_RUN_AS_NODE ignoré
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false, // NODE_OPTIONS ignoré
  [FuseV1Options.EnableNodeCliInspectArguments]: false, // --inspect / --inspect-brk refusés
  [FuseV1Options.OnlyLoadAppFromAsar]: true, // seul resources/app.asar est chargé
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
}).then(() => console.log('fuses appliqués :', bin));
