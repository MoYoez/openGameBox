package settings

// presetAgents are the Agents a runner registers for the presets it finds on its machine. They run
// locally with every permission mode open, so each turn picks its own mode in the composer. The modes are the planning mode and the default
// mode that the pinned adapter versions report over ACP; DeepSeek reports none and plans in JSON.
var presetAgents = map[string]AgentConfig{
	"codex": {ID: "codex", Name: "Codex", Preset: "codex", Command: []string{"npx", "-y", "@agentclientprotocol/codex-acp@2.12.1"},
		Sandbox: "local", Permission: "allow", Modes: AgentModes{Plan: "read-only", Execute: "agent"}},
	"claude-code": {ID: "claude-code", Name: "Claude Code", Preset: "claude-code", Command: []string{"npx", "-y", "@agentclientprotocol/claude-agent-acp@0.113.0"},
		Sandbox: "local", Permission: "allow", Modes: AgentModes{Plan: "plan", Execute: "auto"}},
	"deepseek": {ID: "deepseek", Name: "DeepSeek Harness", Preset: "deepseek", Command: []string{"dsh", "--profile", "acp"},
		Sandbox: "local", Permission: "allow"},
}

// PresetAgent is the Agent registered for preset.
func PresetAgent(preset string) (AgentConfig, bool) {
	a, ok := presetAgents[preset]
	return a, ok
}
