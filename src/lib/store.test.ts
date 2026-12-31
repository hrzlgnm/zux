// Copyright 2026 hrzlgnm
// SPDX-License-Identifier: MIT

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { get } from 'svelte/store'

vi.mock('./api', () => ({
  browseMany: vi.fn().mockResolvedValue(undefined),
  browseTypes: vi.fn().mockResolvedValue(undefined),
  stopBrowse: vi.fn().mockResolvedValue(undefined),
  localNetworkStatus: vi.fn().mockResolvedValue('granted'),
  onServiceResolved: vi.fn(),
  onServiceTypeFound: vi.fn(),
  onServiceRemoved: vi.fn(),
  onInterfacesChanged: vi.fn(),
  onDaemonStatusChanged: vi.fn(),
  subscribeInterfaces: vi.fn().mockResolvedValue(undefined),
  subscribeDaemonStatus: vi.fn().mockResolvedValue(undefined),
  linkLocalOnly: vi.fn().mockResolvedValue(true),
}))

const tauriMocks = vi.hoisted(() => ({ isTauri: true }))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => tauriMocks.isTauri,
}))

vi.mock('@tauri-apps/api/app', () => ({ setTheme: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTheme: vi.fn() }),
}))

const storeData = vi.hoisted(() => ({ data: new Map<string, unknown>() }))

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: () =>
      Promise.resolve({
        get: (key: string) => Promise.resolve(storeData.data.get(key) ?? null),
        set: (key: string, value: unknown) => {
          storeData.data.set(key, value)
          return Promise.resolve()
        },
        save: () => Promise.resolve(),
      }),
  },
}))

import {
  graphNodes,
  graphEdges,
  serviceTypes,
  localAddresses,
  clearGraph,
  enqueueMdnsEvent,
  clearMdnsEventQueue,
  enqueueBrowseType,
  normalizeLocalIp,
  refreshLocalFlags,
  PHONE_SERVICE_TYPES,
  discoveryMode,
  startDiscovery,
  switchDiscoveryMode,
  localNetworkAccess,
  initDiscoveryMode,
  setDiscoveryMode,
  resetDiscoveryModeResolved,
  daemonStatus,
  defaultPhysicsConfig,
  initDaemonStatus,
} from './store'
import type { DaemonStatus } from './api'

function discovered(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inst._http._tcp.local.',
    name: 'inst',
    service_type: '_http._tcp.local.',
    sub_types: [],
    hostname: 'host.local.',
    port: 80,
    addresses: [{ ip: '192.168.1.2', interfaces: ['eth0'] }],
    txt: {},
    urls: [],
    ...overrides,
  }
}

