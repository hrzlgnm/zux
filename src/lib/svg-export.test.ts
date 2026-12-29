// Copyright 2026 hrzlgnm
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import type { Network } from 'vis-network'
import { saveTextFile } from './api'
import { themeColors } from './store'
import { exportGraphSvg } from './svg-export'

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))
vi.mock('./api', () => ({ saveTextFile: vi.fn() }))

type Options = Record<string, unknown>

interface Graph {
  nodes?: Record<string, { group?: string; options?: Options; at?: { x: number; y: number } }>
  edges?: Array<{ from: string; to: string; options?: Options; via?: { x: number; y: number } }>
}

function network({ nodes = {}, edges }: Graph): Network {
  const entries = Object.entries(nodes)
  return {
    body: {
      nodes: Object.fromEntries(
        entries.map(([id, { group, options }]) => [id, { id, group, options }]),
      ),
      edges:
        edges &&
        Object.fromEntries(
          edges.map(({ from, to, options, via }, id) => [
            id,
            { id, fromId: from, toId: to, options, edgeType: { getViaNode: () => via } },
          ]),
        ),
    },
    getPositions: () =>
      Object.fromEntries(entries.flatMap(([id, { at }]) => (at ? [[id, at]] : []))),
  } as unknown as Network
}

// The SVG written to the path picked in the save dialog.
async function exported(graph: Graph): Promise<string> {
  await exportGraphSvg(network(graph))
  expect(saveTextFile).toHaveBeenCalledOnce()
  return vi.mocked(saveTextFile).mock.calls[0][1]
}

