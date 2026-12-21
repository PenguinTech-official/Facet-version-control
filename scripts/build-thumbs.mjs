// Builds native/thumbs (Facet's Explorer thumbnail handler for SVG and PDF) into resources/native/FacetThumbs.dll.
// Needs Visual Studio Build Tools (C++ workload) and the Windows 10/11 SDK; run by `npm run dist`.
// Without them the build stops with a message, unless FACET_SKIP_THUMBS=1 (the installer then leaves it out).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const src = join(root, 'native', 'thumbs')
const outDir = join(root, 'resources', 'native')
const out = join(outDir, 'FacetThumbs.dll')

if (process.env.FACET_SKIP_THUMBS === '1') {
  rmSync(out, { force: true })
  console.log('Skipped the thumbnail handler (FACET_SKIP_THUMBS=1).')
  process.exit(0)
}

const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
const vs = existsSync(vswhere)
  ? execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim()
  : ''
const vcvars = vs && join(vs, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
if (!vcvars || !existsSync(vcvars)) {
  console.error('Visual Studio Build Tools (C++) not found: install them, or set FACET_SKIP_THUMBS=1 to build without the thumbnail handler.')
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })
const obj = join(outDir, 'thumbs.obj')
const cmd = [
  `call "${vcvars}" >nul`,
  `cl /nologo /LD /EHsc /std:c++17 /O2 /MT /W3 /DUNICODE /D_UNICODE /Fo"${obj}" "${join(src, 'thumbs.cpp')}" /link /DEF:"${join(src, 'thumbs.def')}" /OUT:"${out}" /IMPLIB:"${join(outDir, 'FacetThumbs.lib')}"`
].join(' && ')
execFileSync('cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { stdio: 'inherit', windowsVerbatimArguments: true })
for (const f of ['thumbs.obj', 'FacetThumbs.lib', 'FacetThumbs.exp']) rmSync(join(outDir, f), { force: true })
console.log(`Built ${out}`)
