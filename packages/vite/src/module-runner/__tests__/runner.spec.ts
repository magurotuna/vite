import { expect, test, vi } from 'vitest'
import { promiseWithResolvers } from '../../shared/utils'
import { ModuleRunner } from '../runner'

test('closing during a fetch leaves the module cache empty', async () => {
  const fetchStarted = promiseWithResolvers<void>()
  const finishFetch = promiseWithResolvers<void>()
  const url = '/entry.js'
  const runner = new ModuleRunner({
    hmr: false,
    sourcemapInterceptor: false,
    transport: {
      async invoke(payload) {
        if ((payload as any).data.name === 'getBuiltins') return { result: [] }
        fetchStarted.resolve()
        await finishFetch.promise
        return { result: { id: url, url, code: '' } }
      },
    },
  })

  const pending = Promise.allSettled([runner.import(url)])
  await fetchStarted.promise
  const closing = runner.close()
  finishFetch.resolve()
  await Promise.all([closing, pending])

  expect(runner.evaluatedModules.idToModuleMap.size).toBe(0)
  expect(runner.evaluatedModules.getModuleByUrl(url)).toBeUndefined()
  expect(runner.evaluatedModules.getModulesByFile(url)).toBeUndefined()
})

test('clearCache detaches evaluated nodes, clears moduleHotContexts, and reinitializes hot.data on re-import', async () => {
  let runCount = 0
  const runner = new ModuleRunner({
    hmr: { logger: false },
    sourcemapInterceptor: false,
    transport: {
      connect: vi.fn(),
      send: vi.fn(),
      async invoke(payload) {
        const { name, data } = (payload as any).data
        if (name === 'getBuiltins') return { result: [] }
        const url: string = data[0]
        return {
          result: {
            id: `/root${url}`,
            url,
            file: `/root${url}`,
            code:
              url === '/entry.js'
                ? `const __dep = await __vite_ssr_import__('/dep.js');` +
                  `__vite_ssr_import_meta__.hot.data.count = (__vite_ssr_import_meta__.hot.data.count ?? 0) + 1;` +
                  `__vite_ssr_import_meta__.hot.accept();` +
                  `__vite_ssr_import_meta__.hot.on('custom:ping', () => {});` +
                  `__vite_ssr_exports__.count = __vite_ssr_import_meta__.hot.data.count;` +
                  `__vite_ssr_exports__.run = ${++runCount};` +
                  `__vite_ssr_exports__.depValue = __dep.dep;`
                : `__vite_ssr_import_meta__.hot.accept();` +
                  `__vite_ssr_exports__.dep = 'ok';`,
            invalidate: false,
          },
        }
      },
    },
  })

  try {
    const firstExports = await runner.import('/entry.js')
    await runner.import('/unused.js')
    expect(firstExports).toMatchObject({ count: 1, run: 1, depValue: 'ok' })

    const oldEntryNode = runner.evaluatedModules.getModuleByUrl('/entry.js')!
    const oldDepNode = runner.evaluatedModules.getModuleByUrl('/dep.js')!
    expect(oldEntryNode.meta).toBeDefined()
    expect(oldEntryNode.exports).toBe(firstExports)
    expect(runner['moduleHotContexts'].size).toBe(3)

    runner.clearCache()

    expect(runner['moduleHotContexts'].size).toBe(0)
    expect(oldEntryNode.evaluated).toBe(false)
    expect(oldEntryNode.meta).toBeUndefined()
    expect(oldEntryNode.exports).toBeUndefined()
    expect(oldEntryNode.promise).toBeUndefined()
    expect(oldEntryNode.imports.size).toBe(0)
    expect(oldDepNode.importers.size).toBe(0)

    const secondExports = await runner.import('/entry.js')
    expect(secondExports).toMatchObject({ count: 1, run: 2, depValue: 'ok' })
    expect(runner['moduleHotContexts'].size).toBe(2)
    expect(runner['moduleHotContexts'].has('/unused.js')).toBe(false)
  } finally {
    await runner.close()
  }
})

test('clearCache during an in-flight cached fetch refetches cleanly without failing joined imports', async () => {
  const warmFetchStarted = promiseWithResolvers<void>()
  const releaseWarmFetch = promiseWithResolvers<void>()
  let generation = 0
  const url = '/entry.js'
  const runner = new ModuleRunner({
    hmr: false,
    sourcemapInterceptor: false,
    transport: {
      async invoke(payload) {
        const { name, data } = (payload as any).data
        if (name === 'getBuiltins') return { result: [] }
        const [, , options] = data
        if (options?.cached) {
          warmFetchStarted.resolve()
          await releaseWarmFetch.promise
          return { result: { cache: true } }
        }
        return {
          result: {
            id: `/root${url}`,
            url,
            file: `/root${url}`,
            code: `__vite_ssr_exports__.generation = ${++generation};`,
            invalidate: false,
          },
        }
      },
    },
  })

  try {
    expect(await runner.import(url)).toMatchObject({ generation: 1 })

    const inFlightBeforeClear = runner.import(url)
    await warmFetchStarted.promise
    runner.clearCache()
    const reimportAfterClear = runner.import(url)
    releaseWarmFetch.resolve()

    const [firstResult, secondResult] = await Promise.all([
      inFlightBeforeClear,
      reimportAfterClear,
    ])
    expect(firstResult).toMatchObject({ generation: 2 })
    expect(secondResult).toMatchObject({ generation: 2 })
  } finally {
    await runner.close()
  }
})