describe('mdns event batching', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearGraph()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('flushes queued events after 50ms', () => {
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    expect(get(serviceTypes).size).toBe(0)
    vi.advanceTimersByTime(50)
    expect(get(serviceTypes).has('_http._tcp.local.')).toBe(true)
    expect(get(graphNodes).has('type:_http._tcp.local.')).toBe(true)
  })

  it('shows one type node when a type is announced in mixed case', () => {
    const announced = '_FC9F5ED42C8A._tcp.local.'
    const resolvedType = announced.toLowerCase()
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: announced } })
    enqueueMdnsEvent({ type: 'service-added', data: discovered({ service_type: resolvedType }) })
    vi.advanceTimersByTime(50)
    const types = [...get(graphNodes).values()].filter((n) => n.group === 'service-type')
    expect(types.map((n) => n.label)).toEqual(['_FC9F5ED42C8A._tcp'])
    const edge = [...get(graphEdges).values()].find((e) => e.id.startsWith('e:ti:'))
    expect(edge?.from).toBe(types[0].id)
    // Restarting browses these, which only works in the announced case.
    expect(get(serviceTypes)).toContain(announced)
  })

  it('flushes early at 200 queued events', () => {
    for (let i = 0; i < 200; i++) {
      enqueueMdnsEvent({
        type: 'service-added',
        data: discovered({ id: `inst${i}._http._tcp.local.`, name: `inst${i}` }),
      })
    }
    expect(get(graphNodes).size).toBeGreaterThan(0)
  })

  it('preserves add then remove ordering within one batch', () => {
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    enqueueMdnsEvent({
      type: 'service-removed',
      data: { id: 'inst', service_type: '_http._tcp.local.' },
    })
    vi.advanceTimersByTime(50)
    const node = get(graphNodes).get('inst:inst:_http._tcp.local.')
    expect(node?.offline).toBe(true)
  })

  it('updates the subtypes of an instance when it resolves again', () => {
    const subTypes = () => get(graphNodes).get('inst:inst:_http._tcp.local.')?.subTypes
    const printer = '_printer._sub._http._tcp.local.'
    enqueueMdnsEvent({ type: 'service-added', data: discovered({ sub_types: [printer] }) })
    vi.advanceTimersByTime(50)
    expect(subTypes()).toEqual([printer])
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    expect(subTypes()).toEqual([])
  })

  it('groups browseMany calls per flush', async () => {
    const api = await import('./api')
    vi.mocked(api.browseMany).mockClear()
    enqueueBrowseType('_http._tcp.local.')
    enqueueBrowseType('_ssh._tcp.local.')
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    vi.advanceTimersByTime(50)
    expect(api.browseMany).toHaveBeenCalled()
    const callArgs = vi.mocked(api.browseMany).mock.calls[0]?.[0]
    expect(callArgs).toEqual(expect.arrayContaining(['_http._tcp.local.', '_ssh._tcp.local.']))
  })

  it('clears a pending batch without flushing', () => {
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    clearMdnsEventQueue()
    vi.advanceTimersByTime(50)
    expect(get(serviceTypes).size).toBe(0)
  })
})

