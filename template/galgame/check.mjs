// 构建检查：剧本里跳转的场景、背景和立绘都存在。
import { existsSync, readdirSync, readFileSync } from 'node:fs'

const root = 'game/game'
const problems = []
const scenes = readdirSync(`${root}/scene`).filter(name => name.endsWith('.txt'))
if (!scenes.includes('start.txt')) problems.push('缺少入口场景 scene/start.txt')
const need = (dir, file, scene) => {
  if (file !== 'none' && !existsSync(`${root}/${dir}/${file}`)) problems.push(`${scene} 引用了不存在的 ${dir}/${file}`)
}
for (const scene of scenes) {
  for (const raw of readFileSync(`${root}/scene/${scene}`, 'utf8').split('\n')) {
    const line = raw.split(';')[0].trim()
    const at = line.indexOf(':')
    if (at < 0) continue
    const command = line.slice(0, at)
    const value = line.slice(at + 1).split(' -')[0].trim()
    if (command === 'changeBg') need('background', value, scene)
    if (command === 'changeFigure') need('figure', value, scene)
    if (command === 'changeScene' || command === 'callScene') need('scene', value, scene)
    if (command === 'choose') for (const option of value.split('|')) need('scene', option.split(':').at(-1).trim(), scene)
  }
}
if (problems.length > 0) {
  console.error(problems.join('\n'))
  process.exit(1)
}
