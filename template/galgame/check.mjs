// 构建检查：引擎脚本语法正确，剧本里引用的场景和角色都存在。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

execFileSync(process.execPath, ['--check', 'game/engine.js'], { stdio: 'inherit' })
const story = JSON.parse(readFileSync('game/story.json', 'utf8'))
const problems = []
const sceneExists = name => name in story.scenes
if (!sceneExists(story.start)) problems.push(`start 指向不存在的场景 ${story.start}`)
for (const [name, scene] of Object.entries(story.scenes)) {
  if (!Array.isArray(scene.lines) || scene.lines.length === 0) problems.push(`场景 ${name} 没有台词`)
  for (const id of scene.cast) if (!(id in story.characters)) problems.push(`场景 ${name} 的 cast 里没有角色 ${id}`)
  for (const line of scene.lines ?? []) {
    if (typeof line.text !== 'string') problems.push(`场景 ${name} 有一句台词缺少 text`)
    if (line.speaker && !(line.speaker in story.characters)) problems.push(`场景 ${name} 的说话人 ${line.speaker} 不存在`)
  }
  for (const choice of scene.choices ?? []) if (!sceneExists(choice.next)) problems.push(`场景 ${name} 的选项指向不存在的场景 ${choice.next}`)
  if (scene.next && !sceneExists(scene.next)) problems.push(`场景 ${name} 的 next 指向不存在的场景 ${scene.next}`)
}
if (problems.length > 0) {
  console.error(problems.join('\n'))
  process.exit(1)
}
