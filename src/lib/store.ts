// Copyright 2026 hrzlgnm
// SPDX-License-Identifier: MIT

import { writable, derived, get } from 'svelte/store'
import { isTauri } from '@tauri-apps/api/core'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { Store } from '@tauri-apps/plugin-store'
import type { Network } from 'vis-network'
import {
  browseMany,
  browseTypes,
  linkLocalOnly,
  localNetworkStatus,
  onDaemonStatusChanged,
  onInterfacesChanged,
  onServiceRemoved,
  onServiceResolved,
  onServiceTypeFound,
  stopBrowse,
  subscribeDaemonStatus,
  subscribeInterfaces,
} from './api'
import type { DaemonStatus, LocalNetworkState, NetworkInterface } from './api'
import { resolvedToDiscovered, hasOfflineNodes } from './mdns'
import type {
  AddressInfo,
  DiscoveryMode,
  GraphNode,
  GraphEdge,
  PhysicsConfig,
  MdnsEvent,
  ServiceDiscovered,
  Solver,
  ThemeName,
  ThemeColors,
} from './types'
import { themes, defaultTheme, getThemeByName, cssVarMap, isDarkTheme } from './themes'

export const graphNodes = writable<Map<string, GraphNode>>(new Map())
export const graphEdges = writable<Map<string, GraphEdge>>(new Map())
export const graphNetwork = writable<Network | null>(null)
export const selectedNodeId = writable<string | null>(null)
// Found types keep the announced case, which browsing them again needs.
// Resolved services add theirs in lowercase, so a type can be in here twice.
export const serviceTypes = writable<Set<string>>(new Set())
export const filterQuery = writable<string>('')
export const disabledGroups = writable<Set<string>>(new Set(['service-type']))

// Local interface addresses of the discovery device, normalized to
// lowercase without `%scope` suffixes. Services, hosts, and addresses
// overlapping this set are flagged `isLocal` on their graph nodes.
export const localAddresses = writable<Set<string>>(new Set())

// Tooltip for nodes advertised by the device running discovery.
export const LOCAL_DEVICE_TITLE = 'Advertised by this device'

export function normalizeLocalIp(ip: string): string {
  const withoutScope = ip.split('%')[0] ?? ip
  return withoutScope.toLowerCase()
}

function collectInterfaceAddresses(interfaces: NetworkInterface[]): Set<string> {
  const out = new Set<string>()
  for (const iface of interfaces) {
    for (const addr of iface.addresses ?? []) {
      out.add(normalizeLocalIp(addr))
    }
  }
  return out
}

function isLocalService(addresses: AddressInfo[] | undefined, local: Set<string>): boolean {
  if (!addresses) return false
  return addresses.some((a) => local.has(normalizeLocalIp(a.ip)))
}

// Union of address lists keyed by IP with merged interface lists.
function mergeAddressLists(lists: (AddressInfo[] | undefined)[]): AddressInfo[] {
  const byIp = new Map<string, Set<string>>()
  for (const list of lists) {
    for (const a of list ?? []) {
      const ifaces = byIp.get(a.ip) ?? new Set<string>()
      for (const i of a.interfaces) ifaces.add(i)
      byIp.set(a.ip, ifaces)
    }
  }
  return [...byIp.entries()].map(([ip, ifaces]) => ({ ip, interfaces: [...ifaces].sort() }))
}

// The host's address list is rebuilt from its instances' latest addresses
// on every resolve. Unioning with the previous host list would keep
// withdrawn IPs (e.g. after a DHCP change) visible in the detail panel
// and could pin a stale local flag; rebuilding from live instances keeps
// mixed local/remote hosts flagged without going stale.
function liveHostAddresses(
  nodes: Map<string, GraphNode>,
  edges: Map<string, GraphEdge>,
  hId: string,
  currentInstId: string,
  current: AddressInfo[] | undefined,
): AddressInfo[] {
  const lists: (AddressInfo[] | undefined)[] = [current]
  for (const e of edges.values()) {
    if (e.id.startsWith('e:ih:') && e.to === hId && e.from !== currentInstId) {
      lists.push(nodes.get(e.from)?.addresses)
    }
  }
  return mergeAddressLists(lists)
}

export async function initLocalInterfaces(): Promise<UnlistenFn | null> {
  if (!isTauri()) return null
  const apply = (interfaces: NetworkInterface[]) => {
    localAddresses.set(collectInterfaceAddresses(interfaces))
    refreshLocalFlags()
  }
  try {
    const unlisten = await onInterfacesChanged(({ interfaces }) => apply(interfaces))
    try {
      await subscribeInterfaces()
    } catch (e) {
      console.warn('[zux] failed to subscribe to interface changes:', e)
    }
    return unlisten
  } catch (e) {
    console.warn('[zux] failed to listen for interface changes:', e)
    return null
  }
}

// The daemon's status, or `null` until the first `daemon-status-changed`
// event arrives.
export const daemonStatus = writable<DaemonStatus | null>(null)

