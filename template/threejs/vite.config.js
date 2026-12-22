// 试玩地址带项目和版本前缀，资源路径要用相对路径。three 打包后约 540 kB，放宽体积提示。
// 指哪改哪靠 sourcemap 从 3D 对象找到源码，发布和成品里不带它。
export default { base: "./", build: { sourcemap: true, chunkSizeWarningLimit: 1000 } }
