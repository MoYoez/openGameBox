// 雾岭邮差：左右移动、跳上平台、收集信件，把信送到山顶邮局。
const canvas = document.querySelector('canvas')
const pen = canvas.getContext('2d')
const W = canvas.width
const H = canvas.height

// 游戏属性在 opengamebox.yaml 里声明，试玩时可以在创作室里实时调整。
const config = openGameBox.properties({ gravity: 1500, moveSpeed: 260, jumpSpeed: 620 })
const PLAYER = { w: 22, h: 30 }

// 平台：[x, y, 宽, 高]
const platforms = [
  [0, 490, 300, 50], [360, 490, 240, 50], [660, 490, 300, 50],
  [180, 390, 140, 16], [400, 320, 140, 16], [620, 250, 140, 16], [820, 180, 140, 16],
]
const letterSpots = [[240, 360], [470, 290], [690, 220], [520, 460], [780, 460]]
const office = { x: 880, y: 120, w: 50, h: 60 }

const keys = new Set()
let player, letters, score, delivered
let flying = false

// 金手指：空中也能起跳；一次收齐所有信件。
openGameBox.cheat('fly', on => { flying = on })
openGameBox.cheat('collectAll', () => {
  for (const letter of letters) if (!letter.taken) { letter.taken = true; score += 1 }
})

function restart() {
  player = { x: 40, y: 440, vx: 0, vy: 0, grounded: false }
  letters = letterSpots.map(([x, y]) => ({ x, y, taken: false }))
  score = 0
  delivered = false
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
const box = ([x, y, w, h]) => ({ x, y, w, h })

window.addEventListener('keydown', event => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Space'].includes(event.code)) event.preventDefault()
  if (delivered && event.code === 'Space') restart()
  keys.add(event.code)
})
window.addEventListener('keyup', event => keys.delete(event.code))
canvas.addEventListener('pointerdown', () => canvas.focus())

function update(dt) {
  if (delivered) return
  const left = keys.has('ArrowLeft') || keys.has('KeyA')
  const right = keys.has('ArrowRight') || keys.has('KeyD')
  player.vx = (right - left) * config.moveSpeed
  if ((keys.has('Space') || keys.has('ArrowUp') || keys.has('KeyW')) && (player.grounded || flying)) {
    player.vy = -config.jumpSpeed
    player.grounded = false
  }
  player.vy += config.gravity * dt

  // 先水平、后竖直地移动并分别处理碰撞，避免卡进平台。
  player.x = Math.max(0, Math.min(W - PLAYER.w, player.x + player.vx * dt))
  let body = { x: player.x, y: player.y, ...PLAYER }
  for (const p of platforms.map(box)) {
    if (!overlaps(body, p)) continue
    player.x = player.vx > 0 ? p.x - PLAYER.w : p.x + p.w
    body.x = player.x
  }
  player.y += player.vy * dt
  player.grounded = false
  body = { x: player.x, y: player.y, ...PLAYER }
  for (const p of platforms.map(box)) {
    if (!overlaps(body, p)) continue
    if (player.vy > 0) { player.y = p.y - PLAYER.h; player.grounded = true } else { player.y = p.y + p.h }
    player.vy = 0
    body.y = player.y
  }
  if (player.y > H) restart()

  for (const letter of letters) {
    if (!letter.taken && overlaps(body, { x: letter.x - 10, y: letter.y - 7, w: 20, h: 14 })) {
      letter.taken = true
      score += 1
    }
  }
  if (overlaps(body, office)) delivered = true
}

function draw() {
  pen.fillStyle = '#dce6d6'
  pen.fillRect(0, 0, W, H)
  pen.fillStyle = '#9fb29f'
  pen.beginPath(); pen.moveTo(0, 330); pen.lineTo(220, 140); pen.lineTo(420, 300); pen.lineTo(640, 110); pen.lineTo(960, 320); pen.lineTo(960, 540); pen.lineTo(0, 540); pen.fill()
  pen.fillStyle = '#4d6052'
  for (const [x, y, w, h] of platforms) pen.fillRect(x, y, w, h)
  for (const letter of letters) {
    if (letter.taken) continue
    pen.fillStyle = '#fff4d6'; pen.fillRect(letter.x - 10, letter.y - 7, 20, 14)
    pen.strokeStyle = '#a7482e'; pen.strokeRect(letter.x - 10, letter.y - 7, 20, 14)
  }
  pen.fillStyle = '#a7482e'; pen.fillRect(office.x, office.y, office.w, office.h)
  pen.fillStyle = '#273c34'; pen.fillRect(player.x, player.y, PLAYER.w, PLAYER.h)
  pen.fillStyle = '#fff4d6'; pen.fillRect(player.x + 10, player.y + 12, 12, 8)
  pen.fillStyle = '#263e32'
  pen.font = '20px system-ui, sans-serif'
  pen.fillText(`信件 ${score} / ${letters.length}`, 20, 34)
  if (delivered) {
    pen.font = '28px system-ui, sans-serif'
    pen.fillText(`送到邮局了！收集了 ${score} 封信。按空格重新开始。`, 160, 270)
  }
}

restart()
let last
function frame(now) {
  const dt = last === undefined ? 0 : Math.min((now - last) / 1000, 0.033)
  last = now
  update(dt)
  draw()
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