export async function initDaemonStatus(): Promise<UnlistenFn | null> {
  if (!isTauri()) return null
  try {
    const unlisten = await onDaemonStatusChanged(({ status }) => daemonStatus.set(status))
    try {
      await subscribeDaemonStatus()
    } catch (e) {
      console.warn('[zux] failed to subscribe to daemon status:', e)
    }
    return unlisten
  } catch (e) {
    console.warn('[zux] failed to listen for daemon status:', e)
    return null
  }
}

function refreshLocalFlags() {
  const local = get(localAddresses)
  graphNodes.update((nodes) => {
    for (const n of nodes.values()) {
      let isLocal = false
      if (n.group === 'address') {
        isLocal = local.has(normalizeLocalIp(n.label))
      } else if (n.addresses) {
        isLocal = isLocalService(n.addresses, local)
      }
      if (n.isLocal === isLocal) continue
      const updated = { ...n, isLocal }
      nodes.set(n.id, n.offline ? applyOfflineStyle(updated) : applyOnlineStyle(updated))
    }
    return nodes
  })
}

// Seen instances by fullname: unchanged re-resolves are skipped so the
// graph does not redraw on every update.
const seenInstances = new Map<string, ServiceDiscovered>()

// Batched mDNS event processing: events are queued and flushed together so
// the graph stores update a few times per burst instead of once per event.
// This keeps the UI responsive on large networks.
const BATCH_FLUSH_MS = 50
const BATCH_EARLY_FLUSH_COUNT = 200
const eventQueue: MdnsEvent[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
const pendingBrowseTypes = new Set<string>()

function clearEventQueue() {
  eventQueue.length = 0
  pendingBrowseTypes.clear()
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
}

function scheduleFlush() {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushEvents()
  }, BATCH_FLUSH_MS)
}

function maybeEarlyFlush() {
  if (
    eventQueue.length >= BATCH_EARLY_FLUSH_COUNT ||
    pendingBrowseTypes.size >= BATCH_EARLY_FLUSH_COUNT
  ) {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    flushEvents()
  }
}

export const defaultPhysicsConfig: PhysicsConfig = {
  solver: 'repulsion',
  gravitationalConstant: -100,
  centralGravity: 0.005,
  springLength: 75,
  springConstant: 0.05,
  damping: 0.4,
}

export const physicsConfig = writable<PhysicsConfig>(defaultPhysicsConfig)

const PHYSICS_STORE_FILE = 'physics-config.json'
const PHYSICS_CONFIG_KEY = 'physicsConfig'
const SAVE_DEBOUNCE_MS = 300
const SOLVERS: Solver[] = ['forceAtlas2Based', 'barnesHut', 'repulsion', 'hierarchicalRepulsion']

function loadPhysicsStore() {
  return Store.load(PHYSICS_STORE_FILE)
}

function sanitizePhysicsConfig(raw: unknown): PhysicsConfig {
  const out: PhysicsConfig = { ...defaultPhysicsConfig }
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, unknown>
  if (typeof r.solver === 'string' && SOLVERS.includes(r.solver as Solver)) {
    out.solver = r.solver as Solver
  }
  const num = (
    key: 'gravitationalConstant' | 'centralGravity' | 'springLength' | 'springConstant' | 'damping',
  ) => {
    const v = r[key]
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v
  }
  num('gravitationalConstant')
  num('centralGravity')
  num('springLength')
  num('springConstant')
  num('damping')
  return out
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

function savePhysicsConfig(cfg: PhysicsConfig) {
  if (!isTauri()) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void persistPhysicsConfig(cfg)
  }, SAVE_DEBOUNCE_MS)
}

async function persistPhysicsConfig(cfg: PhysicsConfig) {
  try {
    const store = await loadPhysicsStore()
    await store.set(PHYSICS_CONFIG_KEY, cfg)
    await store.save()
  } catch (e) {
    console.error('[zux] failed to save physics config:', e)
  }
}

function configEquals(a: PhysicsConfig, b: PhysicsConfig): boolean {
  return (
    a.solver === b.solver &&
    a.gravitationalConstant === b.gravitationalConstant &&
    a.centralGravity === b.centralGravity &&
    a.springLength === b.springLength &&
    a.springConstant === b.springConstant &&
    a.damping === b.damping
  )
}

export async function initPhysicsConfig() {
  if (!isTauri()) return
  let firstEmit = true
  physicsConfig.subscribe((cfg) => {
    if (firstEmit) {
      firstEmit = false
      return
    }
    savePhysicsConfig(cfg)
  })
  try {
    const store = await loadPhysicsStore()
    const saved = await store.get<PhysicsConfig>(PHYSICS_CONFIG_KEY)
    if (saved && configEquals(get(physicsConfig), defaultPhysicsConfig)) {
      physicsConfig.set(sanitizePhysicsConfig(saved))
    }
  } catch (e) {
    console.error('[zux] failed to load physics config:', e)
  }
}

export function resetPhysicsConfig() {
  physicsConfig.set({ ...defaultPhysicsConfig })
}

// ── Theme ──────────────────────────────────────────────────────────────────

export const currentTheme = writable<ThemeName>(defaultTheme)

