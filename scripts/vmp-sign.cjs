// electron-builder afterPack hook: VMP-signs the app for Widevine (needed by Netflix, Disney+ and other
// services that require a verified media path). Signing uses castlabs' free EVS service and your own
// EVS account, so it only runs when you ask for it:
//
//   pip install --upgrade castlabs-evs
//   python -m castlabs_evs.account signup      (once)
//   set FACET_VMP_SIGN=1 && npm run dist
//
// Without it, Widevine still works on sites that accept unsigned clients (most video sites at 720p or less).
const { execFileSync } = require('node:child_process')

exports.default = async function vmpSign(context) {
  if (process.env.FACET_VMP_SIGN !== '1') {
    console.log('  • VMP signing skipped (set FACET_VMP_SIGN=1 to sign with your castlabs EVS account)')
    return
  }
  const python = process.env.PYTHON || 'python'
  console.log('  • VMP signing', context.appOutDir)
  execFileSync(python, ['-m', 'castlabs_evs.vmp', 'sign-pkg', context.appOutDir], { stdio: 'inherit' })
}
