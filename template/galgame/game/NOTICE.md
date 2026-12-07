# 第三方软件

本游戏使用 [WebGAL](https://github.com/OpenWebGAL/WebGAL) 4.6.7 引擎，按 [Mozilla Public License 2.0](https://github.com/OpenWebGAL/WebGAL#MPL-2.0-1-ov-file) 授权，全文见 `LICENSE-WebGAL.txt`。

- 引擎文件取自 WebGAL 4.6.7 的发行包 `WebGAL-4.6.7-web.zip`，源码见 https://github.com/OpenWebGAL/WebGAL/tree/4.6.7 。
- 改动：删除了 `assets/index-*.css` 里的三条 `@font-face` 和对应的字体文件，界面改用系统字体。
- `game/background`、`game/figure`、`game/animation`、`game/template` 取自同一发行包。
- `game/scene`、`game/config.txt` 是这个游戏自己的剧本和设置。