function detectSystemTheme(): 'dark' | 'light' {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'dark'
}

export const systemTheme = writable<'dark' | 'light'>(detectSystemTheme())

export const resolvedTheme = derived([currentTheme, systemTheme], ([$curr, $sys]) => {
  if ($curr === 'system') return getThemeByName($sys)
  return getThemeByName($curr)
})

export const resolvedThemeColors = derived(resolvedTheme, ($t) => $t.colors)

function applyThemeToCss(colors: ThemeColors, resolvedName: string) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  for (const [key, varName] of Object.entries(cssVarMap) as [keyof ThemeColors, string][]) {
    root.style.setProperty(varName, colors[key])
  }
  root.style.colorScheme = isDarkTheme(resolvedName) ? 'dark' : 'light'
}

export function themeColors(): ThemeColors {
  return get(resolvedTheme).colors
}

async function syncWindowTheme(resolvedName: string) {
  if (!isTauri()) return
  const target: 'dark' | 'light' = isDarkTheme(resolvedName) ? 'dark' : 'light'
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().setTheme(target)
  } catch (e) {
    console.warn('[zux] failed to sync window theme:', e)
  }
  try {
    const { setTheme } = await import('@tauri-apps/api/app')
    await setTheme(target)
  } catch {
    // app theme is best-effort; window theme is primary
  }
}

const THEME_STORE_FILE = 'theme-config.json'
const THEME_CONFIG_KEY = 'theme'

let themeStorePromise: Promise<Store> | null = null
let themeSaveChain: Promise<void> = Promise.resolve()

function loadThemeStore(): Promise<Store> {
  if (!themeStorePromise) {
    themeStorePromise = Store.load(THEME_STORE_FILE)
  }
  return themeStorePromise
}

function persistTheme(name: ThemeName) {
  if (!isTauri()) return
  themeSaveChain = themeSaveChain.then(async () => {
    try {
      const store = await loadThemeStore()
      await store.set(THEME_CONFIG_KEY, name)
      await store.save()
    } catch (e) {
      console.error('[zux] failed to save theme config:', e)
    }
  })
}

let systemListenerCleanup: (() => void) | null = null

function setupSystemThemeListener() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  if (systemListenerCleanup) return
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const handler = (e: MediaQueryListEvent | MediaQueryList) => {
    const isDark = 'matches' in e ? e.matches : (e as MediaQueryList).matches
    systemTheme.set(isDark ? 'dark' : 'light')
  }
  if (typeof media.addEventListener === 'function') {
    const listener = (e: MediaQueryListEvent) => handler(e)
    media.addEventListener('change', listener)
    systemListenerCleanup = () => media.removeEventListener('change', listener)
  } else if (
    typeof (media as unknown as { addListener: (cb: (m: MediaQueryList) => void) => void })
      .addListener === 'function'
  ) {
    const m = media as unknown as {
      addListener: (cb: (m: MediaQueryList) => void) => void
      removeListener: (cb: (m: MediaQueryList) => void) => void
    }
    const listener = (m: MediaQueryList) => handler(m)
    m.addListener(listener)
    systemListenerCleanup = () => m.removeListener(listener)
  }
}

export async function initTheme() {
  setupSystemThemeListener()
  const initialResolved = get(resolvedTheme)
  applyThemeToCss(initialResolved.colors, initialResolved.name)
  void syncWindowTheme(initialResolved.name)

  resolvedTheme.subscribe((preset) => {
    applyThemeToCss(preset.colors, preset.name)
    void syncWindowTheme(preset.name)
  })

  let firstEmit = true
  currentTheme.subscribe((name) => {
    if (firstEmit) {
      firstEmit = false
      return
    }
    persistTheme(name)
  })
  if (!isTauri()) return
  try {
    const store = await loadThemeStore()
    const saved = await store.get<ThemeName>(THEME_CONFIG_KEY)
    const isValid =
      saved === 'system' || (typeof saved === 'string' && themes.some((t) => t.name === saved))
    if (isValid && saved) {
      currentTheme.set(saved)
    }
  } catch (e) {
    console.error('[zux] failed to load theme config:', e)
  }
}

export function setTheme(name: ThemeName) {
  currentTheme.set(name)
}

// Set when the mode changes while local-network access is blocked: the
// stale graph is kept for inspection, but must be dropped once access
// returns so old-mode nodes do not linger in the new mode. Reset by
// clearGraph, which starts a fresh discovery session.
let pendingClearOnGrant = false

export function clearGraph() {
  clearEventQueue()
  graphNodes.set(new Map())
  graphEdges.set(new Map())
  selectedNodeId.set(null)
  serviceTypes.set(new Set())
  seenInstances.clear()
  pendingClearOnGrant = false
}

