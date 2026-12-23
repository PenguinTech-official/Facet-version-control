// electron-builder afterPack hook. First it turns off Electron's developer switches in Facet.exe (running any script
// through it with ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect), so other programs can't borrow Facet's name. This has
// to come before signing, which covers the finished file. Then it VMP-signs the app for Widevine (needed by Netflix, Disney+ and other
// services that require a verified media path). Signing uses castlabs' free EVS service and your own
// EVS account, so it only runs when you ask for it:
//
//   pip install --upgrade castlabs-evs
//   python -m castlabs_evs.account signup      (once)
//   set FACET_VMP_SIGN=1 && npm run dist
//
// Without it, Widevine still works on sites that accept unsigned clients (most video sites at 720p or less).
const { execFileSync } = require('node:child_process')

exports.default = async function afterPack(context) {
  const { FuseVersion, FuseV1Options } = await import('@electron/fuses')
  await context.packager.addElectronFuses(context, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false
  })
  console.log('  • developer switches turned off in the app')
  if (process.env.FACET_VMP_SIGN !== '1') {
    console.log('  • VMP signing skipped (set FACET_VMP_SIGN=1 to sign with your castlabs EVS account)')
    return
  }
  const python = process.env.PYTHON || 'python'
  console.log('  • VMP signing', context.appOutDir)
  execFileSync(python, ['-m', 'castlabs_evs.vmp', 'sign-pkg', context.appOutDir], { stdio: 'inherit' })
}