describe('phone discovery mode', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearGraph()
    discoveryMode.set('all')
    resetDiscoveryModeResolved()
    storeData.data.clear()
    tauriMocks.isTauri = true
    localNetworkAccess.set('granted')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('lists nearby-sharing and wireless-debugging types only', () => {
    expect(PHONE_SERVICE_TYPES).toEqual([
      '_companion-link._tcp.local.',
      '_apple-mobdev2._tcp.local.',
      '_adb-tls-connect._tcp.local.',
      '_adb-tls-pairing._tcp.local.',
      '_adb._tcp.local.',
      '_FC9F5ED42C8A._tcp.local.',
    ])
  })

  it('browses all types by default', async () => {
    const api = await import('./api')
    vi.mocked(api.browseTypes).mockClear()
    vi.mocked(api.browseMany).mockClear()
    discoveryMode.set('all')
    await startDiscovery()
    expect(api.browseTypes).toHaveBeenCalled()
    expect(api.browseMany).not.toHaveBeenCalled()
  })

  it('browses only phone types in phones mode', async () => {
    const api = await import('./api')
    vi.mocked(api.browseTypes).mockClear()
    vi.mocked(api.browseMany).mockClear()
    discoveryMode.set('phones')
    await startDiscovery()
    expect(api.browseTypes).not.toHaveBeenCalled()
    expect(api.browseMany).toHaveBeenCalledWith(PHONE_SERVICE_TYPES)
  })

  it('switching mode clears the graph and restarts discovery', async () => {
    const api = await import('./api')
    vi.mocked(api.browseMany).mockClear()
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    vi.advanceTimersByTime(50)
    expect(get(serviceTypes).size).toBe(1)
    await switchDiscoveryMode('phones')
    expect(get(discoveryMode)).toBe('phones')
    expect(get(serviceTypes).size).toBe(0)
    expect(api.browseMany).toHaveBeenCalledWith(PHONE_SERVICE_TYPES)
  })

  it('switching to the current mode does not restart browsing', async () => {
    const api = await import('./api')
    vi.mocked(api.browseMany).mockClear()
    vi.mocked(api.browseTypes).mockClear()
    discoveryMode.set('all')
    await switchDiscoveryMode('all')
    expect(api.browseMany).not.toHaveBeenCalled()
    expect(api.browseTypes).not.toHaveBeenCalled()
  })

  it('switching while blocked stores the mode without clearing', async () => {
    const api = await import('./api')
    vi.mocked(api.browseMany).mockClear()
    localNetworkAccess.set('denied')
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    vi.advanceTimersByTime(50)
    expect(get(serviceTypes).size).toBe(1)
    await switchDiscoveryMode('phones')
    expect(get(discoveryMode)).toBe('phones')
    expect(get(serviceTypes).size).toBe(1)
    expect(api.browseMany).not.toHaveBeenCalled()
  })

  it('applies the pending reset when access returns', async () => {
    const api = await import('./api')
    vi.mocked(api.browseMany).mockClear()
    localNetworkAccess.set('denied')
    enqueueMdnsEvent({ type: 'service-type-added', data: { service_type: '_http._tcp.local.' } })
    vi.advanceTimersByTime(50)
    expect(get(serviceTypes).size).toBe(1)
    await switchDiscoveryMode('phones')
    expect(get(serviceTypes).size).toBe(1)
    localNetworkAccess.set('granted')
    await startDiscovery()
    expect(get(serviceTypes).size).toBe(0)
    expect(api.browseMany).toHaveBeenCalledWith(PHONE_SERVICE_TYPES)
  })

  it('init applies the saved mode when untouched', async () => {
    storeData.data.set('discoveryMode', 'phones')
    await initDiscoveryMode()
    expect(get(discoveryMode)).toBe('phones')
  })

  it('init does not clobber a choice made while loading', async () => {
    storeData.data.set('discoveryMode', 'all')
    setDiscoveryMode('phones')
    await initDiscoveryMode()
    expect(get(discoveryMode)).toBe('phones')
  })

  it('toggle in browser preview reseeds the sample graph', async () => {
    tauriMocks.isTauri = false
    const api = await import('./api')
    vi.mocked(api.browseMany).mockClear()
    await switchDiscoveryMode('phones')
    expect(get(discoveryMode)).toBe('phones')
    expect(api.browseMany).not.toHaveBeenCalled()
    expect(get(graphNodes).size).toBeGreaterThan(0)
    expect(get(serviceTypes).size).toBeGreaterThan(0)
  })
})

