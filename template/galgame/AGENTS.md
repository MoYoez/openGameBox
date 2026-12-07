# 互动叙事（WebGAL）

- 写或改剧本前先读 `WEBGAL.md`，里面是这个引擎的剧本语法和常见错误，不要按别的视觉小说引擎的写法来写。
- 剧本在 `game/game/scene/*.txt`，入口是 `start.txt`。每条语句以分号结尾，例如 `小町:你好。;`（角色:台词）、`:旁白。;`。
- 最容易出错的三点：同时执行的演出语句要加 `-next`；场景切换不会清空舞台；同一文件里的每个分支结尾都要 `jumpLabel` 跳出去。
- 背景放 `game/game/background`，立绘放 `game/game/figure`，音乐放 `game/game/bgm`，语音放 `game/game/vocal`。
- 游戏名、标题图和默认语言在 `game/game/config.txt`。
- `game/` 下除 `game/game/` 以外的文件是 WebGAL 4.6.7 引擎（MPL-2.0），不要修改；授权见 `game/LICENSE-WebGAL.txt` 和 `game/NOTICE.md`。
- 构建命令 `node check.mjs` 检查剧本引用的场景、背景和立绘都存在。