// ── Discovery mode ───────────────────────────────────────────────────────
// `all` enumerates every type via browseTypes; `phones` skips enumeration
// and browses only the types phones advertise for nearby sharing and
// wireless development. Frontend-only: no CLI flag (mobile has no CLI).
// `_FC9F5ED42C8A` is the hashed Quick Share / Nearby Share type. It keeps the
// case devices announce it with, as the daemon matches browsed types exactly.
export const PHONE_SERVICE_TYPES: string[] = [
  '_companion-link._tcp.local.',
  '_apple-mobdev2._tcp.local.',
  '_adb-tls-connect._tcp.local.',
  '_adb-tls-pairing._tcp.local.',
  '_adb._tcp.local.',
  '_FC9F5ED42C8A._tcp.local.',
]

const PHONE_SERVICE_TYPE_SET = new Set(PHONE_SERVICE_TYPES.map((type) => type.toLowerCase()))

// Found types arrive in the announced case, resolved ones in lowercase.
function isPhoneServiceType(serviceType: string): boolean {
  return PHONE_SERVICE_TYPE_SET.has(serviceType.toLowerCase())
}

export const discoveryMode = writable<DiscoveryMode>('all')

const DISCOVERY_STORE_FILE = 'discovery-config.json'
const DISCOVERY_MODE_KEY = 'discoveryMode'

// Tracks whether the mode was already resolved this session (user choice
// or loaded value). Prevents a slow store read at startup from clobbering
// a choice the user made while it was loading.
let discoveryModeResolved = false

function loadDiscoveryStore() {
  return Store.load(DISCOVERY_STORE_FILE)
}

export async function initDiscoveryMode() {
  if (discoveryModeResolved) return
  discoveryModeResolved = true
  if (!isTauri()) return
  try {
    const store = await loadDiscoveryStore()
    const saved = await store.get<DiscoveryMode>(DISCOVERY_MODE_KEY)
    if (saved === 'all' || saved === 'phones') {
      discoveryMode.set(saved)
    }
  } catch (e) {
    console.error('[zux] failed to load discovery mode:', e)
  }
}

let discoverySaveChain: Promise<void> = Promise.resolve()

function persistDiscoveryMode(mode: DiscoveryMode) {
  if (!isTauri()) return
  discoverySaveChain = discoverySaveChain.then(async () => {
    try {
      const store = await loadDiscoveryStore()
      await store.set(DISCOVERY_MODE_KEY, mode)
      await store.save()
    } catch (e) {
      console.error('[zux] failed to save discovery mode:', e)
    }
  })
}

export function setDiscoveryMode(mode: DiscoveryMode) {
  discoveryModeResolved = true
  discoveryMode.set(mode)
  persistDiscoveryMode(mode)
}

// Test hook: resets the startup-resolution marker so init tests start clean.
export function resetDiscoveryModeResolved() {
  discoveryModeResolved = false
}

export const stats = derived([graphNodes, graphEdges], ([$nodes, $edges]) => {
  let types = 0,
    instances = 0,
    hosts = 0,
    addresses = 0
  for (const n of $nodes.values()) {
    if (n.group === 'service-type') types++
    else if (n.group === 'instance') instances++
    else if (n.group === 'host') hosts++
    else if (n.group === 'address') addresses++
  }
  return { types, instances, hosts, addresses, edges: $edges.size }
})

// Found types arrive in the announced case, resolved ones in lowercase.
function typeId(st: string) {
  return `type:${st.toLowerCase()}`
}
function instId(name: string, st: string) {
  return `inst:${name}:${st}`
}
function hostId(h: string) {
  return `host:${h}`
}
function addrId(a: string) {
  return `addr:${a}`
}

function offlineColor() {
  const c = themeColors()
  return { background: c.offlineBg, border: c.offlineBorder }
}

function offlineFont() {
  return { color: themeColors().offlineFont }
}

function onlineColor(group: string): string {
  const c = themeColors()
  switch (group) {
    case 'instance':
      return c.instanceBg
    case 'host':
      return c.hostBg
    case 'address':
      return c.addressBg
    default:
      return c.textPrimary
  }
}

function onlineNodeColor(
  group: string,
  isLocal: boolean | undefined,
): string | { background: string; border: string } {
  const background = onlineColor(group)
  if (!isLocal) return background
  return { background, border: themeColors().accent }
}

function localTitle(isLocal: boolean | undefined): string | undefined {
  return isLocal ? LOCAL_DEVICE_TITLE : undefined
}

// Thick accent-bordered nodes with a glow stand out against the default
// thin group-colored borders; offline nodes keep the grey palette but
// retain the thick border so they stay recognizable as local.
export const LOCAL_BORDER_WIDTH = 4
const LOCAL_SHADOW_SIZE = 12

function localShadow(): NonNullable<GraphNode['shadow']> {
  return { enabled: true, color: themeColors().accent, size: LOCAL_SHADOW_SIZE, x: 0, y: 0 }
}

function styleNode(n: GraphNode): GraphNode {
  const isLocal = n.isLocal ?? false
  if (n.offline) {
    return {
      ...n,
      offline: true,
      color: offlineColor(),
      title: localTitle(isLocal),
      font: offlineFont(),
      borderWidth: isLocal ? LOCAL_BORDER_WIDTH : undefined,
      shadow: undefined,
    }
  }
  return {
    ...n,
    offline: false,
    color: onlineNodeColor(n.group, isLocal),
    title: localTitle(isLocal),
    font: undefined,
    borderWidth: isLocal ? LOCAL_BORDER_WIDTH : undefined,
    shadow: isLocal ? localShadow() : undefined,
  }
}

