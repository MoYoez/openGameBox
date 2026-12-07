# WebGAL 剧本速查（4.6）

写剧本前先读这一页。官方文档：https://docs.openwebgal.com/script-reference/ 。

## 基本规则

- 剧本是 `game/game/scene/*.txt`，游戏从 `start.txt` 开始，不要改名或删除它。
- 一行一条语句，`命令:内容 -参数;`，**分号结尾**。分号后面是注释；单独写一个 `;` 开头的行是整行注释。
- 内容里要显示 `:` `,` `.` `;` 时写成 `\:` `\,` `\.` `\;`。
- 参数太多可以换行：续行以空白开头、第一个字符是 `-` 或 `|`；分号只能写在最后一行；中间不要留空行。
- 资源写 `none` 表示关掉它，例如 `changeBg:none;`、`bgm:none;`。
- 给语句加 `-next`，执行完立刻执行下一句，不等玩家点击；同时换背景、换立绘时都要加。

## 对话

```
小町:末班电车还有十分钟。;
:这是旁白。;
小町:你好。;
接着说下一句，说话人还是小町。;
```

- `角色:台词;` 说话；冒号前留空就是旁白；省略 `角色:` 时沿用上一句的说话人。
- 一句话中途插演出：前一句加 `-notend`，后一句加 `-concat` 接在后面。

```
小町:等一下…… -notend;
changeFigure:smile.webp -next;
其实我一直在等你。 -concat;
```

- `intro:第一行|第二行|第三行;` 全屏逐行显示文字，适合开场和转场。
- `wait:1000;` 停顿，单位毫秒。

## 背景和立绘

```
changeBg:station.webp -next;
changeFigure:komachi.webp -next;
changeFigure:friend.webp -left -next;
changeFigure:none -left -next;
miniAvatar:komachi-head.webp;
```

- 背景放 `game/game/background`，立绘放 `game/game/figure`，语句里只写文件名。
- `changeFigure` 默认放中间，`-left`、`-right` 放两边；同一位置再换一次就是替换，换成 `none` 就是移除。
- `miniAvatar` 是文本框旁的小头像，`miniAvatar:none;` 关掉。

## 音频

```
bgm:night.mp3 -next;
playEffect:door.mp3 -next;
bgm:none -next;
```

- 背景音乐放 `game/game/bgm`，音效和语音放 `game/game/vocal`。

## 场景和分支

```
choose:把信交给她:give.txt|再等一等:wait.txt;
changeScene:chapter-2.txt;
callScene:flashback.txt;
end;
```

- `choose` 的每一项是 `选项文字:场景文件或标签`，用 `|` 分隔。
- `changeScene` 跳到另一个场景，不再回来；`callScene` 调用另一个场景，结束后回到原处。
- **舞台不会随场景清空**：上一个场景的背景、立绘和音乐会带到下一个场景，换场景前自己清理或重设。
- 剧情结束写 `end;`，回到标题页。

同一个文件里分支用标签。**每个分支结尾都要 `jumpLabel` 跳出去**，否则会继续执行下一个分支：

```
choose:答应:yes|拒绝:no;
label:yes;
小町:太好了！;
jumpLabel:after;
label:no;
小町:这样啊……;
jumpLabel:after;
label:after;
小町:那我们走吧。;
```

## 变量和条件

```
setVar:trust=0;
setVar:trust=trust+1;
setVar:name=小町;
小町:{name}今天也很开心。;
changeScene:good-end.txt -when=trust>2;
changeScene:normal-end.txt;
setVar:cleared=true -global;
```

- 任何语句都能加 `-when=条件`；相等用 `==`，字符串用英文双引号，例如 `-when=name=="小町"`。
- `{变量}` 把变量插进台词。
- 普通变量跟着存档走；加 `-global` 是跨存档的长效变量，适合多周目。
- 选项可以按变量显示或禁用：`choose:(trust>1)[trust>2]->告白:confess.txt|离开:leave.txt;`，圆括号是显示条件，方括号是可点条件。
- `getUserInput:name -title=怎么称呼你 -buttonText=确定;` 让玩家输入，写进变量。

## 写完检查

- 运行 `node check.mjs`：它检查剧本引用的场景、背景和立绘都存在。
- 每个 `choose` 的目标、每个 `jumpLabel` 的标签都要存在；每条分支最后都要接到 `jumpLabel`、`changeScene` 或 `end`。
