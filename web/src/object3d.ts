import { Raycaster, Vector2, Vector3, Matrix4, Box3 } from 'three'
import type { BatchedMesh, Camera, InstancedMesh, Intersection, Material, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, SkinnedMesh, Sprite } from 'three'
import type { Object3DInfo, ObjectNode, Point3, SourceLine } from './api'

// lineReach is how far from a line or point, in world units, a click still hits it.
const lineReach = 0.1
// boxPadding, in CSS pixels, keeps the box of a flat object visible.
const boxPadding = 4
const codeLimit = 200

// PickHook is what the play page's script (internal/repo/bridge.go) keeps about the game's Three.js objects.
interface PickHook {
  created: WeakMap<Object3D, Error>
  added: WeakMap<Object3D, Error>
  models: WeakMap<Object3D, string>
  // redraw makes a canvas readable until the current task ends, also when its game is paused.
  redraw: (canvas: HTMLCanvasElement) => void
  renderers: { renderer: { domElement: Element }; views: Map<Object3D, { camera: Camera; at: number }> }[]
}
export const hookOf = (view: Window) => (view as unknown as { openGameBoxPick: PickHook }).openGameBoxPick

export interface Hit {
  object: Object3D
  scene: Object3D
  intersection: Intersection
  matrix: Matrix4
  // The object's box on the game screen, in CSS pixels.
  area: DOMRect
}

const materialOf = ({ object, face }: Intersection) => {
  const { material } = object as Mesh
  return Array.isArray(material) ? material[face!.materialIndex] : material
}
const drawn = (material: Material) => material.visible && !(material.transparent && material.opacity === 0)
const visible = (object: Object3D | null): boolean => !object || (object.visible && visible(object.parent))

// hitObject finds the front visible object under a point of a canvas, among the scenes in its latest frame.
export function hitObject(view: Window, canvas: Element, point: { x: number; y: number }): Hit | undefined {
  const source = hookOf(view).renderers.find(item => item.renderer.domElement === canvas)
  if (!source) return undefined
  const screen = canvas.getBoundingClientRect()
  const spot = new Vector2((point.x - screen.left) / screen.width * 2 - 1, 1 - (point.y - screen.top) / screen.height * 2)
  const latest = Math.max(...[...source.views.values()].map(item => item.at))
  // A scene drawn later, such as a HUD, lies over the ones before it.
  for (const [scene, { camera, at }] of [...source.views].reverse()) {
    if (at !== latest) continue
    const ray = new Raycaster()
    ray.layers.mask = camera.layers.mask
    ray.params.Line.threshold = lineReach
    ray.params.Points.threshold = lineReach
    ray.setFromCamera(spot, camera)
    const intersection = ray.intersectObject(scene).find(item => visible(item.object) && drawn(materialOf(item)))
    if (!intersection) continue
    const matrix = matrixOf(intersection)
    return { object: intersection.object, scene, intersection, matrix, area: areaOf(intersection, matrix, camera, screen) }
  }
  return undefined
}

// matrixOf places the hit object in the world; an instance has its own place within its mesh.
function matrixOf({ object, instanceId, batchId }: Intersection) {
  const matrix = new Matrix4()
  if ((object as InstancedMesh).isInstancedMesh) (object as InstancedMesh).getMatrixAt(instanceId!, matrix)
  if ((object as BatchedMesh).isBatchedMesh) (object as BatchedMesh).getMatrixAt(batchId!, matrix)
  return matrix.premultiply(object.matrixWorld)
}

function boundsOf({ object, batchId }: Intersection) {
  if ((object as BatchedMesh).isBatchedMesh) {
    const batch = object as BatchedMesh
    return batch.getBoundingBoxAt(batch.getGeometryIdAt(batchId!), new Box3())!
  }
  if ((object as SkinnedMesh).isSkinnedMesh) {
    const mesh = object as SkinnedMesh
    mesh.computeBoundingBox()
    return mesh.boundingBox
  }
  const { geometry } = object as Mesh
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  return geometry.boundingBox!
}

// areaOf is the object's bounding box as seen on screen, cut at the camera's near plane and the canvas.
function areaOf(intersection: Intersection, matrix: Matrix4, camera: Camera, screen: DOMRect) {
  const toView = camera.matrixWorldInverse
  let corners: Vector3[]
  if ((intersection.object as Sprite).isSprite) {
    const center = new Vector3().setFromMatrixPosition(matrix).applyMatrix4(toView)
    const size = new Vector3().setFromMatrixScale(matrix)
    corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => center.clone().add(new Vector3((i & 1 ? 0.5 : -0.5) * size.x, (i & 2 ? 0.5 : -0.5) * size.y, 0)))
  } else {
    const { min, max } = boundsOf(intersection)
    corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(matrix).applyMatrix4(toView))
  }
  const near = -(camera as PerspectiveCamera).near
  const points = corners.filter(corner => corner.z <= near)
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
    const a = corners[i], b = corners[i | bit]
    if (a.z > near !== b.z > near) points.push(a.clone().lerp(b, (near - a.z) / (b.z - a.z)))
  }
  const xs: number[] = [], ys: number[] = []
  for (const point of points) {
    point.applyMatrix4(camera.projectionMatrix)
    xs.push(screen.left + (point.x + 1) / 2 * screen.width)
    ys.push(screen.top + (1 - point.y) / 2 * screen.height)
  }
  const left = Math.max(screen.left, Math.min(...xs) - boxPadding), right = Math.min(screen.right, Math.max(...xs) + boxPadding)
  const top = Math.max(screen.top, Math.min(...ys) - boxPadding), bottom = Math.min(screen.bottom, Math.max(...ys) + boxPadding)
  return new DOMRect(left, top, right - left, bottom - top)
}