function applyOfflineStyle(n: GraphNode): GraphNode {
  return styleNode({ ...n, offline: true })
}

function applyOnlineStyle(n: GraphNode): GraphNode {
  return styleNode({ ...n, offline: false })
}

function cascadeOffline() {
  const edges = get(graphEdges)
  graphNodes.update((nodes) => {
    const hostInsts = new Map<string, string[]>()
    const hostAddrs = new Map<string, string[]>()
    for (const [eid, e] of edges) {
      if (eid.startsWith('e:ih:')) {
        const list = hostInsts.get(e.to) || []
        list.push(e.from)
        hostInsts.set(e.to, list)
      } else if (eid.startsWith('e:ha:')) {
        const list = hostAddrs.get(e.from) || []
        list.push(e.to)
        hostAddrs.set(e.from, list)
      }
    }
    for (const [hostId, instIds] of hostInsts) {
      const host = nodes.get(hostId)
      if (!host) continue
      const allOffline =
        instIds.length > 0 &&
        instIds.every((iid) => {
          const inst = nodes.get(iid)
          return inst && inst.offline
        })
      if (allOffline && !host.offline) {
        nodes.set(hostId, applyOfflineStyle(host))
      } else if (!allOffline && host.offline) {
        nodes.set(hostId, applyOnlineStyle(host))
      }
    }
    for (const [hostId, addrIds] of hostAddrs) {
      const host = nodes.get(hostId)
      const hostOffline = host && host.offline
      for (const addrId of addrIds) {
        const addr = nodes.get(addrId)
        if (!addr) continue
        if (hostOffline && !addr.offline) {
          nodes.set(addrId, applyOfflineStyle(addr))
        } else if (!hostOffline && addr.offline) {
          nodes.set(addrId, applyOnlineStyle(addr))
        }
      }
    }
    return nodes
  })
}

function enqueueEvent(p: MdnsEvent) {
  eventQueue.push(p)
  scheduleFlush()
  maybeEarlyFlush()
}

function enqueueServiceType(serviceType: string) {
  if (pendingBrowseTypes.has(serviceType)) return
  pendingBrowseTypes.add(serviceType)
}

function applyServiceTypeAddedToMaps(st: string, nodes: Map<string, GraphNode>) {
  const id = typeId(st)
  if (!nodes.has(id)) {
    nodes.set(id, {
      id,
      label: st.replace('.local.', '').replace(/\.$/, ''),
      group: 'service-type',
      shape: 'diamond',
      size: 25,
      color: themeColors().serviceTypeBg,
    })
  }
}

function applyServiceTypeAdded(st: string) {
  serviceTypes.update((s) => {
    s.add(st)
    return s
  })
  graphNodes.update((m) => {
    applyServiceTypeAddedToMaps(st, m)
    return m
  })
}