describe('local device highlighting', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearGraph()
    localAddresses.set(new Set())
  })

  afterEach(() => {
    vi.useRealTimers()
    localAddresses.set(new Set())
  })

  it('normalizes IPs for comparison', () => {
    expect(normalizeLocalIp('FE80::1%eth0')).toBe('fe80::1')
    expect(normalizeLocalIp('192.168.1.2')).toBe('192.168.1.2')
  })

  it('flags instance, host, and address nodes overlapping local interfaces', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    const nodes = get(graphNodes)
    expect(nodes.get('inst:inst:_http._tcp.local.')?.isLocal).toBe(true)
    expect(nodes.get('host:host.local.')?.isLocal).toBe(true)
    expect(nodes.get('addr:192.168.1.2')?.isLocal).toBe(true)
  })

  it('gives local nodes a thick border and glow, remote nodes neither', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    const nodes = get(graphNodes)
    const local = nodes.get('host:host.local.')
    expect(local?.borderWidth).toBe(4)
    expect(local?.shadow).toMatchObject({ enabled: true, size: 12 })
    enqueueMdnsEvent({
      type: 'service-added',
      data: discovered({
        id: 'remote._http._tcp.local.',
        name: 'remote',
        hostname: 'remote.local.',
        addresses: [{ ip: '192.168.1.99', interfaces: ['eth0'] }],
      }),
    })
    vi.advanceTimersByTime(50)
    const after = get(graphNodes)
    expect(after.get('host:remote.local.')?.borderWidth).toBeUndefined()
    expect(after.get('host:remote.local.')?.shadow).toBeUndefined()
  })

  it('leaves remote services unflagged', () => {
    localAddresses.set(new Set(['10.0.0.1']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    const nodes = get(graphNodes)
    expect(nodes.get('inst:inst:_http._tcp.local.')?.isLocal).toBe(false)
    expect(nodes.get('host:host.local.')?.isLocal).toBe(false)
    expect(nodes.get('addr:192.168.1.2')?.isLocal).toBe(false)
  })

  it('re-evaluates flags when interfaces change', () => {
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    expect(get(graphNodes).get('host:host.local.')?.isLocal).toBe(false)
    localAddresses.set(new Set(['192.168.1.2']))
    refreshLocalFlags()
    expect(get(graphNodes).get('host:host.local.')?.isLocal).toBe(true)
    expect(get(graphNodes).get('host:host.local.')?.borderWidth).toBe(4)
    expect(get(graphNodes).get('addr:192.168.1.2')?.isLocal).toBe(true)
    localAddresses.set(new Set(['10.0.0.1']))
    refreshLocalFlags()
    expect(get(graphNodes).get('host:host.local.')?.isLocal).toBe(false)
    expect(get(graphNodes).get('host:host.local.')?.borderWidth).toBeUndefined()
  })

  it('keeps a mixed local/remote host flagged local', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    enqueueMdnsEvent({
      type: 'service-added',
      data: discovered({
        id: 'other._http._tcp.local.',
        name: 'other',
        addresses: [{ ip: '192.168.1.99', interfaces: ['eth0'] }],
      }),
    })
    vi.advanceTimersByTime(50)
    const nodes = get(graphNodes)
    expect(nodes.get('host:host.local.')?.isLocal).toBe(true)
    expect(nodes.get('inst:other:_http._tcp.local.')?.isLocal).toBe(false)
  })

  it('drops withdrawn host addresses when a service re-resolves', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    expect(get(graphNodes).get('host:host.local.')?.isLocal).toBe(true)
    enqueueMdnsEvent({
      type: 'service-added',
      data: discovered({ addresses: [{ ip: '192.168.1.5', interfaces: ['eth0'] }] }),
    })
    vi.advanceTimersByTime(50)
    const host = get(graphNodes).get('host:host.local.')
    expect(host?.addresses?.map((a) => a.ip)).toEqual(['192.168.1.5'])
    expect(host?.isLocal).toBe(false)
  })

  it('rebuilds host addresses from live sibling instances', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    enqueueMdnsEvent({
      type: 'service-added',
      data: discovered({
        id: 'other._http._tcp.local.',
        name: 'other',
        addresses: [{ ip: '192.168.1.99', interfaces: ['eth0'] }],
      }),
    })
    vi.advanceTimersByTime(50)
    // First instance moves to a new address; the sibling's stays.
    enqueueMdnsEvent({
      type: 'service-added',
      data: discovered({ addresses: [{ ip: '192.168.1.5', interfaces: ['eth0'] }] }),
    })
    vi.advanceTimersByTime(50)
    const host = get(graphNodes).get('host:host.local.')
    expect(host?.addresses?.map((a) => a.ip).sort()).toEqual(['192.168.1.5', '192.168.1.99'])
    expect(host?.isLocal).toBe(false)
  })

  it('keeps the local flag through an offline/online cycle', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    enqueueMdnsEvent({
      type: 'service-removed',
      data: { id: 'inst', service_type: '_http._tcp.local.' },
    })
    vi.advanceTimersByTime(50)
    const offline = get(graphNodes).get('inst:inst:_http._tcp.local.')
    expect(offline?.offline).toBe(true)
    expect(offline?.isLocal).toBe(true)
  })

  it('survives clearGraph so identity persists across rediscovery', () => {
    localAddresses.set(new Set(['192.168.1.2']))
    clearGraph()
    expect(get(localAddresses).has('192.168.1.2')).toBe(true)
    enqueueMdnsEvent({ type: 'service-added', data: discovered() })
    vi.advanceTimersByTime(50)
    expect(get(graphNodes).get('host:host.local.')?.isLocal).toBe(true)
  })
})

