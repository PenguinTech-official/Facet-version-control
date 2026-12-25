// Builds native/ie (Auralis's Internet Explorer mode) into resources/native/FacetIe.exe with the C# compiler that is
// part of Windows. 32-bit, because camera plug-ins are.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const src = join(root, 'native', 'ie')
const outDir = join(root, 'resources', 'native')
const csc = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
if (!existsSync(csc)) {
  console.error('The .NET Framework C# compiler was not found:', csc)
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })
const refs = ['System', 'System.Core', 'System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions', 'Microsoft.CSharp'].map((r) => `/r:${r}.dll`)
execFileSync(csc, ['/nologo', '/target:winexe', '/platform:x86', '/optimize+', '/warnaserror+', `/win32manifest:${join(src, 'FacetIe.manifest')}`, `/out:${join(outDir, 'FacetIe.exe')}`, ...refs, join(src, 'FacetIe.cs')], { stdio: 'inherit' })
console.log('Built', join(outDir, 'FacetIe.exe'))
