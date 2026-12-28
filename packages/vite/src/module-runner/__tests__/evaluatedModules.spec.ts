import { describe, expect, it } from 'vitest'
import { genSourceMapUrl } from '../../node/server/sourcemap'
import { EvaluatedModules } from '../evaluatedModules'

function inlineSourceMapCode(sourceFile: string) {
  const map = JSON.stringify({
    version: 3,
    sources: [sourceFile],
    names: [],
    mappings: 'AAAA',
  })
  return `export const value = 1\n//# sourceMappingURL=${genSourceMapUrl(map)}`
}

describe('EvaluatedModules', () => {
  it('clears all module node fields on removeModule', () => {
    const modules = new EvaluatedModules()
    const node = modules.ensureModule('/root/a.js', '/a.js')
    node.evaluated = true
    node.meta = {
      id: '/root/a.js',
      url: '/a.js',
      file: '/root/a.js',
      code: inlineSourceMapCode('a.ts'),
      invalidate: false,
    }
    node.exports = { value: 1 }
    node.promise = Promise.resolve(node.exports)
    node.imports.add('/root/dep.js')
    node.importers.add('/root/entry.js')
    expect(modules.getModuleSourceMapById(node.id)).not.toBeNull()
    expect(node.map).toBeDefined()

    modules.removeModule(node)

    expect(modules.getModuleById('/root/a.js')).toBeUndefined()
    expect(modules.getModuleByUrl('/a.js')).toBeUndefined()
    expect(modules.getModulesByFile('/root/a.js')).toBeUndefined()
    expect(modules.getModuleSourceMapById('/root/a.js')).toBeNull()

    expect(node.evaluated).toBe(false)
    expect(node.meta).toBeUndefined()
    expect(node.map).toBeUndefined()
    expect(node.promise).toBeUndefined()
    expect(node.exports).toBeUndefined()
    expect(node.imports.size).toBe(0)
    expect(node.importers.size).toBe(0)
  })

  it('retains the decoded source map before clearing node fields when retainSourceMap is enabled', () => {
    const modules = new EvaluatedModules()
    const node = modules.ensureModule('/root/patch.js?n=1', '/patch.js?n=1')
    node.meta = {
      id: node.id,
      url: node.url,
      file: node.file,
      code: inlineSourceMapCode('lazy.ts'),
      invalidate: false,
    }

    modules.removeModule(node, { retainSourceMap: true })

    expect(node.meta).toBeUndefined()
    expect(node.map).toBeUndefined()
    const retained = modules.getModuleSourceMapById(node.id)
    expect(retained).not.toBeNull()
    expect(retained?.resolvedSources).toStrictEqual(['/root/lazy.ts'])

    modules.releaseSourceMap(node.id)
    expect(modules.getModuleSourceMapById(node.id)).toBeNull()
  })

  it('removes only the evicted node from fileToModulesMap when query variants share a file', () => {
    const modules = new EvaluatedModules()
    const nodeA = modules.ensureModule('/root/comp.vue?a', '/comp.vue?a')
    const nodeB = modules.ensureModule('/root/comp.vue?b', '/comp.vue?b')

    expect(nodeA.file).toBe('/root/comp.vue')
    expect(nodeB.file).toBe('/root/comp.vue')
    expect(modules.getModulesByFile('/root/comp.vue')).toStrictEqual(
      new Set([nodeA, nodeB]),
    )

    modules.removeModule(nodeA)

    expect(modules.getModuleById(nodeA.id)).toBeUndefined()
    expect(modules.getModuleById(nodeB.id)).toBe(nodeB)
    expect(modules.getModulesByFile('/root/comp.vue')).toStrictEqual(
      new Set([nodeB]),
    )

    modules.removeModule(nodeB)

    expect(modules.getModulesByFile('/root/comp.vue')).toBeUndefined()
    expect(modules.fileToModulesMap.has('/root/comp.vue')).toBe(false)
  })

  it('does not evict a replacement node when removeModule is called again on a stale node', () => {
    const modules = new EvaluatedModules()
    const first = modules.ensureModule('/root/a.js', '/a.js')
    first.meta = {
      id: first.id,
      url: first.url,
      file: first.file,
      code: inlineSourceMapCode('first.ts'),
      invalidate: false,
    }
    modules.removeModule(first)

    const second = modules.ensureModule('/root/a.js', '/a.js')
    second.meta = {
      id: second.id,
      url: second.url,
      file: second.file,
      code: inlineSourceMapCode('second.ts'),
      invalidate: false,
    }

    modules.removeModule(first)

    expect(modules.getModuleById('/root/a.js')).toBe(second)
    expect(modules.getModuleByUrl('/a.js')).toBe(second)
    expect(second.meta).toBeDefined()

    // Even after the replacement is evicted with a retained sourcemap, a repeat
    // call on the stale predecessor must not drop the replacement's sourcemap.
    modules.removeModule(second, { retainSourceMap: true })
    modules.removeModule(first)
    expect(
      modules.getModuleSourceMapById('/root/a.js')?.resolvedSources,
    ).toStrictEqual(['/root/second.ts'])
  })

  it('removes secondary URL aliases from urlToIdModuleMap on removeModule', () => {
    const modules = new EvaluatedModules()
    const node = modules.ensureModule('node:fs', 'fs')
    expect(modules.ensureModule('node:fs', 'node:fs')).toBe(node)
    expect(modules.getModuleByUrl('fs')).toBe(node)
    expect(modules.getModuleByUrl('node:fs')).toBe(node)

    modules.removeModule(node)

    expect(modules.getModuleByUrl('fs')).toBeUndefined()
    expect(modules.getModuleByUrl('node:fs')).toBeUndefined()
    expect(modules.urlToIdModuleMap.size).toBe(0)
  })

  it('clears all module node fields on clear()', () => {
    const modules = new EvaluatedModules()
    const entry = modules.ensureModule('/root/entry.js', '/entry.js')
    const dep = modules.ensureModule('/root/dep.js', '/dep.js')

    for (const node of [entry, dep]) {
      node.evaluated = true
      node.meta = {
        id: node.id,
        url: node.url,
        file: node.file,
        code: inlineSourceMapCode('mod.ts'),
        invalidate: false,
      }
      node.exports = { ok: true }
      node.promise = Promise.resolve(node.exports)
      modules.getModuleSourceMapById(node.id)
    }
    entry.imports.add(dep.id)
    dep.importers.add(entry.id)

    modules.clear()

    expect(modules.idToModuleMap.size).toBe(0)
    expect(modules.fileToModulesMap.size).toBe(0)
    expect(modules.urlToIdModuleMap.size).toBe(0)

    for (const node of [entry, dep]) {
      expect(node.evaluated).toBe(false)
      expect(node.meta).toBeUndefined()
      expect(node.map).toBeUndefined()
      expect(node.promise).toBeUndefined()
      expect(node.exports).toBeUndefined()
      expect(node.imports.size).toBe(0)
      expect(node.importers.size).toBe(0)
    }
  })
})
