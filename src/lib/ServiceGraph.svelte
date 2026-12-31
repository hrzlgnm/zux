<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { SvelteSet, SvelteMap } from 'svelte/reactivity'
  import { get } from 'svelte/store'
  import { Network, type Node, type Edge, type Options, type IdType } from 'vis-network'
  import { DataSet } from 'vis-data'
  import {
    graphNodes,
    graphEdges,
    selectedNodeId,
    physicsConfig,
    filterQuery,
    disabledGroups,
    graphNetwork,
    resolvedTheme,
    themeColors,
    LOCAL_BORDER_WIDTH,
    LOCAL_DEVICE_TITLE,
  } from './store'
  import type { GraphNode, GraphEdge, PhysicsConfig } from './types'

  let container: HTMLDivElement
  let network: Network
  let visNodes = new DataSet<Node>([])
  let visEdges = new DataSet<Edge>([])
  let prevNodeIds = new Set<string>()
  let prevEdgeIds = new Set<string>()
  let prevNodeData = new Map<string, GraphNode>()

  function buildPhysicsOpts(cfg: PhysicsConfig, includeStabilization = false) {
    const isRepulsion = cfg.solver === 'repulsion' || cfg.solver === 'hierarchicalRepulsion'
    return {
      solver: cfg.solver,
      ...(includeStabilization ? { stabilization: { iterations: 200 } } : {}),
      [cfg.solver]: {
        ...(isRepulsion
          ? { nodeDistance: -cfg.gravitationalConstant }
          : { gravitationalConstant: cfg.gravitationalConstant }),
        centralGravity: cfg.centralGravity,
        springLength: cfg.springLength,
        springConstant: cfg.springConstant,
        damping: cfg.damping,
      },
    }
  }

  function buildGraphOptions(): Options {
    const c = themeColors()
    return {
      nodes: {
        font: { face: 'Inter Variable', size: 12, color: c.textPrimary },
        borderWidth: 2,
        shadow: { enabled: true, size: 4 },
      },
      edges: {
        width: 2,
        font: { face: 'Inter Variable', size: 10, color: c.textSecondary, align: 'middle' },
        smooth: { enabled: true, type: 'continuous', roundness: 0.5 },
      },
      groups: {
        'service-type': {
          shape: 'diamond',
          color: { background: c.serviceTypeBg, border: c.serviceTypeBorder },
          font: { color: c.serviceTypeFont, size: 13 },
        },
        instance: {
          shape: 'dot',
          color: { background: c.instanceBg, border: c.instanceBorder },
          font: { color: c.instanceFont },
        },
        host: {
          shape: 'square',
          color: { background: c.hostBg, border: c.hostBorder },
          font: { color: c.hostFont },
        },
        address: {
          shape: 'triangle',
          color: { background: c.addressBg, border: c.addressBorder },
          font: { color: c.addressFont, size: 11 },
        },
      },
      interaction: {
        dragNodes: true,
        dragView: true,
        zoomView: true,
        hover: true,
        tooltipDelay: 200,
      },
      layout: { improvedLayout: true },
    }
  }

  function syncGraph() {
    const nodes = get(graphNodes)
    const edges = get(graphEdges)

    const curNodeIds = new Set(nodes.keys())
    for (const id of prevNodeIds) {
      if (!curNodeIds.has(id)) visNodes.remove(id)
    }
    const addN: GraphNode[] = []
    const updateN: GraphNode[] = []
    for (const [id, n] of nodes) {
      if (!prevNodeIds.has(id)) {
        addN.push(n)
      } else {
        const prev = prevNodeData.get(id)
        if (
          prev &&
          (prev.offline !== n.offline ||
            prev.label !== n.label ||
            prev.isLocal !== n.isLocal ||
            prev.borderWidth !== n.borderWidth ||
            JSON.stringify(prev.color) !== JSON.stringify(n.color) ||
            JSON.stringify(prev.shadow) !== JSON.stringify(n.shadow) ||
            prev.title !== n.title)
        ) {
          updateN.push(n)
        }
      }
    }
    if (addN.length > 0) visNodes.add(addN)
    if (updateN.length > 0) visNodes.updateOnly(updateN)
    prevNodeIds = curNodeIds
    prevNodeData = new Map(nodes)

    const curEdgeIds = new Set(edges.keys())
    for (const id of prevEdgeIds) {
      if (!curEdgeIds.has(id)) visEdges.remove(id)
    }
    const addE: GraphEdge[] = []
    for (const [id, e] of edges) {
      if (!prevEdgeIds.has(id)) addE.push(e)
    }
    if (addE.length > 0) visEdges.add(addE)
    prevEdgeIds = curEdgeIds
    applyVisibility()
  }

  function applyPhysics(cfg: PhysicsConfig) {
    if (!network) return
    network.setOptions({ physics: buildPhysicsOpts(cfg, false) })
  }

  function nodeMatchesQuery(n: GraphNode, q: string): boolean {
    const lower = q.toLowerCase()
    if (n.label.toLowerCase().includes(lower)) return true
    if (n.hostname?.toLowerCase().includes(lower)) return true
    if (n.serviceType?.toLowerCase().includes(lower)) return true
    if (n.subTypes?.some((s) => s.includes(lower))) return true
    if (n.port?.toString().includes(lower)) return true
    if (n.addresses)
      for (const a of n.addresses) {
        if (a.ip.includes(lower)) return true
      }
    if (n.interfaces)
      for (const i of n.interfaces) {
        if (i.toLowerCase().includes(lower)) return true
      }
    if (n.urls)
      for (const u of n.urls) {
        if (u.toLowerCase().includes(lower)) return true
      }
    if (n.txt)
      for (const [k, v] of Object.entries(n.txt)) {
        if (k.toLowerCase().includes(lower) || v.toLowerCase().includes(lower)) return true
      }
    return false
  }

  function applyVisibility() {
    const disabled = get(disabledGroups)
    const q = get(filterQuery)
    const allNodes = get(graphNodes)

    const matchingIds = new SvelteSet<string>()
    if (q.length > 0) {
      for (const n of allNodes.values()) {
        if (nodeMatchesQuery(n, q)) matchingIds.add(n.id)
      }
    }
    const isServiceType = (id: string) => allNodes.get(id)?.group === 'service-type'

    const neighborIds = new SvelteSet<string>(matchingIds)
    if (q.length > 0) {
      const allEdges = get(graphEdges)
      for (const e of allEdges.values()) {
        if (matchingIds.has(e.from) && !matchingIds.has(e.to)) neighborIds.add(e.to)
        if (matchingIds.has(e.to) && !matchingIds.has(e.from)) neighborIds.add(e.from)
      }
      for (const e of allEdges.values()) {
        if (neighborIds.has(e.from) && !matchingIds.has(e.to) && !isServiceType(e.from))
          neighborIds.add(e.to)
        if (neighborIds.has(e.to) && !matchingIds.has(e.from) && !isServiceType(e.to))
          neighborIds.add(e.from)
      }
    }

    const hiddenByNode = new SvelteMap<string, boolean>()
    const nodeUpdates: { id: string; hidden: boolean; physics: boolean }[] = []
    for (const n of allNodes.values()) {
      const hiddenByGroup = disabled.has(n.group)
      let hidden = hiddenByGroup
      if (!hiddenByGroup && q.length > 0) {
        hidden = !neighborIds.has(n.id)
      }
      hiddenByNode.set(n.id, hidden)
      nodeUpdates.push({ id: n.id, hidden, physics: !hidden })
    }
    if (nodeUpdates.length > 0) visNodes.updateOnly(nodeUpdates)

    const edgeUpdates: { id: string; physics: boolean }[] = []
    for (const e of get(graphEdges).values()) {
      const inactive = hiddenByNode.get(e.from) || hiddenByNode.get(e.to)
      edgeUpdates.push({ id: e.id, physics: !inactive })
    }
    if (edgeUpdates.length > 0) visEdges.updateOnly(edgeUpdates)
  }

  function applyGraphTheme() {
    if (!network) return
    const opts = buildGraphOptions()
    network.setOptions({
      nodes: opts.nodes,
      edges: opts.edges,
      groups: opts.groups,
    })
    const c = themeColors()
    const fontMap: Record<string, string> = {
      'service-type': c.serviceTypeFont,
      instance: c.instanceFont,
      host: c.hostFont,
      address: c.addressFont,
    }
    const colorMap: Record<string, { background: string; border: string }> = {
      'service-type': { background: c.serviceTypeBg, border: c.serviceTypeBorder },
      instance: { background: c.instanceBg, border: c.instanceBorder },
      host: { background: c.hostBg, border: c.hostBorder },
      address: { background: c.addressBg, border: c.addressBorder },
    }
    const nodeUpdates: {
      id: string
      color: { background: string; border: string }
      font: { color: string }
      title?: string
      borderWidth?: number
      shadow?:
        boolean | { enabled?: boolean; color?: string; size?: number; x?: number; y?: number }
    }[] = []
    for (const n of get(graphNodes).values()) {
      if (n.offline) {
        nodeUpdates.push({
          id: n.id,
          color: { background: c.offlineBg, border: c.offlineBorder },
          font: { color: c.offlineFont },
          title: n.isLocal ? LOCAL_DEVICE_TITLE : undefined,
          borderWidth: n.isLocal ? LOCAL_BORDER_WIDTH : undefined,
          shadow: undefined,
        })
      } else {
        const fc = fontMap[n.group]
        const bg = colorMap[n.group]
        if (fc && bg) {
          nodeUpdates.push({
            id: n.id,
            color: n.isLocal ? { background: bg.background, border: c.accent } : bg,
            font: { color: fc },
            title: n.isLocal ? LOCAL_DEVICE_TITLE : undefined,
            borderWidth: n.isLocal ? LOCAL_BORDER_WIDTH : undefined,
            shadow: n.isLocal
              ? { enabled: true, color: c.accent, size: 12, x: 0, y: 0 }
              : undefined,
          })
        }
      }
    }
    if (nodeUpdates.length > 0) visNodes.updateOnly(nodeUpdates)

    const edgeUpdates: { id: string; color: string }[] = []
    for (const e of get(graphEdges).values()) {
      const edgeColor = c.edgeTypeInstance
      if (e.id.startsWith('e:ih:')) {
        edgeUpdates.push({ id: e.id, color: c.edgeInstanceHost })
      } else if (e.id.startsWith('e:ha:')) {
        edgeUpdates.push({ id: e.id, color: c.edgeHostAddress })
      } else {
        edgeUpdates.push({ id: e.id, color: edgeColor })
      }
    }
    if (edgeUpdates.length > 0) visEdges.updateOnly(edgeUpdates)
  }

  onMount(() => {
    const options = buildGraphOptions()
    options.physics = buildPhysicsOpts(get(physicsConfig), true)
    network = new Network(container, { nodes: visNodes, edges: visEdges }, options)
    graphNetwork.set(network)

    const ro = new ResizeObserver(() => {
      network.setSize(`${container.offsetWidth}px`, `${container.offsetHeight}px`)
    })
    ro.observe(container)

    network.on('click', (params: { nodes: IdType[] }) => {
      if (params.nodes.length > 0) {
        selectedNodeId.set(params.nodes[0] as string)
      } else {
        selectedNodeId.set(null)
      }
    })

    network.on('deselectNode', () => {
      selectedNodeId.set(null)
    })

    let syncPending = false
    let syncRaf = 0
    let initialSyncDone = false
    function requestSync() {
      if (!initialSyncDone) {
        initialSyncDone = true
        syncGraph()
        return
      }
      if (syncPending) return
      syncPending = true
      syncRaf = requestAnimationFrame(() => {
        syncPending = false
        syncRaf = 0
        syncGraph()
      })
    }

    function flushPendingSync() {
      if (syncRaf) {
        cancelAnimationFrame(syncRaf)
        syncRaf = 0
        syncPending = false
      }
      syncGraph()
    }

    syncGraph()
    initialSyncDone = true

    const unsub1 = graphNodes.subscribe(requestSync)
    const unsub2 = graphEdges.subscribe(requestSync)
    const unsub3 = physicsConfig.subscribe(applyPhysics)
    const unsub4 = filterQuery.subscribe(() => {
      flushPendingSync()
      applyVisibility()
    })
    const unsub5 = disabledGroups.subscribe(() => {
      flushPendingSync()
      applyVisibility()
    })
    const unsub6 = resolvedTheme.subscribe(() => {
      flushPendingSync()
      applyGraphTheme()
    })

    onDestroy(() => {
      unsub1()
      unsub2()
      unsub3()
      unsub4()
      unsub5()
      if (syncRaf) cancelAnimationFrame(syncRaf)
      unsub6()
      ro.disconnect()
      graphNetwork.set(null)
      network?.destroy()
    })
  })
</script>

<div bind:this={container} class="graph-container"></div>

<style>
  .graph-container {
    position: absolute;
    inset: 0;
    background: var(--bg-primary);
  }
  :global(.vis-network) {
    outline: none;
  }
</style>