const at = { x: 0, y: 0 }

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(save).mockResolvedValue('/tmp/graph.svg')
  // Text measurement needs a layout engine: pretend every ascent is 10.
  vi.stubGlobal('document', {
    createElementNS: () => ({
      style: {},
      setAttribute: vi.fn(),
      appendChild: vi.fn(),
      getBBox: () => ({ y: -10 }),
      remove: vi.fn(),
    }),
    body: { appendChild: vi.fn() },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('exportGraphSvg', () => {
  it('sizes the canvas around the nodes', async () => {
    const svg = await exported({
      nodes: { a: { at: { x: -100, y: 0 } }, b: { at: { x: 100, y: 50 } } },
    })

    expect(svg).toContain('viewBox="0 0 320 170"')
    expect(svg).toContain('<g transform="translate(160 60)">')
  })

  it.each<[string, Graph]>([
    ['an empty graph', {}],
    ['a graph without positions', { nodes: { a: {} } }],
    ['a graph with only hidden nodes', { nodes: { a: { at, options: { hidden: true } } } }],
  ])('writes nothing for %s', async (_, graph) => {
    await exportGraphSvg(network(graph))

    expect(save).not.toHaveBeenCalled()
    expect(saveTextFile).not.toHaveBeenCalled()
  })

  it('writes nothing when the save dialog is cancelled', async () => {
    vi.mocked(save).mockResolvedValue(null)

    await exportGraphSvg(network({ nodes: { a: { at } } }))

    expect(saveTextFile).not.toHaveBeenCalled()
  })

  it('downloads the file in the browser', async () => {
    vi.mocked(isTauri).mockReturnValue(false)
    const link = { href: '', download: '', click: vi.fn() }
    Object.assign(document, { createElement: () => link })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:graph')
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue()

    await exportGraphSvg(network({ nodes: { a: { at } } }))

    expect(link.click).toHaveBeenCalledOnce()
    expect(link.href).toBe('blob:graph')
    expect(link.download).toMatch(/^zux-graph-.*\.svg$/)
    expect(saveTextFile).not.toHaveBeenCalled()
  })

  it('leaves out hidden and unplaced nodes together with their edges', async () => {
    const svg = await exported({
      nodes: {
        shown: { at, options: { label: 'shown' } },
        hidden: { at, options: { label: 'hidden', hidden: true } },
        unplaced: { options: { label: 'unplaced' } },
      },
      edges: [
        { from: 'shown', to: 'hidden' },
        { from: 'unplaced', to: 'shown' },
      ],
    })

    expect(svg).toContain('>shown</text>')
    expect(svg).not.toContain('>hidden</text>')
    expect(svg).not.toContain('>unplaced</text>')
    expect(svg).not.toContain('<path')
  })

  it('escapes labels', async () => {
    const svg = await exported({ nodes: { a: { at, options: { label: '<TV> & "co"' } } } })

    expect(svg).toContain('&lt;TV&gt; &amp;')
    expect(svg).not.toContain('<TV>')
  })
})

describe('exported nodes', () => {
  it.each([
    ['diamond', '<path d="M 0 -10 L 10 0 L 0 10 L -10 0 Z"'],
    ['square', '<rect x="-10" y="-10" width="20" height="20"'],
    ['triangle', '<path d="M 0 -10 L 11.5 10 L -11.5 10 Z"'],
    ['dot', '<circle cx="0" cy="0" r="10"'],
  ])('draws a %s as %s', async (shape, element) => {
    expect(await exported({ nodes: { a: { at, options: { shape, size: 10 } } } })).toContain(
      element,
    )
  })

  it.each([
    ['service-type', 'serviceTypeBg', 'serviceTypeFont'],
    ['instance', 'instanceBg', 'instanceFont'],
    ['host', 'hostBg', 'hostFont'],
    ['address', 'addressBg', 'addressFont'],
  ] as const)('colours the %s group from the theme', async (group, background, font) => {
    const svg = await exported({ nodes: { a: { at, group } } })

    expect(svg).toContain(`fill="${themeColors()[background]}"`)
    expect(svg).toMatch(new RegExp(`<text [^>]*fill="${themeColors()[font]}"`))
  })

  it('prefers the colours and font of the node over its group', async () => {
    const svg = await exported({
      nodes: {
        a: {
          at,
          group: 'host',
          options: {
            color: { background: '#112233', border: '#445566' },
            font: { color: '#778899', size: 20 },
          },
        },
      },
    })

    expect(svg).toContain('fill="#112233"')
    expect(svg).toContain('stroke="#445566"')
    expect(svg).toMatch(/<text [^>]*font-size="20" fill="#778899"/)
  })

  it('falls back to neutral text without a group or font details', async () => {
    const neutral = /<text [^>]*font-size="12" fill="#e0e0e0"/

    expect(await exported({ nodes: { a: { at }, b: { at, options: { font: {} } } } })).toMatch(
      neutral,
    )
  })

  it.each([
    ['#ff0000', '#cc0000'],
    ['#ffff00', '#cccc00'],
    ['#00ff00', '#00cc00'],
    ['#00ffff', '#00cccc'],
    ['#0000ff', '#0000cc'],
    ['#ff00ff', '#cc00cc'],
    ['#ff0080', '#cc0066'],
    ['#808080', '#666666'],
    ['#000000', '#000000'],
  ])('derives a darker border for %s', async (background, border) => {
    const svg = await exported({ nodes: { a: { at, options: { color: { background } } } } })

    expect(svg).toContain(`stroke="${border}"`)
  })
})

describe('exported edges', () => {
  const nodes = { a: { at }, b: { at: { x: 10, y: 20 } } }

  it.each<[string, Options | undefined, string]>([
    ['defaults', undefined, 'stroke="#78909c" stroke-width="2" fill="none"/>'],
    ['a plain colour', { color: '#123456' }, 'stroke="#123456"'],
    ['a colour object', { color: { color: '#654321' } }, 'stroke="#654321"'],
    ['a width', { width: 5 }, 'stroke-width="5"'],
    ['a dash pattern', { dashes: [8, 3] }, 'stroke-dasharray="8 3"'],
    ['default dashes', { dashes: true }, 'stroke-dasharray="5 5"'],
    ['no dashes', { dashes: false }, 'fill="none"/>'],
  ])('honours %s', async (_, options, attributes) => {
    const svg = await exported({ nodes, edges: [{ from: 'a', to: 'b', options }] })

    expect(svg).toContain('<path d="M 0 0 L 10 20"')
    expect(svg).toContain(attributes)
  })

  it('bends an edge through its via node', async () => {
    const svg = await exported({ nodes, edges: [{ from: 'a', to: 'b', via: { x: 3, y: 4 } }] })

    expect(svg).toContain('<path d="M 0 0 Q 3 4 10 20"')
  })
})
