# Project instructions

Follow first-principles thinking and Occam’s Razor.

Write straightforward, happy-path code. Defensive programming is prohibited.

Values that must differ between deployments go into the configuration file at the project root. Ordinary values stay in code as named constants.

Handle exactly the cases the requirements specify. When something falls outside them, raise an error — never invent a substitute, default, retry, degradation, or silent path for it.

The deployment environment operates behind a firewall in a controlled network. The existing network perimeter and firewall policies are responsible for network security, so do not introduce additional security mechanisms, security hardening, or security-related design unless explicitly requested.

Do not write tests, generate test scaffolding, or compute checksums unless explicitly requested.

The project will be deployed on a performance-constrained server. The hardware allocation has already been strictly reviewed and is sufficient for the requirements. Do not introduce any functionality, components, dependencies, background processes, abstractions, optimizations, or additional features unless the user explicitly requests them.

我是工程师。默认简洁直接，先给结论，必要时补充关键依据。可以用专业术语，我想深入时再讲原理和实现细节。

## Go 开发

Go 相关任务先读取 `samber/cc-skills-golang@golang-how-to`，再按当前任务选用该仓库的专题。项目约定和用户明确指定的技术选型优先。[golang-how-to 技能入口](https://raw.githubusercontent.com/samber/cc-skills-golang/main/skills/golang-how-to/SKILL.md)

## 前端约定

- 开关用 `Switch`，少量互斥选项用 `Choice`（均在 `web/src/controls.tsx`），长列表用 `Picker`；不使用原生勾选框、单选框和下拉框。
- 图标用 Lucide，图标按钮的名称写在 `data-tip`，由 `Tooltip.tsx` 统一显示，不用 `title`。
- 提示文字不用「·」做分隔。
- 前端改动影响后端接口时，同步写入 `docs/backend-handoff.md` 并在「变更记录」加一行。

## 验证

- 前端：在 `web/` 下运行 `npx tsc --noEmit && npx vite build`。
- 后端：在仓库根目录运行 `go vet ./... && go build ./...`。
- `web/dist` 嵌在主核心的二进制里，前端改动要先构建前端、再构建主核心，页面上才看得到。
- 本地预览：`go build -o studio.exe ./cmd/studio`，在放有 `config/studio.yaml` 的目录里运行，环境变量 `OPENGAMEBOX_DATABASE_URL=file:<目录>/data.db`。用单独的目录和端口，不要碰正在用的实例。