function applyServiceAddedToMaps(
  d: ServiceDiscovered,
  nodes: Map<string, GraphNode>,
  edges: Map<string, GraphEdge>,
  types: Set<string>,
) {
  const nId = instId(d.name || d.id, d.service_type)
  const hId = hostId(d.hostname || 'unknown')
  const tId = typeId(d.service_type)
  const local = get(localAddresses)
  // One service's addresses decide its own instance flag; the host flag
  // ORs across every instance sharing the hostname (see union merge
  // below) so a mixed local/remote host does not flap with resolve order.
  const serviceLocal = isLocalService(d.addresses, local)

  if (!types.has(d.service_type)) {
    types.add(d.service_type)
    applyServiceTypeAddedToMaps(d.service_type, nodes)
  }

  const existing = nodes.get(nId)
  if (!existing) {
    nodes.set(
      nId,
      styleNode({
        id: nId,
        label: d.name || d.id.split('.')[0],
        group: 'instance',
        shape: 'dot',
        size: 15,
        isLocal: serviceLocal,
        serviceType: d.service_type,
        subTypes: d.sub_types,
        hostname: d.hostname,
        port: d.port,
        addresses: d.addresses,
        txt: d.txt,
        urls: d.urls,
      }),
    )
  } else {
    // A re-resolve revives an offline instance; a live one keeps its state.
    const updated: GraphNode = {
      ...existing,
      label: d.name || d.id.split('.')[0],
      hostname: d.hostname,
      port: d.port,
      addresses: d.addresses,
      txt: d.txt,
      urls: d.urls,
      subTypes: d.sub_types,
      isLocal: serviceLocal,
    }
    nodes.set(nId, styleNode({ ...updated, offline: false }))
  }
  const prevHost = nodes.get(hId)
  const hostAddresses = liveHostAddresses(nodes, edges, hId, nId, d.addresses)
  const hostLocal = isLocalService(hostAddresses, local)
  if (!prevHost) {
    nodes.set(
      hId,
      styleNode({
        id: hId,
        label: d.hostname.replace('.local.', ''),
        group: 'host',
        shape: 'square',
        size: 20,
        isLocal: hostLocal,
        hostname: d.hostname,
        addresses: hostAddresses,
      }),
    )
  } else {
    nodes.set(
      hId,
      styleNode({
        ...prevHost,
        addresses: hostAddresses,
        isLocal: hostLocal,
        offline: prevHost.offline,
      }),
    )
  }
  if (d.addresses) {
    const ipInterfaces = new Map<string, string[]>()
    for (const a of d.addresses) {
      const existingInterfaces = ipInterfaces.get(a.ip)
      if (existingInterfaces) {
        ipInterfaces.set(a.ip, [...existingInterfaces, ...a.interfaces])
      } else {
        ipInterfaces.set(a.ip, [...a.interfaces])
      }
    }
    for (const [ip, interfaces] of ipInterfaces) {
      const aId = addrId(ip)
      const sorted = [...interfaces].sort()
      const addr = nodes.get(aId)
      const addrLocal = local.has(normalizeLocalIp(ip))
      if (!addr) {
        nodes.set(
          aId,
          styleNode({
            id: aId,
            label: ip,
            group: 'address',
            shape: 'triangle',
            size: 12,
            isLocal: addrLocal,
            interfaces: sorted,
          }),
        )
      } else {
        nodes.set(
          aId,
          styleNode({ ...addr, interfaces: sorted, isLocal: addrLocal, offline: addr.offline }),
        )
      }
    }
  }

  edges.set(`e:ti:${d.service_type}:${nId}`, {
    id: `e:ti:${d.service_type}:${nId}`,
    from: tId,
    to: nId,
    dashes: true,
    color: themeColors().edgeTypeInstance,
  })
  edges.set(`e:ih:${nId}:${hId}`, {
    id: `e:ih:${nId}:${hId}`,
    from: nId,
    to: hId,
    color: themeColors().edgeInstanceHost,
  })
  if (d.addresses) {
    for (const a of d.addresses) {
      const aId = addrId(a.ip)
      const edgeId = `e:ha:${hId}:${aId}`
      if (!edges.has(edgeId)) {
        edges.set(edgeId, {
          id: edgeId,
          from: hId,
          to: aId,
          color: themeColors().edgeHostAddress,
        })
      }
    }
    const currentAddrIds = new Set(d.addresses.map((a) => addrId(a.ip)))
    for (const [eid, e] of edges) {
      if (eid.startsWith(`e:ha:${hId}:`) && !currentAddrIds.has(e.to)) {
        edges.delete(eid)
      }
    }
  }
}

function applyServiceAdded(d: ServiceDiscovered) {
  const nodes = new Map(get(graphNodes))
  const edges = new Map(get(graphEdges))
  const types = new Set(get(serviceTypes))
  applyServiceAddedToMaps(d, nodes, edges, types)
  cleanupOrphanAddressesOnMaps(nodes, edges)
  serviceTypes.set(types)
  graphNodes.set(nodes)
  graphEdges.set(edges)
  cascadeOffline()
}

function applyServiceRemovedToMaps(
  r: { id: string; service_type: string },
  nodes: Map<string, GraphNode>,
) {
  const nId = instId(r.id, r.service_type)
  const node = nodes.get(nId)
  if (node) {
    nodes.set(nId, applyOfflineStyle(node))
  }
}

function cleanupOrphanAddressesOnMaps(
  nodes: Map<string, GraphNode>,
  edges: Map<string, GraphEdge>,
) {
  const connectedAddrs = new Set<string>()
  for (const [, e] of edges) {
    if (e.from.startsWith('host:') && e.to.startsWith('addr:')) {
      connectedAddrs.add(e.to)
    }
  }
  for (const [nid, n] of nodes) {
    if (n.group === 'address' && !connectedAddrs.has(nid)) {
      nodes.delete(nid)
    }
  }
}

function flushEvents() {
  if (eventQueue.length === 0 && pendingBrowseTypes.size === 0) return
  const events = eventQueue.splice(0)
  const browseTypesToRun = [...pendingBrowseTypes]
  pendingBrowseTypes.clear()

  const nodes = new Map(get(graphNodes))
  const edges = new Map(get(graphEdges))
  const types = new Set(get(serviceTypes))

  for (const p of events) {
    if (p.type === 'service-type-added') {
      const st = p.data.service_type
      if (!types.has(st)) {
        types.add(st)
        applyServiceTypeAddedToMaps(st, nodes)
      }
    } else if (p.type === 'service-added') {
      applyServiceAddedToMaps(p.data, nodes, edges, types)
    } else if (p.type === 'service-removed') {
      applyServiceRemovedToMaps(p.data, nodes)
    }
  }

  cleanupOrphanAddressesOnMaps(nodes, edges)
  serviceTypes.set(types)
  graphNodes.set(nodes)
  graphEdges.set(edges)
  cascadeOffline()

  if (browseTypesToRun.length > 0) {
    void browseMany(browseTypesToRun).catch((e) => {
      console.warn('[zux] failed to browse service types:', e)
    })
  }
}