// Script is one file of the build: the lines of its source map, or its own text when it has none.
interface SourceMap { sources: string[]; sourcesContent: string[]; mappings: string }
type Script = { map: SourceMap; lines: number[][][] } | { text: string[] }
const scripts = new Map<string, Script>()

const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// decode turns the mappings of a source map into, per built line, [built column, source, line, column] entries.
function decode(mappings: string) {
  let source = 0, line = 0, column = 0
  return mappings.split(';').map(text => {
    let built = 0
    const entries: number[][] = []
    for (const segment of text.split(',')) {
      const fields: number[] = []
      let value = 0, shift = 0
      for (const char of segment) {
        const digit = digits.indexOf(char)
        value += (digit & 31) << shift
        if (digit & 32) shift += 5
        else {
          fields.push(value & 1 ? -(value >> 1) : value >> 1)
          value = shift = 0
        }
      }
      if (fields.length === 0) continue
      built += fields[0]
      if (fields.length === 1) continue
      source += fields[1]
      line += fields[2]
      column += fields[3]
      entries.push([built, source, line, column])
    }
    return entries
  })
}

async function readFile(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`读取 ${new URL(url).pathname} 失败（${response.status}）`)
  return response
}

async function loadScript(url: string): Promise<Script> {
  const known = scripts.get(url)
  if (known) return known
  const response = await fetch(url + '.map')
  let script: Script
  if (response.status === 404) script = { text: (await (await readFile(url)).text()).split('\n') }
  else if (!response.ok) throw new Error(`读取 sourcemap 失败（${response.status}）`)
  else {
    const map: SourceMap = await response.json()
    script = { map, lines: decode(map.mappings) }
  }
  scripts.set(url, script)
  return script
}

// sourceLines reads the game's own places out of a call stack, leaving out the libraries it calls through.
async function sourceLines(view: Window, error?: Error) {
  const found: SourceLine[] = []
  if (!error) return found
  const base = new URL('.', view.location.href).href
  for (const [, url, row, col] of error.stack!.matchAll(/(https?:\/\/[^\s()]+?\.m?js):(\d+):(\d+)/g)) {
    if (!url.startsWith(base)) continue
    const script = await loadScript(url)
    const column = Number(col) - 1
    if ('text' in script) {
      const code = script.text[Number(row) - 1].slice(Math.max(0, column - codeLimit / 2), column + codeLimit / 2).trim()
      found.push({ path: url.slice(base.length), line: Number(row), column: Number(col), code, built: true })
      continue
    }
    const entry = script.lines[Number(row) - 1].filter(item => item[0] <= column).at(-1)
    if (!entry) continue
    const [, source, line, sourceColumn] = entry
    const path = script.map.sources[source]
    if (path.includes('node_modules/')) continue
    const code = script.map.sourcesContent[source].split('\n')[line].trim().slice(0, codeLimit)
    // Sources are relative to the map inside the output folder, so what follows the ../ is the path in the project.
    found.push({ path: path.replace(/^(\.{1,2}\/)+/, ''), line: line + 1, column: sourceColumn + 1, code })
  }
  return found
}

const toPoint = ({ x, y, z }: Vector3): Point3 => [x, y, z].map(value => Number(value.toFixed(3))) as Point3

// describeObject tells what the hit object is and where in the source it and its parents come from.
export async function describeObject(view: Window, { object, scene, intersection, matrix }: Hit): Promise<Omit<Object3DInfo, 'box'>> {
  const { created, added, models } = hookOf(view)
  const { geometry } = object as Mesh
  const { color, map } = materialOf(intersection) as MeshStandardMaterial
  const parameters = (geometry as { parameters?: Record<string, unknown> }).parameters ?? {}
  const image = map?.image as { currentSrc?: string } | undefined
  const info = {
    name: object.name, type: object.type, geometry: geometry.type,
    parameters: Object.fromEntries(Object.entries(parameters).filter((entry): entry is [string, number] => typeof entry[1] === 'number')),
    color: color && `#${color.getHexString()}`,
    texture: image?.currentSrc || map?.name || undefined,
    instance: intersection.instanceId ?? intersection.batchId,
    position: toPoint(new Vector3().setFromMatrixPosition(matrix)), point: toPoint(intersection.point),
  }
  const parents: Object3D[] = []
  for (let node = object; node !== scene; node = node.parent!) parents.push(node)
  const model = parents.map(node => models.get(node)).find(url => url)
  const chain: ObjectNode[] = []
  for (const node of parents) {
    chain.push({ name: node.name, type: node.type, created: await sourceLines(view, created.get(node)), added: await sourceLines(view, added.get(node)) })
  }
  return { ...info, model, chain }
}
