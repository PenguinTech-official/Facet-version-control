import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'

/**
 * Monaco, the editor from VS Code, bundled locally: no network needed. Language services
 * (completion, errors, formatting) for TypeScript/JavaScript, JSON, CSS and HTML run in
 * workers; 80+ other languages get syntax highlighting.
 */
self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    return new EditorWorker()
  }
}

// Files are checked one by one, without the project's node_modules, so "can't find module" and
// "install @types/node" errors would be everywhere: those are ignored; real type errors are shown.
const ts = monaco.typescript
for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  defaults.setCompilerOptions({
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    allowNonTsExtensions: true,
    esModuleInterop: true,
    strict: true
  })
  defaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    // 2307/2792 module not found, 7016 no types for module, 2580/2591/2584 Node or DOM globals missing, 1375/1378 top-level await
    diagnosticCodesToIgnore: [2307, 2792, 7016, 2580, 2591, 2584, 1375, 1378]
  })
}

const cssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

/** Six-digit hex for Monaco (it doesn't read CSS variables or short/alpha forms reliably). */
function hex(color: string, fallback: string): string {
  const c = color.trim()
  if (/^#[0-9a-f]{6}$/i.test(c)) return c
  if (/^#[0-9a-f]{8}$/i.test(c)) return c
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map((x) => x + x).join('')
  return fallback
}

/** Defines the "facet" theme from the app's current colors and accent, and applies it. */
export function applyTheme(): void {
  const dark = document.documentElement.dataset.theme !== 'light'
  const bg = hex(cssVar('--bg-raised'), dark ? '#15151f' : '#ffffff')
  const fg = hex(cssVar('--text'), dark ? '#e8e8f0' : '#1c1c28')
  const accent = hex(cssVar('--accent'), '#7c6bff')
  const hover = hex(cssVar('--bg-hover'), dark ? '#1f1f2c' : '#ebebf2')
  const active = hex(cssVar('--bg-active'), dark ? '#262636' : '#e1e1ec')
  monaco.editor.defineTheme('facet', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': bg,
      'editor.foreground': fg,
      'editorGutter.background': bg,
      'editor.lineHighlightBackground': hover,
      'editor.lineHighlightBorder': hover,
      'editorLineNumber.foreground': dark ? '#55556a' : '#a0a0b4',
      'editorLineNumber.activeForeground': fg,
      'editorCursor.foreground': accent,
      'editor.selectionBackground': accent + '55',
      'editor.inactiveSelectionBackground': accent + '30',
      'editor.findMatchHighlightBackground': accent + '40',
      'editorWidget.background': hex(cssVar('--bg'), dark ? '#0d0d14' : '#f6f6fa'),
      'editorWidget.border': active,
      'editorSuggestWidget.selectedBackground': active,
      'list.hoverBackground': hover,
      'focusBorder': accent,
      'scrollbarSlider.background': (dark ? '#ffffff' : '#000000') + '18',
      'scrollbarSlider.hoverBackground': (dark ? '#ffffff' : '#000000') + '28',
      'minimap.background': bg,
      'editorIndentGuide.background1': dark ? '#ffffff10' : '#00000010',
      'editorIndentGuide.activeBackground1': dark ? '#ffffff30' : '#00000030',
      'editorBracketMatch.border': accent
    }
  })
  monaco.editor.setTheme('facet')
}

export { monaco }
