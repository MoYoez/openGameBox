// 第一人称探索示例：WASD 移动，按住鼠标拖动转动视角，中央的灯塔模型持续旋转。
import * as THREE from 'three'

const canvas = document.querySelector('canvas')
// 保留绘制缓冲，指哪改哪才能从 canvas 截图。
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(window.devicePixelRatio)

const scene = new THREE.Scene()
scene.background = new THREE.Color('#b9c7c9')
scene.fog = new THREE.Fog('#b9c7c9', 20, 70)

const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200)
camera.position.set(0, 1.7, 12)

scene.add(new THREE.HemisphereLight('#eef4f2', '#4a5a4c', 1.2))
const sun = new THREE.DirectionalLight('#fff4d6', 2)
sun.position.set(8, 14, 6)
scene.add(sun)

const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: '#7d9277' }))
ground.name = '地面'
ground.rotation.x = -Math.PI / 2
scene.add(ground)

const tower = new THREE.Group()
tower.name = '灯塔'
const body = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.3, 6, 24), new THREE.MeshStandardMaterial({ color: '#eae4d6' }))
body.name = '塔身'
body.position.y = 3
const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1, 1.4), new THREE.MeshStandardMaterial({ color: '#a7482e', emissive: '#5a1d10' }))
lamp.name = '灯室'
lamp.position.y = 6.5
tower.add(body, lamp)
scene.add(tower)

const rockMaterial = new THREE.MeshStandardMaterial({ color: '#5d6b63' })
for (let i = 0; i < 24; i++) {
  const angle = (i / 24) * Math.PI * 2
  const distance = 8 + (i % 5) * 4
  const size = 0.6 + (i % 3) * 0.5
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(size), rockMaterial)
  rock.name = `石头 ${i + 1}`
  rock.position.set(Math.cos(angle) * distance, size * 0.6, Math.sin(angle) * distance)
  scene.add(rock)
}

const WALK_SPEED = 5
const LOOK_SPEED = 0.004
const keys = new Set()
let yaw = 0
let pitch = 0
let dragging = false

window.addEventListener('keydown', event => keys.add(event.code))
window.addEventListener('keyup', event => keys.delete(event.code))
canvas.addEventListener('pointerdown', event => { canvas.focus(); dragging = true; canvas.setPointerCapture(event.pointerId) })
canvas.addEventListener('pointerup', () => { dragging = false })
canvas.addEventListener('pointermove', event => {
  if (!dragging) return
  yaw -= event.movementX * LOOK_SPEED
  pitch = Math.max(-1.2, Math.min(1.2, pitch - event.movementY * LOOK_SPEED))
})

function resize() {
  const { clientWidth: w, clientHeight: h } = canvas
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
}
window.addEventListener('resize', resize)
resize()

const timer = new THREE.Timer()
const forward = new THREE.Vector3()
const side = new THREE.Vector3()
renderer.setAnimationLoop(time => {
  timer.update(time)
  const dt = Math.min(timer.getDelta(), 0.05)
  tower.rotation.y += dt * 0.4
  camera.rotation.set(pitch, yaw, 0, 'YXZ')
  forward.set(-Math.sin(yaw), 0, -Math.cos(yaw))
  side.set(-forward.z, 0, forward.x)
  const step = WALK_SPEED * dt
  if (keys.has('KeyW')) camera.position.addScaledVector(forward, step)
  if (keys.has('KeyS')) camera.position.addScaledVector(forward, -step)
  if (keys.has('KeyD')) camera.position.addScaledVector(side, step)
  if (keys.has('KeyA')) camera.position.addScaledVector(side, -step)
  renderer.render(scene, camera)
})