export function setupEventListeners(): Promise<UnlistenFn> {
  console.debug('[zux] setting up event listeners')
  return (async () => {
    let linkLocal = true
    try {
      linkLocal = await linkLocalOnly()
    } catch (e) {
      console.warn('[zux] failed to query address visibility, hiding non-link-local IPv6:', e)
    }
    const unlistenType = await onServiceTypeFound(({ service_type }) => {
      if (service_type.includes('._sub.')) return
      if (get(discoveryMode) === 'phones' && !isPhoneServiceType(service_type)) return
      if (get(serviceTypes).has(service_type)) return
      if (pendingBrowseTypes.has(service_type)) return
      enqueueServiceType(service_type)
      enqueueEvent({ type: 'service-type-added', data: { service_type } })
    })
    const unlistenResolved = await onServiceResolved(({ service }) => {
      if (get(discoveryMode) === 'phones' && !isPhoneServiceType(service.service_type)) return
      const discovered = resolvedToDiscovered(service, linkLocal)
      const prev = seenInstances.get(discovered.id)
      if (prev && JSON.stringify(prev) === JSON.stringify(discovered)) return
      seenInstances.set(discovered.id, discovered)
      enqueueEvent({ type: 'service-added', data: discovered })
    })
    const unlistenRemoved = await onServiceRemoved(({ instance_name }) => {
      // The removal event carries no service type; resolve it through the
      // last resolved state. Unknown fullnames never produced a node, so
      // there is nothing to mark offline.
      const stored = seenInstances.get(instance_name)
      if (!stored) return
      seenInstances.delete(instance_name)
      enqueueEvent({
        type: 'service-removed',
        data: { id: stored.name || stored.id, service_type: stored.service_type },
      })
    })
    return () => {
      unlistenType()
      unlistenResolved()
      unlistenRemoved()
    }
  })()
}

// Local-network access gate (Android 17+ targeting SDK 37). `null` while
// the native state is still being queried, so the blocking panel does not
// flash prematurely. Discovery only starts while granted; anything else
// renders the blocking panel in +page.svelte. Off Android the backend
// always reports granted.
export const localNetworkAccess = writable<LocalNetworkState | null>(null)

export async function initLocalNetworkAccess(): Promise<LocalNetworkState> {
  try {
    const state = await localNetworkStatus()
    localNetworkAccess.set(state)
    return state
  } catch (e) {
    console.warn('[zux] failed to query local network access:', e)
    localNetworkAccess.set('denied')
    return 'denied'
  }
}

export async function startDiscovery(): Promise<void> {
  try {
    // Stop any previously started browsing so a restart never resumes
    // stale browses, then trigger discovery. Phone mode skips type
    // enumeration and browses only phone types directly. Note stopBrowse
    // stops instance browses only: a previous type enumeration keeps
    // running, but its events are ignored in phones mode (see
    // setupEventListeners), so only phone types resolve. This must happen
    // after the service-type-found listener exists, otherwise the initial
    // answers are dropped and the types never show up.
    await stopBrowse()
    // A mode change while blocked defers its reset until access returns.
    if (pendingClearOnGrant) clearGraph()
    if (get(discoveryMode) === 'phones') {
      await browseMany(PHONE_SERVICE_TYPES)
    } else {
      await browseTypes()
    }
  } catch (e) {
    console.warn('[zux] failed to start discovery:', e)
  }
}

// Switches mode and restarts browsing when access is granted. When
// blocked there is no active browsing and nothing to repopulate, so the
// mode is stored without discarding the current graph; the reset is
// applied by startDiscovery once access returns.
export async function switchDiscoveryMode(mode: DiscoveryMode): Promise<void> {
  if (get(discoveryMode) === mode) return
  setDiscoveryMode(mode)
  if (!isTauri()) {
    // Browser preview has no native discovery backend; reseed the sample
    // graph instead of calling into it, so toggling never empties the page.
    clearGraph()
    seedPreviewData()
    return
  }
  if (get(localNetworkAccess) !== 'granted') {
    pendingClearOnGrant = true
    return
  }
  clearGraph()
  await startDiscovery()
}

// Cooldown between restart runs (focus events fire in storms).
const RESTART_COOLDOWN_MS = 5000
let lastRestartAt = 0

// Restarts instance browsing on foregrounding: the querier's query loop
// stalls while suspended (expiring records into offline nodes), and a
// suspended browse can stay wedged after resume, so recycle it.
// stopBrowse keeps service-type discovery; browseMany re-queries every
// known type and still-present instances resolve back online. Mobile-only:
// only suspended phone apps stall this way; desktop foregrounds must not
// recycle browsing. No-op without offline nodes; focus storms share one run.
export async function restartBrowsing(): Promise<void> {
  if (!/Android/i.test(navigator.userAgent)) return
  if (get(localNetworkAccess) !== 'granted') return
  if (!hasOfflineNodes(get(graphNodes))) return
  const now = Date.now()
  if (now - lastRestartAt < RESTART_COOLDOWN_MS) return
  lastRestartAt = now
  // A revocation mid-session silently starves discovery, so surface the
  // blocking panel instead of restarting.
  if ((await initLocalNetworkAccess()) !== 'granted') return
  if (get(discoveryMode) === 'phones') {
    // The phone list is static, so restart even before any type resolved.
    console.debug('[zux] restarting phone browsing after resume')
    await startDiscovery()
    return
  }
  // Nothing known to re-query in full mode.
  if (get(serviceTypes).size === 0) return
  const types = [...get(serviceTypes)]
  console.debug('[zux] restarting instance browsing after resume')
  try {
    await stopBrowse()
  } catch (e) {
    console.warn('[zux] failed to stop browsing for restart:', e)
  }
  try {
    await browseMany(types)
  } catch (e) {
    console.warn('[zux] failed to restart browsing after resume:', e)
  }
}

