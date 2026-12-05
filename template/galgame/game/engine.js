// 互动叙事引擎：读取 story.json，在单个 canvas 上绘制背景、立绘、对话框和选项。
const canvas = document.querySelector('canvas')
const pen = canvas.getContext('2d')
const W = canvas.width
const H = canvas.height
const SAVE_KEY = 'galgame-save'
const BOX = { x: 60, y: 480, w: W - 120, h: 200 }
const CHOICE = { w: 640, h: 56, gap: 18 }

let story
let state // { scene, line }
let notice = ''
let noticeUntil = 0

const scene = () => story.scenes[state.scene]
const atLastLine = () => state.line === scene().lines.length - 1
const choicesShown = () => atLastLine() && scene().choices

function choiceRects() {
  const list = scene().choices
  const top = (BOX.y - list.length * (CHOICE.h + CHOICE.gap)) / 2 + 40
  return list.map((choice, i) => ({ choice, x: (W - CHOICE.w) / 2, y: top + i * (CHOICE.h + CHOICE.gap), w: CHOICE.w, h: CHOICE.h }))
}

function go(name) {
  state = { scene: name, line: 0 }
}

function advance() {
  if (choicesShown()) return
  if (!atLastLine()) { state.line += 1; return }
  if (scene().next) go(scene().next)
  else go(story.start)
}

function choose(index) {
  const list = choicesShown()
  if (list && list[index]) go(list[index].next)
}

function flash(text) {
  notice = text
  noticeUntil = performance.now() + 1500
}

function save() {
  localStorage.setItem(SAVE_KEY, JSON.stringify(state))
  flash('已存档')
}

function load() {
  const saved = localStorage.getItem(SAVE_KEY)
  if (!saved) { flash('还没有存档'); return }
  state = JSON.parse(saved)
  flash('已读档')
}

// 按字宽折行，中文没有空格也能正确换行。
function wrap(text, width) {
  const rows = []
  let row = ''
  for (const ch of text) {
    if (pen.measureText(row + ch).width > width) { rows.push(row); row = ch } else row += ch
  }
  rows.push(row)
  return rows
}

function drawPortrait(id, index, count, speaking) {
  const who = story.characters[id]
  const cx = W / 2 + (index - (count - 1) / 2) * 360
  pen.globalAlpha = speaking ? 1 : 0.55
  pen.fillStyle = who.color
  pen.beginPath(); pen.arc(cx, 220, 70, 0, Math.PI * 2); pen.fill()
  pen.beginPath(); pen.moveTo(cx - 120, 480); pen.quadraticCurveTo(cx, 260, cx + 120, 480); pen.fill()
  pen.globalAlpha = 1
}

function draw() {
  const current = scene()
  const line = current.lines[state.line]
  pen.fillStyle = current.background
  pen.fillRect(0, 0, W, H)
  current.cast.forEach((id, i) => drawPortrait(id, i, current.cast.length, id === line.speaker))

  pen.fillStyle = 'rgba(10, 14, 20, 0.82)'
  pen.fillRect(BOX.x, BOX.y, BOX.w, BOX.h)
  pen.textBaseline = 'top'
  if (line.speaker) {
    pen.fillStyle = story.characters[line.speaker].color
    pen.font = 'bold 28px system-ui, sans-serif'
    pen.fillText(story.characters[line.speaker].name, BOX.x + 32, BOX.y + 24)
  }
  pen.fillStyle = '#eef2f6'
  pen.font = '30px system-ui, sans-serif'
  wrap(line.text, BOX.w - 64).forEach((row, i) => pen.fillText(row, BOX.x + 32, BOX.y + 70 + i * 42))

  if (choicesShown()) {
    choiceRects().forEach(({ choice, x, y, w, h }, i) => {
      pen.fillStyle = 'rgba(238, 242, 246, 0.92)'
      pen.fillRect(x, y, w, h)
      pen.fillStyle = '#1b2430'
      pen.font = '26px system-ui, sans-serif'
      pen.fillText(`${i + 1}. ${choice.text}`, x + 24, y + 14)
    })
  }

  pen.fillStyle = 'rgba(238, 242, 246, 0.6)'
  pen.font = '18px system-ui, sans-serif'
  pen.fillText('S 存档 · L 读档', W - 200, 24)
  if (performance.now() < noticeUntil) {
    pen.fillStyle = '#eef2f6'
    pen.fillText(notice, W - 200, 52)
  }
}

canvas.addEventListener('pointerdown', event => {
  canvas.focus()
  const bounds = canvas.getBoundingClientRect()
  const x = (event.clientX - bounds.left) * W / bounds.width
  const y = (event.clientY - bounds.top) * H / bounds.height
  if (choicesShown()) {
    const hit = choiceRects().findIndex(r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)
    if (hit >= 0) choose(hit)
    return
  }
  advance()
})
window.addEventListener('keydown', event => {
  if (event.code === 'Space' || event.code === 'Enter') { event.preventDefault(); advance() }
  if (/^Digit[1-9]$/.test(event.code)) choose(Number(event.code.slice(5)) - 1)
  if (event.code === 'KeyS') save()
  if (event.code === 'KeyL') load()
})

function frame() {
  draw()
  requestAnimationFrame(frame)
}

fetch('story.json').then(response => response.json()).then(data => {
  story = data
  go(story.start)
  requestAnimationFrame(frame)
})