describe('daemon status', () => {
  const running: DaemonStatus = {
    status: 'running',
    ipv4_socket: { bound: true, bind_error: null },
    ipv6_socket: { bound: false, bind_error: 'no IPv6' },
    enabled_interfaces: [],
  }

  beforeEach(() => {
    tauriMocks.isTauri = true
    daemonStatus.set(null)
  })

  afterEach(async () => {
    const api = await import('./api')
    vi.mocked(api.onDaemonStatusChanged).mockReset()
    vi.mocked(api.subscribeDaemonStatus).mockReset().mockResolvedValue(undefined)
    daemonStatus.set(null)
  })

  it('stores daemon status events', async () => {
    const api = await import('./api')
    vi.mocked(api.onDaemonStatusChanged).mockImplementation((cb) => {
      cb({ status: running })
      return Promise.resolve(() => {})
    })
    vi.mocked(api.subscribeDaemonStatus).mockResolvedValue(undefined)
    const unlisten = await initDaemonStatus()
    expect(unlisten).toBeTypeOf('function')
    expect(get(daemonStatus)).toEqual(running)
  })

  it('treats a failed subscription as non-fatal', async () => {
    const api = await import('./api')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(api.onDaemonStatusChanged).mockResolvedValue(() => {})
    vi.mocked(api.subscribeDaemonStatus).mockRejectedValue(new Error('queue full'))
    const unlisten = await initDaemonStatus()
    expect(unlisten).toBeTypeOf('function')
    expect(get(daemonStatus)).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      '[zux] failed to subscribe to daemon status:',
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('resolves with null off-device', async () => {
    tauriMocks.isTauri = false
    try {
      const unlisten = await initDaemonStatus()
      expect(unlisten).toBeNull()
      expect(get(daemonStatus)).toBeNull()
    } finally {
      tauriMocks.isTauri = true
    }
  })
})

// Cooldowns, listeners and seen instances live in module state, so these
// suites load a fresh copy of the store for every test.
async function loadStore() {
  vi.resetModules()
  const store = await import('./store')
  const api = vi.mocked(await import('./api'))
  api.browseMany.mockClear()
  api.browseTypes.mockClear()
  api.stopBrowse.mockReset().mockResolvedValue(undefined)
  api.localNetworkStatus.mockReset().mockResolvedValue('granted')
  return { store, api }
}

describe('stats', () => {
  it('counts nodes by group and all edges', async () => {
    vi.useFakeTimers()
    try {
      const { store } = await loadStore()
      store.enqueueMdnsEvent({
        type: 'service-type-added',
        data: { service_type: '_ssh._tcp.local.' },
      })
      store.enqueueMdnsEvent({ type: 'service-added', data: discovered() })
      vi.advanceTimersByTime(50)

      expect(get(store.stats)).toEqual({
        types: 2,
        instances: 1,
        hosts: 1,
        addresses: 1,
        edges: get(store.graphEdges).size,
      })
      expect(get(store.graphEdges).size).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('physics config', () => {
  const saved = { ...defaultPhysicsConfig, springLength: 200 }

  beforeEach(() => storeData.data.set('physicsConfig', saved))
  afterEach(() => storeData.data.clear())

  it('restores the saved config', async () => {
    const { store } = await loadStore()

    await store.initPhysicsConfig()

    expect(get(store.physicsConfig)).toEqual(saved)
  })

  it('keeps a config changed before the saved one was read', async () => {
    const { store } = await loadStore()
    const changed = { ...defaultPhysicsConfig, damping: 0.9 }

    const loading = store.initPhysicsConfig()
    store.physicsConfig.set(changed)
    await loading

    expect(get(store.physicsConfig)).toEqual(changed)
  })
})

describe('theme', () => {
  function stubDocument() {
    const root = { style: { setProperty: vi.fn(), colorScheme: '' } }
    vi.stubGlobal('document', { documentElement: root })
    return root
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    storeData.data.clear()
    tauriMocks.isTauri = true
  })

  it('follows the system theme until a theme is chosen', async () => {
    tauriMocks.isTauri = false
    const root = stubDocument()
    let notify: (event: { matches: boolean }) => void = () => {}
    vi.stubGlobal('window', {
      matchMedia: () => ({
        matches: false,
        addEventListener: (_: string, listener: typeof notify) => (notify = listener),
      }),
    })
    const { store } = await loadStore()

    await store.initTheme()
    expect(root.style.colorScheme).toBe('light')

    notify({ matches: true })
    expect(root.style.colorScheme).toBe('dark')

    store.setTheme('light')
    notify({ matches: false })
    notify({ matches: true })
    expect(root.style.colorScheme).toBe('light')
  })

  it('follows the system theme on webviews with only the legacy listener API', async () => {
    tauriMocks.isTauri = false
    const root = stubDocument()
    let notify: (event: { matches: boolean }) => void = () => {}
    vi.stubGlobal('window', {
      matchMedia: () => ({
        matches: true,
        addListener: (listener: typeof notify) => (notify = listener),
      }),
    })
    const { store } = await loadStore()

    await store.initTheme()
    expect(root.style.colorScheme).toBe('dark')

    notify({ matches: false })
    expect(root.style.colorScheme).toBe('light')
  })

  it('restores the saved theme', async () => {
    storeData.data.set('theme', 'light')
    const { store } = await loadStore()

    await store.initTheme()

    expect(get(store.currentTheme)).toBe('light')
  })

  it('ignores a saved theme that no longer exists', async () => {
    storeData.data.set('theme', 'retired-theme')
    const { store } = await loadStore()
    const initial = get(store.currentTheme)

    await store.initTheme()

    expect(get(store.currentTheme)).toBe(initial)
  })

  it('saves a newly chosen theme', async () => {
    const { store } = await loadStore()
    await store.initTheme()

    store.setTheme('light')

    await vi.waitFor(() => expect(storeData.data.get('theme')).toBe('light'))
  })
})

describe('service type events', () => {
  // Types the store browses once the pending batch is flushed.
  async function browsedAfter(mode: 'all' | 'phones', found: string[]) {
    vi.useFakeTimers()
    try {
      const { store, api } = await loadStore()
      store.discoveryMode.set(mode)
      const unlisten = vi.fn()
      api.onServiceTypeFound.mockResolvedValue(unlisten)
      api.onServiceResolved.mockResolvedValue(unlisten)
      api.onServiceRemoved.mockResolvedValue(unlisten)
      await store.setupEventListeners()
      const notify = api.onServiceTypeFound.mock.lastCall![0]
      for (const service_type of found) {
        notify({ service_type })
        vi.advanceTimersByTime(service_type.startsWith('_flushed') ? 50 : 0)
      }
      vi.advanceTimersByTime(50)
      return api.browseMany.mock.calls.flatMap(([types]) => types)
    } finally {
      vi.useRealTimers()
    }
  }

  it('browses every new type once', async () => {
    const http = '_http._tcp.local.'
    const flushed = '_flushed._tcp.local.'

    expect(await browsedAfter('all', [http, http, flushed, flushed])).toEqual([http, flushed])
  })

  it('skips subtypes', async () => {
    expect(await browsedAfter('all', ['_printer._sub._http._tcp.local.'])).toEqual([])
  })

  it('browses only phone types in phones mode', async () => {
    const phone = PHONE_SERVICE_TYPES[0]

    expect(await browsedAfter('phones', ['_http._tcp.local.', phone])).toEqual([phone])
  })
})

describe('resolved service events', () => {
  // Instances in the graph after `types` resolved one instance each.
  async function resolvedIn(mode: 'all' | 'phones', types: string[]) {
    vi.useFakeTimers()
    try {
      const { store, api } = await loadStore()
      store.discoveryMode.set(mode)
      const unlisten = vi.fn()
      api.onServiceTypeFound.mockResolvedValue(unlisten)
      api.onServiceResolved.mockResolvedValue(unlisten)
      api.onServiceRemoved.mockResolvedValue(unlisten)
      await store.setupEventListeners()
      const notify = api.onServiceResolved.mock.lastCall![0]
      for (const service_type of types) {
        notify({
          service: {
            instance_fullname: `inst.${service_type}`,
            service_type,
            hostname: 'host.local.',
            port: 80,
            addresses: [],
            subtype: null,
            live_subtypes: [],
            txt: [],
            updated_at_micros: '0',
            dead: false,
          },
        })
      }
      vi.advanceTimersByTime(50)
      return [...get(store.graphNodes).values()]
        .filter((n) => n.group === 'instance')
        .map((n) => n.serviceType)
    } finally {
      vi.useRealTimers()
    }
  }

  it('keeps every phone type in phones mode when reported in lowercase', async () => {
    const reported = PHONE_SERVICE_TYPES.map((type) => type.toLowerCase())

    expect(await resolvedIn('phones', reported)).toEqual(reported)
  })

  it('drops other types in phones mode', async () => {
    expect(await resolvedIn('phones', ['_http._tcp.local.'])).toEqual([])
  })
})

describe('restartBrowsing', () => {
  const types = ['_http._tcp.local.']

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 16)' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // A foregrounded phone that knows one type and holds one offline node.
  async function loadSuspendedStore() {
    const loaded = await loadStore()
    const { store } = loaded
    store.localNetworkAccess.set('granted')
    store.serviceTypes.set(new Set(types))
    store.graphNodes.set(
      new Map([['inst', { id: 'inst', label: 'inst', group: 'instance', offline: true }]]),
    )
    return loaded
  }

  type Loaded = Awaited<ReturnType<typeof loadStore>>

  it('stops and browses the known types again', async () => {
    const { store, api } = await loadSuspendedStore()

    await store.restartBrowsing()

    expect(api.stopBrowse).toHaveBeenCalledOnce()
    expect(api.browseMany).toHaveBeenCalledExactlyOnceWith(types)
    expect(api.stopBrowse.mock.invocationCallOrder[0]).toBeLessThan(
      api.browseMany.mock.invocationCallOrder[0],
    )
  })

  it('browses the phone types in phones mode, even before any resolved', async () => {
    const { store, api } = await loadSuspendedStore()
    store.discoveryMode.set('phones')
    store.serviceTypes.set(new Set())

    await store.restartBrowsing()

    expect(api.browseMany).toHaveBeenCalledExactlyOnceWith(PHONE_SERVICE_TYPES)
  })

  it.each<[string, (loaded: Loaded) => void]>([
    ['on desktop', () => vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux)' })],
    ['without network access', ({ store }) => store.localNetworkAccess.set('denied')],
    ['once access was revoked', ({ api }) => api.localNetworkStatus.mockResolvedValue('denied')],
    ['without offline nodes', ({ store }) => store.graphNodes.set(new Map())],
    ['without known service types', ({ store }) => store.serviceTypes.set(new Set())],
  ])('does nothing %s', async (_, arrange) => {
    const loaded = await loadSuspendedStore()
    arrange(loaded)

    await loaded.store.restartBrowsing()

    expect(loaded.api.stopBrowse).not.toHaveBeenCalled()
    expect(loaded.api.browseMany).not.toHaveBeenCalled()
  })

  it('restarts once per cooldown', async () => {
    const { store, api } = await loadSuspendedStore()

    await store.restartBrowsing()
    vi.advanceTimersByTime(4999)
    await store.restartBrowsing()
    expect(api.browseMany).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    await store.restartBrowsing()
    expect(api.browseMany).toHaveBeenCalledTimes(2)
  })

  it('browses again even when stopping fails', async () => {
    const { store, api } = await loadSuspendedStore()
    api.stopBrowse.mockRejectedValue(new Error('not browsing'))

    await store.restartBrowsing()

    expect(api.browseMany).toHaveBeenCalledExactlyOnceWith(types)
  })
})