const PREVIEW_SERVICE_TYPES = [
  '_http._tcp.local.',
  '_mqtt._tcp.local.',
  '_hap._tcp.local.',
  '_ssh._tcp.local.',
  '_airplay._tcp.local.',
  '_printer._tcp.local.',
]

interface PreviewService {
  id: string
  name: string
  service_type: string
  sub_types: string[]
  hostname: string
  port: number
  addresses: { ip: string; interfaces: string[] }[]
  txt: Record<string, string>
  urls: string[]
}

const PREVIEW_SERVICES: PreviewService[] = [
  {
    id: 'Frontend._http._tcp.local.',
    name: 'Frontend',
    service_type: '_http._tcp.local.',
    sub_types: [],
    hostname: 'pi-web.local.',
    port: 8080,
    addresses: [{ ip: '192.168.1.10', interfaces: ['eth0'] }],
    txt: { path: '/app', version: '2.3.1' },
    urls: ['http://pi-web.local:8080/app'],
  },
  {
    id: 'Home Assistant._http._tcp.local.',
    name: 'Home Assistant',
    service_type: '_http._tcp.local.',
    sub_types: [],
    hostname: 'pi-web.local.',
    port: 8123,
    addresses: [{ ip: '192.168.1.10', interfaces: ['eth0'] }],
    txt: { path: '/', api: 'ha' },
    urls: ['http://pi-web.local:8123/'],
  },
  {
    id: 'API Server._http._tcp.local.',
    name: 'API Server',
    service_type: '_http._tcp.local.',
    sub_types: [],
    hostname: 'dev-laptop.local.',
    port: 3000,
    addresses: [{ ip: '192.168.1.23', interfaces: ['wlp2s0'] }],
    txt: {},
    urls: ['http://dev-laptop.local:3000/'],
  },
  {
    id: 'MQTT Broker._mqtt._tcp.local.',
    name: 'MQTT Broker',
    service_type: '_mqtt._tcp.local.',
    sub_types: [],
    hostname: 'nas.local.',
    port: 1883,
    addresses: [{ ip: '192.168.1.5', interfaces: ['eth0'] }],
    txt: {},
    urls: [],
  },
  {
    id: 'Living Room TV._airplay._tcp.local.',
    name: 'Living Room TV',
    service_type: '_airplay._tcp.local.',
    sub_types: [],
    hostname: 'living-room-tv.local.',
    port: 7000,
    addresses: [{ ip: '192.168.1.42', interfaces: ['en0'] }],
    txt: { model: 'TV', deviceid: 'AA:BB:CC:DD:EE:FF' },
    urls: [],
  },
  {
    id: 'Front Door Cam._hap._tcp.local.',
    name: 'Front Door Cam',
    service_type: '_hap._tcp.local.',
    sub_types: [],
    hostname: 'doorbell.local.',
    port: 51827,
    addresses: [{ ip: '192.168.1.44', interfaces: ['wlan0'] }],
    txt: { sf: '0', id: '12:34:56:78:90:AB' },
    urls: [],
  },
  {
    id: 'Raspberry Pi SSH._ssh._tcp.local.',
    name: 'Raspberry Pi SSH',
    service_type: '_ssh._tcp.local.',
    sub_types: [],
    hostname: 'pi-web.local.',
    port: 22,
    addresses: [{ ip: '192.168.1.10', interfaces: ['eth0'] }],
    txt: {},
    urls: [],
  },
  {
    id: 'Laser Printer._printer._tcp.local.',
    name: 'Laser Printer',
    service_type: '_printer._tcp.local.',
    sub_types: [],
    hostname: 'printer.local.',
    port: 631,
    addresses: [{ ip: '192.168.1.60', interfaces: ['eth0'] }],
    txt: { product: 'LaserJet', rp: 'ipp/print' },
    urls: [],
  },
]

export function seedPreviewData() {
  console.debug('[zux] seeding preview data')
  for (const st of PREVIEW_SERVICE_TYPES) {
    applyServiceTypeAdded(st)
  }
  for (const s of PREVIEW_SERVICES) {
    applyServiceAdded(s)
  }
}

export { enqueueEvent as enqueueMdnsEvent }
export { flushEvents as flushMdnsEvents }
export { enqueueServiceType as enqueueBrowseType }
export { clearEventQueue as clearMdnsEventQueue }
export { refreshLocalFlags }
