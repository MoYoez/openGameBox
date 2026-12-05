// 全屏 canvas：画布随窗口缩放，每帧调用 update 和 draw。
const canvas = document.querySelector('canvas')
const pen = canvas.getContext('2d')

function resize() {
  const ratio = window.devicePixelRatio || 1
  canvas.width = Math.round(canvas.clientWidth * ratio)
  canvas.height = Math.round(canvas.clientHeight * ratio)
  pen.setTransform(ratio, 0, 0, ratio, 0, 0)
}
window.addEventListener('resize', resize)
resize()

function update(dt) {
}

function draw() {
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  pen.fillStyle = '#101418'
  pen.fillRect(0, 0, w, h)
  pen.fillStyle = '#d8dee6'
  pen.font = '20px system-ui, sans-serif'
  pen.textAlign = 'center'
  pen.fillText('从这里开始你的游戏', w / 2, h / 2)
}

let last
function frame(now) {
  const dt = last === undefined ? 0 : Math.min((now - last) / 1000, 0.033)
  last = now
  update(dt)
  draw()
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
